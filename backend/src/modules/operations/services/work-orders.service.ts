import { changedPdfShiftIds } from '../utils/work-order-pdf-changes';
import { confirmedPoint, mobileDestination, prepareShiftPoints } from '../utils/navigation-point';
import {
  normalizeWorkOrderListRange,
  type WorkOrderListRange,
} from '../utils/work-order-list-range.util';
import {
  Injectable,
  Logger,
  NotFoundException,
  BadRequestException,
  ForbiddenException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, IsNull, Not, Repository } from 'typeorm';
import { readFile } from 'fs/promises';
import { resolve, sep } from 'path';
import { PDFDocument } from 'pdf-lib';
import { uniqueDocumentFileName } from './document-file-name';
import { Client } from '../../../entities/client.entity';
import { Equipment } from '../../../entities/equipment.entity';
import { FormSubmission } from '../../../entities/form-submission.entity';
import { FormTemplate } from '../../../entities/form-template.entity';
import { Material } from '../../../entities/material.entity';
import { Project } from '../../../entities/project.entity';
import { Shift as ShiftCatalog } from '../../../entities/shift.entity';
import { Worker } from '../../../entities/worker.entity';
import { WorkOrder } from '../../../entities/work-order.entity';
import { WorkOrderShift } from '../../../entities/work-order-shift.entity';
import { RealtimeGateway } from '../../realtime/realtime.gateway';
import { CreateWorkOrderDto } from '../dto/create-work-order.dto';
import { UpdateWorkOrderDto } from '../dto/update-work-order.dto';
import { BulkCreateShiftsDto } from '../dto/bulk-create-shifts.dto';
import {
  assertAssignmentWithinProjectDates,
  assertShiftsWithinAssignmentDateRange,
} from '../utils/work-order-shift-date-range.util';
import { computeShiftStatus } from '../utils/shift-status.util';
import {
  normalizeWorkOrderShifts,
  invalidateConfirmationsForChangedShiftDates,
  placeNewShiftsFirstWithinDates,
  preserveOtherWorkerConfirmations,
  snapshotWorkerConfirmations,
  updateShiftWorkerConfirmation,
  type ShiftConfirmationStatus,
} from '../utils/work-order-shifts.util';
import {
  WorkOrderShiftsWriteService,
  type ShiftWriteInput,
} from './work-order-shifts-write.service';
import { ShiftsQueryService } from './shifts-query.service';
import { SpacesStorageService } from './spaces-storage.service';
import { NumberingService } from './numbering.service';
import type { UserAccessContext } from '../../access/ports/access.port';
import { findWorkerForActor } from '../utils/worker-actor-lookup.util';
import { IntegrationsService } from '../../integrations/integrations.service';
import { shiftWorkerRemovalChanges } from '../utils/shift-worker-removal.util';

type MobileAssignmentQuery = {
  shiftId?: string;
  search?: string;
  filter?: 'all' | 'upcoming' | 'this_week' | 'completed';
  today?: string;
  now?: string;
  page?: number;
  limit?: number;
};

type MobileShiftCompletion = {
  completedShiftKeys: Set<string>;
  completedTemplateIdsByShift: Map<string, Set<string>>;
  completedAtByShift: Map<string, Date>;
};

type WorkOrderAccessNotificationChange = {
  shiftId: string;
  shiftDate: string;
  roleId?: string;
  workerId: string;
  granted: boolean;
};

export type WorkOrderPdfExportStatus = 'all' | 'completed' | 'pm_approved';

type WorkOrderPdfExportQuery = {
  status: WorkOrderPdfExportStatus;
  from?: string;
  to?: string;
  projectId?: string;
};

type MobileQuickAccessNote = {
  id: string;
  shiftId?: string;
  title: string;
  body: string;
};

const ISO_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

function isWorkOrderPdfTemplate(
  template?: Pick<FormTemplate, 'name' | 'category'>,
) {
  const key =
    `${template?.name || ''} ${template?.category || ''}`.toLowerCase();
  return key.includes('work order') || /\bwo\b/.test(key);
}

function shiftRecords(shifts: unknown): Record<string, unknown>[] {
  return Array.isArray(shifts)
    ? shifts.filter(
        (shift): shift is Record<string, unknown> =>
          Boolean(shift) && typeof shift === 'object' && !Array.isArray(shift),
      )
    : [];
}

function stringIds(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter(
        (item): item is string =>
          typeof item === 'string' && Boolean(item.trim()),
      )
    : [];
}

function shiftWorkerNotificationContext(shift: Record<string, unknown>) {
  const notified = new Set<string>();
  const assigned = new Set<string>();
  const roleByWorker = new Map<string, string>();
  const roles = Array.isArray(shift.roles) ? shift.roles : [];
  for (const rawRole of roles) {
    if (!rawRole || typeof rawRole !== 'object' || Array.isArray(rawRole))
      continue;
    const role = rawRole as Record<string, unknown>;
    const roleId = typeof role.id === 'string' ? role.id : '';
    for (const workerId of stringIds(role.assignedWorkers)) {
      assigned.add(workerId);
      if (roleId && !roleByWorker.has(workerId))
        roleByWorker.set(workerId, roleId);
    }
    const confirmations = Array.isArray(role.workerConfirmations)
      ? role.workerConfirmations
      : [];
    for (const rawConfirmation of confirmations) {
      if (
        !rawConfirmation ||
        typeof rawConfirmation !== 'object' ||
        Array.isArray(rawConfirmation)
      ) {
        continue;
      }
      const confirmation = rawConfirmation as Record<string, unknown>;
      const workerId =
        typeof confirmation.workerId === 'string'
          ? confirmation.workerId.trim()
          : '';
      const wasNotified =
        (typeof confirmation.requestedAt === 'string' &&
          Boolean(confirmation.requestedAt.trim())) ||
        (typeof confirmation.notificationChannel === 'string' &&
          Boolean(confirmation.notificationChannel.trim()));
      if (workerId && wasNotified) notified.add(workerId);
    }
  }
  return { notified, assigned, roleByWorker };
}

export function workOrderAccessNotificationChanges(
  previousShifts: unknown,
  nextShifts: unknown,
): WorkOrderAccessNotificationChange[] {
  const previousById = new Map(
    shiftRecords(previousShifts)
      .filter((shift) => typeof shift.id === 'string')
      .map((shift) => [shift.id as string, shift]),
  );
  const changes: WorkOrderAccessNotificationChange[] = [];

  for (const nextShift of shiftRecords(nextShifts)) {
    const shiftId = typeof nextShift.id === 'string' ? nextShift.id : '';
    const previousShift = shiftId ? previousById.get(shiftId) : undefined;
    if (!shiftId || !previousShift) continue;

    const previousAccess = new Set(
      stringIds(previousShift.workOrderAuthorizedWorkerIds),
    );
    const nextAccess = new Set(
      stringIds(nextShift.workOrderAuthorizedWorkerIds),
    );
    const previousContext = shiftWorkerNotificationContext(previousShift);
    const nextContext = shiftWorkerNotificationContext(nextShift);
    const shiftDate = typeof nextShift.date === 'string' ? nextShift.date : '';

    for (const workerId of nextAccess) {
      if (
        previousAccess.has(workerId) ||
        !previousContext.notified.has(workerId) ||
        !nextContext.assigned.has(workerId)
      ) {
        continue;
      }
      changes.push({
        shiftId,
        shiftDate,
        roleId: nextContext.roleByWorker.get(workerId),
        workerId,
        granted: true,
      });
    }

    for (const workerId of previousAccess) {
      if (
        nextAccess.has(workerId) ||
        !previousContext.notified.has(workerId) ||
        !nextContext.assigned.has(workerId)
      ) {
        continue;
      }
      changes.push({
        shiftId,
        shiftDate,
        roleId:
          nextContext.roleByWorker.get(workerId) ||
          previousContext.roleByWorker.get(workerId),
        workerId,
        granted: false,
      });
    }
  }
  return changes;
}

export function countsTowardShiftCompletion(
  submission: Pick<FormSubmission, 'shiftId' | 'status' | 'pdfUrl'>,
) {
  return submission.status === 'submitted' && Boolean(submission.shiftId);
}

function mobileClockMinutes(value: unknown) {
  if (typeof value !== 'string') return null;
  const normalized = value.trim();
  const twelveHour = normalized.match(/^(\d{1,2}):(\d{2})\s*([AP])\.?M\.?$/i);
  if (twelveHour) {
    let hours = Number(twelveHour[1]);
    const minutes = Number(twelveHour[2]);
    if (hours < 1 || hours > 12 || minutes < 0 || minutes > 59) return null;
    if (twelveHour[3].toUpperCase() === 'A' && hours === 12) hours = 0;
    if (twelveHour[3].toUpperCase() === 'P' && hours !== 12) hours += 12;
    return hours * 60 + minutes;
  }
  const twentyFourHour = normalized.match(/^(\d{1,2}):(\d{2})$/);
  if (!twentyFourHour) return null;
  const hours = Number(twentyFourHour[1]);
  const minutes = Number(twentyFourHour[2]);
  if (hours < 0 || hours > 23 || minutes < 0 || minutes > 59) return null;
  return hours * 60 + minutes;
}

function mobileShiftEndTime(startTime: string, template?: ShiftCatalog) {
  const templateStart = mobileClockMinutes(template?.startTime);
  const templateEnd = mobileClockMinutes(template?.endTime);
  const shiftStart = mobileClockMinutes(startTime);
  if (templateStart === null || templateEnd === null || shiftStart === null)
    return '';
  const duration =
    templateEnd > templateStart
      ? templateEnd - templateStart
      : templateEnd - templateStart + 24 * 60;
  const end = (shiftStart + duration) % (24 * 60);
  return `${String(Math.floor(end / 60)).padStart(2, '0')}:${String(end % 60).padStart(2, '0')}`;
}

export function mobileShiftHasEnded(
  shift: { date?: string; startTime?: string; endTime?: string },
  localNow: string,
) {
  const dateMatch = shift.date?.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  const nowMatch = localNow.match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/);
  if (!dateMatch || !nowMatch) return false;

  const nowValue = Date.UTC(
    Number(nowMatch[1]),
    Number(nowMatch[2]) - 1,
    Number(nowMatch[3]),
    Number(nowMatch[4]),
    Number(nowMatch[5]),
  );
  const endMinutes = mobileClockMinutes(shift.endTime);
  if (endMinutes === null) {
    return (
      nowValue >=
      Date.UTC(
        Number(dateMatch[1]),
        Number(dateMatch[2]) - 1,
        Number(dateMatch[3]) + 1,
      )
    );
  }

  const startMinutes = mobileClockMinutes(shift.startTime);
  const crossesMidnight = startMinutes !== null && endMinutes <= startMinutes;
  const endValue = Date.UTC(
    Number(dateMatch[1]),
    Number(dateMatch[2]) - 1,
    Number(dateMatch[3]) + (crossesMidnight ? 1 : 0),
    Math.floor(endMinutes / 60),
    endMinutes % 60,
  );
  return nowValue >= endValue;
}

@Injectable()
export class WorkOrdersService {
  private readonly logger = new Logger(WorkOrdersService.name);

  constructor(
    @InjectRepository(WorkOrder)
    private readonly workOrdersRepo: Repository<WorkOrder>,
    @InjectRepository(Project)
    private readonly projectsRepo: Repository<Project>,
    @InjectRepository(Client)
    private readonly clientsRepo: Repository<Client>,
    @InjectRepository(Equipment)
    private readonly equipmentRepo: Repository<Equipment>,
    @InjectRepository(Material)
    private readonly materialsRepo: Repository<Material>,
    @InjectRepository(FormSubmission)
    private readonly formSubmissionsRepo: Repository<FormSubmission>,
    @InjectRepository(FormTemplate)
    private readonly formTemplatesRepo: Repository<FormTemplate>,
    @InjectRepository(Worker)
    private readonly workerRepo: Repository<Worker>,
    @InjectRepository(ShiftCatalog)
    private readonly shiftCatalogRepo: Repository<ShiftCatalog>,
    private readonly realtime: RealtimeGateway,
    private readonly spacesStorage: SpacesStorageService,
    private readonly shiftsWrite: WorkOrderShiftsWriteService,
    private readonly shiftsQuery: ShiftsQueryService,
    private readonly numbering: NumberingService,
    private readonly integrations: IntegrationsService,
  ) {}

  async findAll(input?: WorkOrderListRange) {
    const range = normalizeWorkOrderListRange(input);
    const rows = range
      ? await this.workOrdersRepo
          .createQueryBuilder('work_order')
          .where(
            'EXISTS (SELECT 1 FROM work_order_shifts range_shift WHERE range_shift.work_order_id = work_order.id AND range_shift.date BETWEEN :from AND :to)',
            range,
          )
          .orderBy('work_order.startDate', 'ASC')
          .getMany()
      : await this.workOrdersRepo.find({ order: { startDate: 'ASC' } });
    // Return complete assignments. Never truncate a shift list that a client may save.
    const withShifts = await this.mergeShiftsWithRelational(rows);
    return withShifts;
  }

  async findShiftOverview() {
    const workOrders = await this.findAll();
    const shiftTimestamp = (shift: Record<string, unknown>) =>
      `${typeof shift.date === 'string' ? shift.date : ''}T${typeof shift.startTime === 'string' ? shift.startTime : '00:00'}`;
    const latestShiftTimestamp = (workOrder: WorkOrder) => {
      const shifts = Array.isArray(workOrder.shifts) ? workOrder.shifts : [];
      return shifts.reduce((latest, shift) => {
        const value = shiftTimestamp(shift);
        return value > latest ? value : latest;
      }, '');
    };

    return workOrders
      .map((workOrder) => {
        const shifts = Array.isArray(workOrder.shifts)
          ? [...workOrder.shifts]
          : [];
        shifts.sort((a, b) =>
          shiftTimestamp(b).localeCompare(shiftTimestamp(a)),
        );
        workOrder.shifts = shifts;
        return workOrder;
      })
      .sort((a, b) => {
        const byLatestShift = latestShiftTimestamp(b).localeCompare(
          latestShiftTimestamp(a),
        );
        if (byLatestShift !== 0) return byLatestShift;
        return String(b.startDate || '').localeCompare(
          String(a.startDate || ''),
        );
      });
  }

  async exportGeneratedWorkOrderPdfs(query: WorkOrderPdfExportQuery) {
    const { status, from, to } = query;
    const projectId = query.projectId?.trim();
    if (!['all', 'completed', 'pm_approved'].includes(status)) {
      throw new BadRequestException(
        'Status must be all, completed, or pm_approved.',
      );
    }
    const hasDates = from !== undefined || to !== undefined;
    if (!projectId && !hasDates) {
      throw new BadRequestException('Select a project or a date period.');
    }
    if (
      hasDates &&
      (!from ||
        !to ||
        !ISO_DATE_PATTERN.test(from) ||
        !ISO_DATE_PATTERN.test(to))
    ) {
      throw new BadRequestException('From and to must use YYYY-MM-DD format.');
    }
    if (from && to && from > to) {
      throw new BadRequestException(
        'The start date cannot be after the end date.',
      );
    }

    const workOrders = (await this.findShiftOverview()).filter(
      (workOrder) => !projectId || workOrder.projectId === projectId,
    );
    const workOrderIds = workOrders.map((workOrder) => workOrder.id);
    const [submissions, templates]: [FormSubmission[], FormTemplate[]] =
      await Promise.all([
        workOrderIds.length > 0
          ? this.formSubmissionsRepo.find({
              where: { workOrderId: In(workOrderIds), status: 'submitted' },
              order: { submittedAt: 'DESC', updatedAt: 'DESC' },
            })
          : [],
        this.formTemplatesRepo.find(),
      ]);

    const completedShiftKeys = new Set(
      submissions
        .filter((submission) => Boolean(submission.shiftId))
        .map((submission) => `${submission.workOrderId}:${submission.shiftId}`),
    );
    const eligible = workOrders
      .flatMap((workOrder) =>
        shiftRecords(workOrder.shifts).map((shift) => ({ workOrder, shift })),
      )
      .filter(({ workOrder, shift }) => {
        const shiftId = typeof shift.id === 'string' ? shift.id : '';
        const date =
          typeof shift.date === 'string' ? shift.date.slice(0, 10) : '';
        if (!shiftId || (from && date < from) || (to && date > to))
          return false;
        const computed = computeShiftStatus({
          workOrderId: workOrder.id,
          shift: shift as never,
          completion: {
            isShiftCompleted: (workOrderId, candidateShiftId) =>
              completedShiftKeys.has(`${workOrderId}:${candidateShiftId}`),
          },
        }).status;
        if (!['shift_completed', 'pm_approved'].includes(computed || ''))
          return false;
        if (status === 'completed') return computed === 'shift_completed';
        if (status === 'pm_approved') return computed === 'pm_approved';
        return true;
      })
      .sort((a, b) => {
        const aDate = typeof a.shift.date === 'string' ? a.shift.date : '';
        const aStart =
          typeof a.shift.startTime === 'string' ? a.shift.startTime : '';
        const bDate = typeof b.shift.date === 'string' ? b.shift.date : '';
        const bStart =
          typeof b.shift.startTime === 'string' ? b.shift.startTime : '';
        const aKey = `${aDate}T${aStart}`;
        const bKey = `${bDate}T${bStart}`;
        return aKey.localeCompare(bKey);
      });

    if (eligible.length === 0) {
      throw new NotFoundException(
        'No completed or PM-approved Work Orders match the selected filters.',
      );
    }

    const templateById = new Map(
      templates.map((template) => [template.id, template]),
    );
    const pdfByShift = new Map<string, FormSubmission>();
    for (const submission of submissions) {
      if (
        !submission.shiftId ||
        !submission.pdfUrl?.trim() ||
        !isWorkOrderPdfTemplate(templateById.get(submission.templateId))
      ) {
        continue;
      }
      const key = `${submission.workOrderId}:${submission.shiftId}`;
      if (!pdfByShift.has(key)) pdfByShift.set(key, submission);
    }

    const selected = eligible
      .map(({ workOrder, shift }) => ({
        workOrder,
        shift,
        submission: pdfByShift.get(
          `${workOrder.id}:${typeof shift.id === 'string' ? shift.id : ''}`,
        ),
      }))
      .filter((item): item is typeof item & { submission: FormSubmission } =>
        Boolean(item.submission),
      );

    if (selected.length === 0) {
      throw new NotFoundException(
        'The matching Work Orders do not have generated PDFs yet.',
      );
    }

    const merged = await PDFDocument.create();
    for (const { workOrder, shift, submission } of selected) {
      try {
        const sourceBytes = await this.readGeneratedPdf(submission.pdfUrl);
        const source = await PDFDocument.load(sourceBytes);
        const pages = await merged.copyPages(source, source.getPageIndices());
        pages.forEach((page) => merged.addPage(page));
      } catch (error) {
        const shiftId = typeof shift.id === 'string' ? shift.id : '';
        this.logger.error(
          `[work-order-pdf-export] Could not merge workOrder=${workOrder.id} shift=${shiftId}: ${error instanceof Error ? error.message : String(error)}`,
        );
        throw new BadRequestException(
          `Could not read the generated PDF for Work Order ${workOrder.orderNumber || workOrder.id}.`,
        );
      }
    }

    const exportProject = projectId
      ? await this.projectsRepo.findOne({ where: { id: projectId } })
      : null;
    const projectLabel =
      [exportProject?.number, exportProject?.name]
        .filter(Boolean)
        .join(' - ')
        .normalize('NFKD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/[^a-zA-Z0-9 _-]/g, '-')
        .slice(0, 120) || 'Selected project';
    return {
      pdf: Buffer.from(await merged.save()),
      count: selected.length,
      fileName: projectId
        ? `Work Orders - ${projectLabel}${from && to ? `-${from}-to-${to}` : ''}.pdf`
        : `work-orders-${from}-to-${to}.pdf`,
    };
  }

  async emailWorkOrderPdf(
    workOrderId: string,
    submissionId: string,
    expectedEmail: unknown,
  ) {
    const order = await this.workOrdersRepo.findOne({
      where: { id: workOrderId },
    });
    if (!order) throw new NotFoundException('Assignment not found.');
    const project = await this.projectsRepo.findOne({
      where: { id: order.projectId },
    });

    const email = typeof expectedEmail === 'string' ? expectedEmail.trim() : '';
    if (!email || !/^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/.test(email)) {
      throw new BadRequestException('A valid recipient email is required.');
    }

    const submission = await this.formSubmissionsRepo.findOne({
      where: { id: submissionId, workOrderId, status: 'submitted' },
    });
    const template = submission
      ? await this.formTemplatesRepo.findOne({
          where: { id: submission.templateId },
        })
      : null;
    const category = `${template?.category || ''} ${template?.name || ''}`
      .toLowerCase()
      .replace(/[_\s-]+/g, '');
    if (!submission?.pdfUrl || !category.includes('workorder'))
      throw new BadRequestException('A submitted Work Order PDF is required.');

    if (submission.pdfDirtyToken)
      throw new BadRequestException('The Work Order PDF is outdated. Regenerate it before emailing the client.');

    const shift = submission.shiftId
      ? await this.formSubmissionsRepo.manager
          .getRepository(WorkOrderShift)
          .findOne({ where: { id: submission.shiftId } })
      : null;

    const pdf = Buffer.from(await this.readGeneratedPdf(submission.pdfUrl));
    if (pdf.length > 20 * 1024 * 1024)
      throw new BadRequestException(
        'The PDF exceeds the 20 MB email attachment limit.',
      );

    const fileName = uniqueDocumentFileName(
      `Work Order ${submission.workOrderNumber || order.orderNumber || ''} - ${project?.name || 'Assignment'}.pdf`,
    );
    const { subject, body } = this.buildWorkOrderEmail(
      email,
      order,
      project,
      shift,
    );

    try {
      return await this.integrations.sendEmailWithAttachment(
        email,
        subject,
        body,
        fileName,
        pdf,
      );
    } catch (error) {
      this.logger.error(
        `Work Order email failed for submission ${submission.id}`,
      );
      throw new BadRequestException(
        'Could not send the Work Order. Check the SendGrid configuration and delivery status before retrying.',
      );
    }
  }

  private buildWorkOrderEmail(
    recipientEmail: string,
    workOrder: WorkOrder,
    project: Project | null,
    shift: WorkOrderShift | null,
  ) {
    const clientName = recipientEmail.split('@')[0] || 'Valued Client';
    const projectNumber = project?.number || workOrder?.orderNumber || 'N/A';
    const shiftDate = shift?.date || workOrder?.startDate || 'N/A';
    const shiftName = shift?.shiftName || 'N/A';
    const jobLocation =
      shift?.address ||
      workOrder?.assignmentAddress ||
      project?.location ||
      'N/A';
    const shiftHours =
      shift?.startTime && shift?.endTime
        ? `${shift.startTime} – ${shift.endTime}`
        : 'N/A';

    const subject = `Work Order Copy – Project #${projectNumber} | ${shiftDate}`;
    const body = `Dear ${clientName},

Please find attached a copy of the Work Order completed on-site for your records.


Work Order Details


* Project #: ${projectNumber}
* Shift Date: ${shiftDate}
* Shift: ${shiftName}
* Job Location: ${jobLocation}
* Shift Hours: ${shiftHours}


The attached document includes the work details recorded on-site and is subject to DR Traffic Control’s internal administrative review.


Best regards,
DR Traffic Control
Operations Team


This is an automated notification from DR Traffic Control.`;

    return { subject, body };
  }

  private async readGeneratedPdf(pdfUrl: string): Promise<Uint8Array> {
    const value = pdfUrl.trim();
    if (value.startsWith('/files/')) {
      const publicRoot = resolve(process.cwd(), 'public');
      const relativePath = decodeURIComponent(
        value.slice('/files/'.length).split('?')[0],
      );
      const filePath = resolve(publicRoot, relativePath);
      if (
        filePath !== publicRoot &&
        !filePath.startsWith(`${publicRoot}${sep}`)
      ) {
        throw new Error('Invalid generated PDF path.');
      }
      return readFile(filePath);
    }

    const parsed = new URL(value);
    if (!['http:', 'https:'].includes(parsed.protocol)) {
      throw new Error('Unsupported generated PDF URL.');
    }
    const response = await fetch(parsed, {
      signal: AbortSignal.timeout(30_000),
    });
    if (!response.ok) {
      throw new Error(`PDF download returned HTTP ${response.status}.`);
    }
    return new Uint8Array(await response.arrayBuffer());
  }

  async findMobileAssignmentsForUser(
    actor: UserAccessContext | undefined,
    query: MobileAssignmentQuery,
  ) {
    const worker = await this.resolveWorkerForMobileUser(actor);
    const search = (query.search || '').trim().toLowerCase();
    const assignments = await this.mergeShiftsWithRelational(
      await this.workOrdersRepo.find({
        order: { createdAt: 'DESC', startDate: 'DESC', id: 'DESC' },
      }),
    );
    const assigned = assignments.filter((wo) =>
      this.workOrderHasNotifiedWorker(wo, worker.id),
    );
    const projectIds = [
      ...new Set(assigned.map((wo) => wo.projectId).filter(Boolean)),
    ];
    const projects =
      projectIds.length > 0
        ? await this.projectsRepo.find({ where: { id: In(projectIds) } })
        : [];
    const projectById = new Map(
      projects.map((project) => [project.id, project]),
    );
    const shiftTemplates = await this.shiftCatalogRepo.find({
      where: { status: 'active' },
    });
    const shiftTemplateById = new Map(
      shiftTemplates.map((shiftTemplate) => [shiftTemplate.id, shiftTemplate]),
    );
    const shiftCompletion = await this.resolveMobileShiftCompletion(assigned);
    const filteredAssignments = assigned.filter((wo) => {
      if (!search) return true;
      const project = projectById.get(wo.projectId);
      const haystack = [
        wo.title,
        wo.orderNumber,
        wo.assignmentAddress,
        wo.assignmentCity,
        wo.assignmentState,
        project?.name,
        project?.number,
        project?.location,
      ]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();
      return haystack.includes(search);
    });

    if (query.page && query.page > 0) {
      const page = Math.max(1, Math.trunc(query.page));
      const limit = Math.min(200, Math.max(1, Math.trunc(query.limit || 20)));
      const filter = query.filter || 'all';
      const serverToday = new Date();
      const serverTodayKey = `${serverToday.getFullYear()}-${String(serverToday.getMonth() + 1).padStart(2, '0')}-${String(serverToday.getDate()).padStart(2, '0')}`;
      const todayKey = /^\d{4}-\d{2}-\d{2}$/.test(query.today || '')
        ? (query.today as string)
        : serverTodayKey;
      const serverNow = new Date();
      const localNowKey = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(
        query.now || '',
      )
        ? (query.now as string)
        : `${serverTodayKey}T${String(serverNow.getHours()).padStart(2, '0')}:${String(serverNow.getMinutes()).padStart(2, '0')}`;
      const today = new Date(`${todayKey}T12:00:00Z`);
      const weekStart = new Date(today);
      const day = today.getUTCDay();
      weekStart.setUTCDate(today.getUTCDate() + (day === 0 ? -6 : 1 - day));
      const weekEnd = new Date(weekStart);
      weekEnd.setUTCDate(weekStart.getUTCDate() + 6);
      const weekStartKey = weekStart.toISOString().slice(0, 10);
      const weekEndKey = weekEnd.toISOString().slice(0, 10);

      const lightweight = filteredAssignments.map((wo) =>
        this.serializeMobileAssignment(
          wo,
          worker.id,
          projectById.get(wo.projectId),
          shiftCompletion.completedShiftKeys,
          shiftCompletion.completedTemplateIdsByShift,
          shiftCompletion.completedAtByShift,
          undefined,
          shiftTemplateById,
        ),
      );
      const rows = lightweight
        .flatMap((assignment) =>
          assignment.shifts.map((shift) => ({ assignment, shift })),
        )
        .filter(({ shift }) => {
          const noResponse =
            shift.effectiveStatus !== 'shift_cancelled' &&
            shift.confirmationStatus === 'pending' &&
            shift.confirmationRequested === true &&
            mobileShiftHasEnded(shift, localNowKey);
          if (filter === 'completed')
            return Boolean(shift.completed) || noResponse;
          if (filter === 'upcoming')
            return !shift.completed && !noResponse && shift.date >= todayKey;
          if (filter === 'this_week') {
            return (
              !shift.completed &&
              !noResponse &&
              shift.date >= weekStartKey &&
              shift.date <= weekEndKey
            );
          }
          return true;
        })
        .sort((a, b) => {
          const aIsPast = a.shift.date < todayKey;
          const bIsPast = b.shift.date < todayKey;
          if (aIsPast !== bIsPast) return aIsPast ? 1 : -1;
          const byDate = aIsPast
            ? b.shift.date.localeCompare(a.shift.date)
            : a.shift.date.localeCompare(b.shift.date);
          if (byDate !== 0) return byDate;
          return (
            (mobileClockMinutes(a.shift.startTime) ?? Number.MAX_SAFE_INTEGER) -
            (mobileClockMinutes(b.shift.startTime) ?? Number.MAX_SAFE_INTEGER)
          );
        });
      const total = rows.length;
      const pageRows = rows.slice((page - 1) * limit, page * limit);
      const pageWorkOrderIds = new Set(
        pageRows.map(({ assignment }) => assignment.id),
      );
      const pageWorkOrders = filteredAssignments.filter((wo) =>
        pageWorkOrderIds.has(wo.id),
      );
      const pageQuickAccessMaps =
        await this.loadMobileQuickAccessMaps(pageWorkOrders);
      const fullById = new Map(
        pageWorkOrders.map((wo) => [
          wo.id,
          this.serializeMobileAssignment(
            wo,
            worker.id,
            projectById.get(wo.projectId),
            shiftCompletion.completedShiftKeys,
            shiftCompletion.completedTemplateIdsByShift,
            shiftCompletion.completedAtByShift,
            pageQuickAccessMaps,
            shiftTemplateById,
          ),
        ]),
      );
      const items = pageRows.map(({ assignment, shift }) => {
        const full = fullById.get(assignment.id) ?? assignment;
        const workOrder = pageWorkOrders.find((wo) => wo.id === assignment.id)!;
        const scoped = this.buildMobileQuickAccess(
          workOrder,
          projectById.get(workOrder.projectId),
          pageQuickAccessMaps,
          new Set([shift.id]),
          query.shiftId,
        );
        return {
          ...full,
          quickAccess: {
            ...full.quickAccess,
            documents: scoped.documents,
            documentCount: scoped.documentCount,
          },
          shifts: [shift],
        };
      });

      return {
        items,
        page,
        limit,
        total,
        hasMore: page * limit < total,
      };
    }

    const quickAccessMaps =
      await this.loadMobileQuickAccessMaps(filteredAssignments);
    return filteredAssignments.map((wo) =>
      this.serializeMobileAssignment(
        wo,
        worker.id,
        projectById.get(wo.projectId),
        shiftCompletion.completedShiftKeys,
        shiftCompletion.completedTemplateIdsByShift,
        shiftCompletion.completedAtByShift,
        quickAccessMaps,
        shiftTemplateById,
        query.shiftId,
      ),
    );
  }

  async findMobileAssignmentForUser(
    actor: UserAccessContext | undefined,
    workOrderId: string,
    documentShiftId?: string,
  ) {
    const worker = await this.resolveWorkerForMobileUser(actor);
    const rawWorkOrder = await this.workOrdersRepo.findOne({
      where: { id: workOrderId },
    });
    if (!rawWorkOrder) throw new NotFoundException('Assignment not found.');

    const [workOrder] = await this.mergeShiftsWithRelational([rawWorkOrder]);
    if (!workOrder || !this.workOrderHasNotifiedWorker(workOrder, worker.id)) {
      throw new NotFoundException('Assignment not found for this worker.');
    }

    const [project, shiftTemplates, shiftCompletion, quickAccessMaps] =
      await Promise.all([
        workOrder.projectId
          ? this.projectsRepo.findOne({ where: { id: workOrder.projectId } })
          : Promise.resolve(null),
        this.shiftCatalogRepo.find({ where: { status: 'active' } }),
        this.resolveMobileShiftCompletion([workOrder]),
        this.loadMobileQuickAccessMaps([workOrder]),
      ]);
    const shiftTemplateById = new Map(
      shiftTemplates.map((shiftTemplate) => [shiftTemplate.id, shiftTemplate]),
    );

    return this.serializeMobileAssignment(
      workOrder,
      worker.id,
      project ?? undefined,
      shiftCompletion.completedShiftKeys,
      shiftCompletion.completedTemplateIdsByShift,
      shiftCompletion.completedAtByShift,
      quickAccessMaps,
      shiftTemplateById,
      documentShiftId,
    );
  }

  async updateMobileShiftConfirmation(
    actor: UserAccessContext | undefined,
    workOrderId: string,
    shiftId: string,
    status: ShiftConfirmationStatus,
  ) {
    if (status !== 'confirmed' && status !== 'declined') {
      throw new BadRequestException(
        'Confirmation status must be confirmed or declined.',
      );
    }

    const worker = await this.resolveWorkerForMobileUser(actor);
    const workOrder = await this.findOne(workOrderId);
    const completedShiftKeys = (
      await this.resolveMobileShiftCompletion([workOrder])
    ).completedShiftKeys;
    if (completedShiftKeys.has(`${workOrderId}:${shiftId}`)) {
      throw new ForbiddenException('Completed shifts cannot be modified.');
    }
    const shifts = normalizeWorkOrderShifts(workOrder.shifts, workOrder.shifts);
    this.logger.log(
      `[mobile-confirmation] shift request workOrder=${workOrderId} shift=${shiftId} worker=${worker.id} email=${worker.email} status=${status}`,
    );
    const shift = shifts.find((item) => item.id === shiftId);
    if (!shift || !Array.isArray(shift.roles)) {
      throw new NotFoundException(`Shift ${shiftId} not found`);
    }
    const role = shift.roles
      .map((item) => item as Record<string, unknown>)
      .find((item) => {
        const assignedWorkers = Array.isArray(item.assignedWorkers)
          ? item.assignedWorkers
          : [];
        return assignedWorkers.includes(worker.id);
      });
    const roleId = typeof role?.id === 'string' ? role.id : '';
    if (!role || !roleId) {
      this.logger.warn(
        `[mobile-confirmation] shift denied workOrder=${workOrderId} shift=${shiftId} worker=${worker.id}: worker not assigned`,
      );
      throw new ForbiddenException('Worker is not assigned to this shift.');
    }
    this.logger.log(
      `[mobile-confirmation] updating shift workOrder=${workOrderId} shift=${shiftId} role=${roleId} worker=${worker.id} status=${status}`,
    );

    const confirmationSnapshot = snapshotWorkerConfirmations(shifts);
    let updated = updateShiftWorkerConfirmation(
      shifts,
      {
        shiftId,
        roleId,
        workerId: worker.id,
      },
      {
        status,
        respondedAt: new Date().toISOString(),
      },
    );
    updated = preserveOtherWorkerConfirmations(updated, confirmationSnapshot, {
      shiftId,
      roleId,
      workerId: worker.id,
    });
    workOrder.shifts = updated;
    const saved = await this.workOrdersRepo.save(workOrder);
    this.realtime.emitTableUpdated('work_orders');
    await this.shiftsWrite.updateWorkerConfirmation({
      workOrderId: workOrderId,
      shiftId,
      roleId,
      workerId: worker.id,
      status,
      respondedAt: new Date().toISOString(),
    });
    await this.refreshShifts(saved);
    this.logger.log(
      `[mobile-confirmation] shift saved workOrder=${workOrderId} shift=${shiftId} worker=${worker.id} status=${status}`,
    );
    return this.serializeMobileAssignment(saved, worker.id);
  }

  async updateMobileAssignmentConfirmation(
    actor: UserAccessContext | undefined,
    workOrderId: string,
    status: ShiftConfirmationStatus,
  ) {
    if (status !== 'confirmed' && status !== 'declined') {
      throw new BadRequestException(
        'Confirmation status must be confirmed or declined.',
      );
    }

    const worker = await this.resolveWorkerForMobileUser(actor);
    const workOrder = await this.findOne(workOrderId);
    const completedShiftKeys = (
      await this.resolveMobileShiftCompletion([workOrder])
    ).completedShiftKeys;
    const shifts = normalizeWorkOrderShifts(workOrder.shifts, workOrder.shifts);
    let updatedCount = 0;
    const touchedShifts: string[] = [];
    const respondedAt = new Date().toISOString();

    this.logger.log(
      `[mobile-confirmation] assignment request workOrder=${workOrderId} worker=${worker.id} email=${worker.email} status=${status}`,
    );

    const confirmationSnapshot = snapshotWorkerConfirmations(shifts);
    const touchedTargets: Array<{ shiftId: string; roleId: string }> = [];
    const nextShifts = shifts.map((shift) => {
      const shiftId = typeof shift.id === 'string' ? shift.id : '';
      if (!shiftId) return shift;
      if (completedShiftKeys.has(`${workOrderId}:${shiftId}`)) return shift;
      const shiftRoles = Array.isArray(shift.roles) ? shift.roles : [];
      let shiftUpdated = false;

      const nextRoles = shiftRoles.map((item) => {
        const role = item as Record<string, unknown>;
        const assignedWorkers = Array.isArray(role.assignedWorkers)
          ? role.assignedWorkers
          : [];
        if (!assignedWorkers.includes(worker.id)) return role;

        const roleId = typeof role.id === 'string' ? role.id : '';
        const confirmations = Array.isArray(role.workerConfirmations)
          ? (role.workerConfirmations as Record<string, unknown>[])
          : [];
        const hasConfirmation = confirmations.some(
          (confirmation) => confirmation?.workerId === worker.id,
        );
        const current = confirmations.find(
          (confirmation) => confirmation?.workerId === worker.id,
        );
        if (current?.status === status) return role;

        touchedTargets.push({ shiftId, roleId });

        this.logger.log(
          `[mobile-confirmation] updating assignment shift workOrder=${workOrderId} shift=${shiftId} role=${roleId || 'unknown'} worker=${worker.id} from=${String(current?.status || 'pending')} to=${status}`,
        );

        const nextConfirmations = hasConfirmation
          ? confirmations.map((confirmation) => {
              if (confirmation?.workerId !== worker.id) return confirmation;
              return {
                ...confirmation,
                workerId: worker.id,
                status,
                respondedAt,
              };
            })
          : [
              ...confirmations,
              {
                workerId: worker.id,
                status,
                respondedAt,
              },
            ];

        shiftUpdated = true;
        updatedCount += 1;
        return {
          ...role,
          workerConfirmations: nextConfirmations,
        };
      });

      if (!shiftUpdated) return shift;
      touchedShifts.push(shiftId);
      return {
        ...shift,
        roles: nextRoles,
      };
    });

    if (updatedCount === 0) {
      this.logger.log(
        `[mobile-confirmation] assignment no-op workOrder=${workOrderId} worker=${worker.id} status=${status}`,
      );
      return this.serializeMobileAssignment(workOrder, worker.id);
    }

    const targets: Array<{
      shiftId: string;
      roleId: string;
      workerId: string;
    }> = [];
    for (const shift of nextShifts) {
      const shiftId =
        typeof (shift as { id?: unknown }).id === 'string'
          ? (shift as { id: string }).id
          : '';
      if (!shiftId) continue;
      const roles = Array.isArray((shift as { roles?: unknown }).roles)
        ? (shift as { roles: Record<string, unknown>[] }).roles
        : [];
      for (const role of roles) {
        const roleId = typeof role.id === 'string' ? role.id : '';
        if (!roleId) continue;
        const assignedWorkers = Array.isArray(role.assignedWorkers)
          ? (role.assignedWorkers as string[])
          : [];
        for (const wid of assignedWorkers) {
          targets.push({ shiftId, roleId, workerId: wid });
        }
      }
    }
    let guarded = nextShifts;
    for (const t of targets) {
      guarded = preserveOtherWorkerConfirmations(
        guarded,
        confirmationSnapshot,
        t,
      );
    }
    workOrder.shifts = guarded;
    const saved = await this.workOrdersRepo.save(workOrder);
    this.realtime.emitTableUpdated('work_orders');
    for (const t of touchedTargets) {
      await this.shiftsWrite.updateWorkerConfirmation({
        workOrderId: workOrderId,
        shiftId: t.shiftId,
        roleId: t.roleId,
        workerId: worker.id,
        status,
        respondedAt,
      });
    }
    await this.refreshShifts(saved);
    this.logger.log(
      `[mobile-confirmation] assignment saved workOrder=${workOrderId} worker=${worker.id} status=${status} updatedCount=${updatedCount} shifts=${touchedShifts.join(',')}`,
    );
    return this.serializeMobileAssignment(saved, worker.id);
  }

  async findOne(id: string) {
    const workOrder = await this.workOrdersRepo.findOne({ where: { id } });
    if (!workOrder) throw new NotFoundException(`Assignment ${id} not found`);
    const [merged] = await this.mergeShiftsWithRelational([workOrder]);
    return merged;
  }

  private async resolveWorkerForMobileUser(
    actor: UserAccessContext | undefined,
  ) {
    const email = actor?.email?.trim().toLowerCase();
    if (!email)
      throw new ForbiddenException('Authenticated user email is required.');

    const worker = await findWorkerForActor(this.workerRepo, actor);
    if (!worker) {
      throw new ForbiddenException(
        'No worker profile is linked to this user email.',
      );
    }
    return worker;
  }

  private workerWasNotifiedForRole(
    role: Record<string, unknown>,
    workerId: string,
  ): boolean {
    const confirmations = Array.isArray(role.workerConfirmations)
      ? (role.workerConfirmations as Record<string, unknown>[])
      : [];
    const confirmation = confirmations.find(
      (item) => item.workerId === workerId,
    );
    return Boolean(
      (typeof confirmation?.requestedAt === 'string' &&
        confirmation.requestedAt.trim()) ||
      (typeof confirmation?.notificationChannel === 'string' &&
        confirmation.notificationChannel.trim()),
    );
  }

  private workerDeclinedRole(
    role: Record<string, unknown>,
    workerId: string,
  ): boolean {
    const confirmations = Array.isArray(role.workerConfirmations)
      ? (role.workerConfirmations as Record<string, unknown>[])
      : [];
    const confirmation = confirmations.find(
      (item) => item.workerId === workerId,
    );
    return confirmation?.status === 'declined';
  }

  private workOrderHasNotifiedWorker(workOrder: WorkOrder, workerId: string) {
    const shifts = Array.isArray(workOrder.shifts) ? workOrder.shifts : [];
    return shifts.some((shift) => {
      const roles = Array.isArray(shift.roles)
        ? (shift.roles as Record<string, unknown>[])
        : [];
      return roles.some((role) => {
        const assignedWorkers = Array.isArray(role.assignedWorkers)
          ? role.assignedWorkers
          : [];
        return (
          assignedWorkers.includes(workerId) &&
          this.workerWasNotifiedForRole(role, workerId) &&
          !this.workerDeclinedRole(role, workerId)
        );
      });
    });
  }

  private async resolveMobileShiftCompletion(
    workOrders: WorkOrder[],
  ): Promise<MobileShiftCompletion> {
    const workOrderIds = [
      ...new Set(workOrders.map((wo) => wo.id).filter(Boolean)),
    ];
    if (workOrderIds.length === 0) {
      return {
        completedShiftKeys: new Set<string>(),
        completedTemplateIdsByShift: new Map<string, Set<string>>(),
        completedAtByShift: new Map<string, Date>(),
      };
    }

    const [submissions, templates] = await Promise.all([
      this.formSubmissionsRepo.find({
        where: {
          workOrderId: In(workOrderIds),
          status: 'submitted',
        },
      }),
      this.formTemplatesRepo.find(),
    ]);
    const eligibleSubmissions = submissions.filter(countsTowardShiftCompletion);
    const submittedKeys = new Set(
      eligibleSubmissions.map(
        (submission) =>
          `${submission.workOrderId}:${submission.shiftId}:${submission.templateId}`,
      ),
    );
    const completedShiftKeys = new Set<string>();
    const completedTemplateIdsByShift = new Map<string, Set<string>>();
    const completedAtByShift = new Map<string, Date>();
    const completedTimesheetWorkersByTemplate = new Map<string, Set<string>>();
    const timesheetTemplateIds = new Set(
      templates
        .filter((template) => this.isTimesheetTemplate(template))
        .map((template) => template.id),
    );
    for (const submission of eligibleSubmissions) {
      if (!timesheetTemplateIds.has(submission.templateId)) continue;
      const templateKey = `${submission.workOrderId}:${submission.shiftId}:${submission.templateId}`;
      const completedWorkers =
        completedTimesheetWorkersByTemplate.get(templateKey) ??
        new Set<string>();
      for (const row of this.findTimesheetRows(submission.data ?? {})) {
        const workerId =
          typeof row.workerId === 'string' ? row.workerId.trim() : '';
        const rowStatus =
          typeof row.status === 'string' ? row.status.trim().toLowerCase() : '';
        if (
          workerId &&
          ['completed', 'submitted', 'done', 'approved'].includes(rowStatus)
        ) {
          completedWorkers.add(workerId);
        }
      }
      completedTimesheetWorkersByTemplate.set(templateKey, completedWorkers);
    }

    for (const workOrder of workOrders) {
      const shifts = Array.isArray(workOrder.shifts) ? workOrder.shifts : [];
      for (const shift of shifts) {
        const record = shift;
        const shiftId = typeof record.id === 'string' ? record.id : '';
        if (!shiftId) continue;
        const pickedTemplateIds = new Set(
          (Array.isArray(record.formTemplateIds)
            ? record.formTemplateIds
            : []
          ).filter(
            (id): id is string => typeof id === 'string' && Boolean(id.trim()),
          ),
        );
        const requiredTemplates = templates.filter((template) => {
          if (
            template.isRequired === false ||
            !pickedTemplateIds.has(template.id)
          )
            return false;
          if (this.isIncidentTemplate(template)) return false;
          return (
            this.isWorkOrderTemplate(template) ||
            this.isTimesheetTemplate(template)
          );
        });
        if (requiredTemplates.length === 0) continue;
        const shiftKey = `${workOrder.id}:${shiftId}`;
        const assignedWorkerIds = this.assignedWorkerIdsForShift(record);
        const completedTemplateIds = new Set<string>();
        for (const template of requiredTemplates) {
          const isTimesheet = this.isTimesheetTemplate(template);
          const templateKey = `${shiftKey}:${template.id}`;
          const hasDirectSubmission =
            !isTimesheet && submittedKeys.has(templateKey);
          const completedTimesheetWorkers =
            completedTimesheetWorkersByTemplate.get(templateKey);
          const hasSharedTimesheets =
            isTimesheet &&
            assignedWorkerIds.size > 0 &&
            [...assignedWorkerIds].every((workerId) =>
              completedTimesheetWorkers?.has(workerId),
            );
          if (hasDirectSubmission || hasSharedTimesheets) {
            completedTemplateIds.add(template.id);
          }
        }
        completedTemplateIdsByShift.set(shiftKey, completedTemplateIds);
        const hasEveryRequired = requiredTemplates.every((template) =>
          completedTemplateIds.has(template.id),
        );
        if (hasEveryRequired) {
          completedShiftKeys.add(shiftKey);
          const completedAt = eligibleSubmissions
            .filter(
              (submission) =>
                `${submission.workOrderId}:${submission.shiftId}` === shiftKey,
            )
            .map(
              (submission) =>
                submission.submittedAt ??
                submission.updatedAt ??
                submission.createdAt,
            )
            .filter(
              (value): value is Date =>
                value instanceof Date && !Number.isNaN(value.getTime()),
            )
            .sort((a, b) => b.getTime() - a.getTime())[0];
          if (completedAt) completedAtByShift.set(shiftKey, completedAt);
        }
      }
    }

    return {
      completedShiftKeys,
      completedTemplateIdsByShift,
      completedAtByShift,
    };
  }

  private async resolveCompletedMobileShiftKeys(workOrders: WorkOrder[]) {
    return (await this.resolveMobileShiftCompletion(workOrders))
      .completedShiftKeys;
  }

  async assertShiftMutable(
    workOrderId: string,
    shiftId: string,
  ): Promise<void> {
    const workOrder = await this.findOne(workOrderId);
    const shiftExists = (workOrder.shifts ?? []).some(
      (shift) => String(shift.id || '') === shiftId,
    );
    if (!shiftExists) {
      throw new NotFoundException(`Shift ${shiftId} not found`);
    }
    const completedShiftKeys = (
      await this.resolveMobileShiftCompletion([workOrder])
    ).completedShiftKeys;
    if (completedShiftKeys.has(`${workOrderId}:${shiftId}`)) {
      throw new ForbiddenException(
        `Completed shift ${shiftId} cannot be modified.`,
      );
    }
  }

  private isTimesheetTemplate(template: FormTemplate) {
    return [template.category, template.name]
      .filter(Boolean)
      .some((value) =>
        String(value).toLowerCase().replace(/\s+/g, '').includes('timesheet'),
      );
  }

  private isWorkOrderTemplate(template: FormTemplate) {
    const text = [template.category, template.name]
      .filter(Boolean)
      .map((value) => String(value).toLowerCase())
      .join(' ');
    return (
      text.replace(/[\s_-]+/g, '').includes('workorder') || /\bwo\b/.test(text)
    );
  }

  private isIncidentTemplate(template: FormTemplate) {
    return [template.category, template.name]
      .filter(Boolean)
      .some((value) =>
        String(value).toLowerCase().replace(/\s+/g, '').includes('incident'),
      );
  }

  private findTimesheetRows(data: Record<string, unknown>) {
    const rows: Record<string, unknown>[] = [];
    for (const value of Object.values(data)) {
      if (!Array.isArray(value)) continue;
      for (const entry of value) {
        if (
          typeof entry === 'object' &&
          entry !== null &&
          typeof (entry as Record<string, unknown>).workerId === 'string'
        ) {
          rows.push(entry as Record<string, unknown>);
        }
      }
    }
    return rows;
  }

  private assignedWorkerIdsForShift(shift: Record<string, unknown>) {
    const workerIds = new Set<string>();
    const roles = Array.isArray(shift.roles) ? shift.roles : [];
    for (const rawRole of roles) {
      if (!rawRole || typeof rawRole !== 'object') continue;
      const role = rawRole as Record<string, unknown>;
      const assignedWorkers = Array.isArray(role.assignedWorkers)
        ? role.assignedWorkers
        : [];
      for (const workerId of assignedWorkers) {
        if (typeof workerId === 'string' && workerId.trim()) {
          workerIds.add(workerId.trim());
        }
      }
    }
    return workerIds;
  }

  private serializeMobileAssignment(
    workOrder: WorkOrder,
    workerId: string,
    project?: Project,
    completedShiftKeys = new Set<string>(),
    completedTemplateIdsByShift = new Map<string, Set<string>>(),
    completedAtByShift = new Map<string, Date>(),
    quickAccessMaps?: {
      workerById: Map<string, Worker>;
      equipmentById: Map<string, Equipment>;
      materialById: Map<string, Material>;
      clientById: Map<string, Client>;
      pdfSubmissionsByWorkOrderId: Map<string, FormSubmission[]>;
      resourceSubmissionsByWorkOrderId: Map<string, FormSubmission[]>;
    },
    shiftTemplateById = new Map<string, ShiftCatalog>(),
    documentShiftId?: string,
  ) {
    const workerShifts = (
      Array.isArray(workOrder.shifts) ? workOrder.shifts : []
    )
      .map((shift) => {
        const record = shift;
        const roles = Array.isArray(record.roles)
          ? (record.roles as Record<string, unknown>[])
          : [];
        const role = roles.find((item) => {
          const assignedWorkers = Array.isArray(item.assignedWorkers)
            ? item.assignedWorkers
            : [];
          return (
            assignedWorkers.includes(workerId) &&
            this.workerWasNotifiedForRole(item, workerId) &&
            !this.workerDeclinedRole(item, workerId)
          );
        });
        if (!role) return null;
        const confirmations = Array.isArray(role.workerConfirmations)
          ? (role.workerConfirmations as Record<string, unknown>[])
          : [];
        const confirmation = confirmations.find(
          (item) => item.workerId === workerId,
        );
        const shiftTemplateId =
          typeof record.shiftTemplateId === 'string'
            ? record.shiftTemplateId
            : '';
        const shiftTemplate = shiftTemplateById.get(shiftTemplateId);
        const startTime =
          typeof role.startTime === 'string'
            ? role.startTime
            : typeof record.defaultRoleStartTime === 'string'
              ? record.defaultRoleStartTime
              : typeof record.startTime === 'string'
                ? record.startTime
                : '';
        const resolvedShiftTemplate =
          shiftTemplate ??
          [...shiftTemplateById.values()].find(
            (candidate) =>
              mobileClockMinutes(candidate.startTime) ===
              mobileClockMinutes(startTime),
          );
        const effectiveStatus = computeShiftStatus({
          workOrderId: workOrder.id,
          shift: record,
          completion: {
            isShiftCompleted: (workOrderId, shiftId) =>
              completedShiftKeys.has(`${workOrderId}:${shiftId}`),
          },
        }).status;
        if (
          effectiveStatus === 'shift_cancelled' &&
          confirmation?.cancellationAcknowledgedAt
        )
          return null;
        return {
          id: typeof record.id === 'string' ? record.id : '',
          shiftName:
            typeof record.shiftName === 'string' ? record.shiftName : '',
          date: typeof record.date === 'string' ? record.date : '',
          shiftTypeName: resolvedShiftTemplate?.name || '',
          startTime,
          endTime:
            mobileShiftEndTime(startTime, resolvedShiftTemplate) ||
            (typeof record.endTime === 'string' ? record.endTime : ''),
          roleId: typeof role.id === 'string' ? role.id : '',
          roleName: typeof role.roleName === 'string' ? role.roleName : '',
          address: typeof record.address === 'string' ? record.address : '',
          crossStreetLocationDetail:
            typeof record.crossStreetLocationDetail === 'string'
              ? record.crossStreetLocationDetail
              : '',
          ...mobileDestination(record, workOrder, project),
          confirmationStatus:
            confirmation?.status === 'confirmed' ||
            confirmation?.status === 'declined'
              ? confirmation.status
              : 'pending',
          confirmationRequested: Boolean(
            (typeof confirmation?.requestedAt === 'string' &&
              confirmation.requestedAt.trim()) ||
            (typeof confirmation?.notificationChannel === 'string' &&
              confirmation.notificationChannel.trim()),
          ),
          cancellationAcknowledgedAt:
            typeof confirmation?.cancellationAcknowledgedAt === 'string'
              ? confirmation.cancellationAcknowledgedAt
              : undefined,
          cancellationNotificationId:
            typeof confirmation?.cancellationNotificationId === 'string'
              ? confirmation.cancellationNotificationId
              : undefined,
          effectiveStatus,
          completed: completedShiftKeys.has(
            `${workOrder.id}:${typeof record.id === 'string' ? record.id : ''}`,
          ),
          completedAt: completedAtByShift
            .get(
              `${workOrder.id}:${typeof record.id === 'string' ? record.id : ''}`,
            )
            ?.toISOString(),
          completedFormTemplateIds: [
            ...(completedTemplateIdsByShift.get(
              `${workOrder.id}:${typeof record.id === 'string' ? record.id : ''}`,
            ) ?? new Set<string>()),
          ],
          pmApproved: Boolean(record.pmApprovedAt),
          canManageWorkOrder: Array.isArray(record.workOrderAuthorizedWorkerIds)
            ? record.workOrderAuthorizedWorkerIds.includes(workerId)
            : false,
        };
      })
      .filter((shift): shift is NonNullable<typeof shift> => Boolean(shift))
      .sort((a, b) => {
        const byDate = a.date.localeCompare(b.date);
        if (byDate !== 0) return byDate;
        return (
          (mobileClockMinutes(a.startTime) ?? Number.MAX_SAFE_INTEGER) -
          (mobileClockMinutes(b.startTime) ?? Number.MAX_SAFE_INTEGER)
        );
      });
    const visibleShiftIds = new Set(
      workerShifts.map((shift) => shift.id).filter(Boolean),
    );
    const quickAccess = this.buildMobileQuickAccess(
      workOrder,
      project,
      quickAccessMaps,
      visibleShiftIds,
      documentShiftId,
    );

    return {
      id: workOrder.id,
      orderNumber: workOrder.orderNumber || workOrder.id,
      title: workOrder.title,
      startDate: workOrder.startDate,
      endDate: workOrder.endDate,
      projectId: workOrder.projectId,
      projectNumber: project?.number || '',
      projectName: project?.name || '',
      location: this.formatMobileLocation(workOrder, project),
      quickAccess,
      shifts: workerShifts,
    };
  }

  private async loadMobileQuickAccessMaps(workOrders: WorkOrder[]) {
    const workerIds = new Set<string>();
    const projectIds = new Set<string>();
    const workOrderIds = new Set<string>();
    for (const workOrder of workOrders) {
      const ids = this.collectMobileQuickAccessIds(workOrder);
      ids.workerIds.forEach((id) => workerIds.add(id));
      if (workOrder.projectId) projectIds.add(workOrder.projectId);
      if (workOrder.id) workOrderIds.add(workOrder.id);
    }

    const projects =
      projectIds.size > 0
        ? await this.projectsRepo.find({ where: { id: In([...projectIds]) } })
        : [];
    const clientIds = [
      ...new Set(projects.map((project) => project.clientId).filter(Boolean)),
    ];

    const [workers, clients, submissions]: [
      Worker[],
      Client[],
      FormSubmission[],
    ] = await Promise.all([
      workerIds.size > 0
        ? this.workerRepo.find({ where: { id: In([...workerIds]) } })
        : Promise.resolve([]),
      clientIds.length > 0
        ? this.clientsRepo.find({ where: { id: In(clientIds) } })
        : Promise.resolve([]),
      workOrderIds.size > 0
        ? this.formSubmissionsRepo.find({
            where: { workOrderId: In([...workOrderIds]), status: 'submitted' },
          })
        : Promise.resolve([]),
    ]);
    const { equipmentIds, materialIds } =
      this.collectSubmittedResourceIds(submissions);
    const [equipment, materials] = await Promise.all([
      equipmentIds.size > 0
        ? this.equipmentRepo.find({ where: { id: In([...equipmentIds]) } })
        : Promise.resolve([]),
      materialIds.size > 0
        ? this.materialsRepo.find({
            where: { id: In([...materialIds]) },
            withDeleted: true,
          })
        : Promise.resolve([]),
    ]);
    const pdfSubmissionsByWorkOrderId = new Map<string, FormSubmission[]>();
    submissions
      .filter((submission) => submission.pdfUrl?.trim())
      .forEach((submission) => {
        const rows =
          pdfSubmissionsByWorkOrderId.get(submission.workOrderId) || [];
        rows.push(submission);
        pdfSubmissionsByWorkOrderId.set(submission.workOrderId, rows);
      });
    const resourceSubmissionsByWorkOrderId = new Map<
      string,
      FormSubmission[]
    >();
    submissions.forEach((submission) => {
      const ids = this.collectSubmittedResourceIds([submission]);
      if (ids.equipmentIds.size === 0 && ids.materialIds.size === 0) return;
      const rows =
        resourceSubmissionsByWorkOrderId.get(submission.workOrderId) || [];
      rows.push(submission);
      resourceSubmissionsByWorkOrderId.set(submission.workOrderId, rows);
    });

    return {
      workerById: new Map<string, Worker>(
        workers.map((item) => [item.id, item]),
      ),
      equipmentById: new Map<string, Equipment>(
        equipment.map((item) => [item.id, item]),
      ),
      materialById: new Map<string, Material>(
        materials.map((item) => [item.id, item]),
      ),
      clientById: new Map<string, Client>(
        clients.map((item) => [item.id, item]),
      ),
      pdfSubmissionsByWorkOrderId,
      resourceSubmissionsByWorkOrderId,
    };
  }

  private collectSubmittedResourceIds(
    submissions: FormSubmission[],
    visibleShiftIds?: Set<string>,
  ) {
    const equipmentIds = new Set<string>();
    const materialIds = new Set<string>();
    const equipmentShiftIds = new Map<string, Set<string>>();
    const materialShiftIds = new Map<string, Set<string>>();
    for (const submission of submissions) {
      const shiftId =
        typeof submission.shiftId === 'string' ? submission.shiftId.trim() : '';
      if (visibleShiftIds && (!shiftId || !visibleShiftIds.has(shiftId))) {
        continue;
      }
      const pending: unknown[] = [submission.data];
      for (let index = 0; index < pending.length; index += 1) {
        const value = pending[index];
        if (Array.isArray(value)) {
          for (const entry of value) {
            if (!entry || typeof entry !== 'object' || Array.isArray(entry))
              continue;
            const row = entry as Record<string, unknown>;
            if (typeof row.equipmentId === 'string' && row.equipmentId.trim()) {
              const equipmentId = row.equipmentId.trim();
              equipmentIds.add(equipmentId);
              if (shiftId) {
                const shiftIds =
                  equipmentShiftIds.get(equipmentId) ?? new Set<string>();
                shiftIds.add(shiftId);
                equipmentShiftIds.set(equipmentId, shiftIds);
              }
            }
            if (typeof row.materialId === 'string' && row.materialId.trim()) {
              const materialId = row.materialId.trim();
              materialIds.add(materialId);
              if (shiftId) {
                const shiftIds =
                  materialShiftIds.get(materialId) ?? new Set<string>();
                shiftIds.add(shiftId);
                materialShiftIds.set(materialId, shiftIds);
              }
            }
          }
          continue;
        }
        if (value && typeof value === 'object') {
          pending.push(...Object.values(value as Record<string, unknown>));
        }
      }
    }
    return {
      equipmentIds,
      materialIds,
      equipmentShiftIds,
      materialShiftIds,
    };
  }

  private collectMobileQuickAccessIds(
    workOrder: WorkOrder,
    visibleShiftIds?: Set<string>,
  ) {
    const workerIds = new Set<string>();
    for (const shift of Array.isArray(workOrder.shifts)
      ? workOrder.shifts
      : []) {
      const shiftId = typeof shift.id === 'string' ? String(shift.id) : '';
      if (visibleShiftIds && (!shiftId || !visibleShiftIds.has(shiftId)))
        continue;
      const roles = Array.isArray(shift.roles)
        ? (shift.roles as Record<string, unknown>[])
        : [];
      for (const role of roles) {
        if (Array.isArray(role.assignedWorkers)) {
          role.assignedWorkers
            .filter(
              (id): id is string =>
                typeof id === 'string' && id.trim().length > 0,
            )
            .forEach((id) => workerIds.add(id));
        }
      }
    }

    return { workerIds };
  }

  private buildMobileQuickAccess(
    workOrder: WorkOrder,
    project?: Project,
    maps?: {
      workerById: Map<string, Worker>;
      equipmentById: Map<string, Equipment>;
      materialById: Map<string, Material>;
      clientById: Map<string, Client>;
      pdfSubmissionsByWorkOrderId: Map<string, FormSubmission[]>;
      resourceSubmissionsByWorkOrderId: Map<string, FormSubmission[]>;
    },
    visibleShiftIds?: Set<string>,
    documentShiftId?: string,
  ) {
    let visibleDocumentTypes: Set<string> | undefined;
    const visibleShiftNotes: MobileQuickAccessNote[] = [];
    for (const rawShift of Array.isArray(workOrder.shifts)
      ? workOrder.shifts
      : []) {
      const shift = rawShift as unknown as Record<string, unknown>;
      const shiftId = typeof shift.id === 'string' ? shift.id : '';
      if (visibleShiftIds && (!shiftId || !visibleShiftIds.has(shiftId)))
        continue;
      const selected = Array.isArray(shift.visibleDocumentTypes)
        ? shift.visibleDocumentTypes.filter(
            (item): item is string => typeof item === 'string',
          )
        : [];
      // Legacy clients omit the shift: only expose documents allowed in every
      // visible shift. A requested shift must also belong to visibleShiftIds.
      if (documentShiftId === undefined || shiftId === documentShiftId) {
        const selectedUrls = new Set(selected);
        visibleDocumentTypes =
          visibleDocumentTypes === undefined
            ? selectedUrls
            : new Set(
                [...visibleDocumentTypes].filter((url) =>
                  selectedUrls.has(url),
                ),
              );
      }
      if (typeof shift.notes === 'string' && shift.notes.trim()) {
        visibleShiftNotes.push({
          id: `shift_note_${shiftId}`,
          shiftId,
          title: 'Shift Notes',
          body: shift.notes.trim(),
        });
      }
    }
    const { workerIds } = this.collectMobileQuickAccessIds(
      workOrder,
      visibleShiftIds,
    );
    const { equipmentIds, materialIds, equipmentShiftIds, materialShiftIds } =
      this.collectSubmittedResourceIds(
        maps?.resourceSubmissionsByWorkOrderId.get(workOrder.id) || [],
        visibleShiftIds,
      );
    const crew = [...workerIds].map((id) => {
      const worker = maps?.workerById.get(id);
      const name = worker
        ? `${worker.firstName} ${worker.lastName}`.trim() ||
          worker.email ||
          worker.id
        : id;
      const allShiftRoles = this.shiftRolesForWorker(workOrder, id);
      const shiftRoles = visibleShiftIds
        ? Object.fromEntries(
            Object.entries(allShiftRoles).filter(([shiftId]) =>
              visibleShiftIds.has(shiftId),
            ),
          )
        : allShiftRoles;
      const shiftIds = Object.keys(shiftRoles);
      const roleNames = [...new Set(Object.values(shiftRoles).flat())];
      return {
        id,
        name,
        initials: this.initialsFromName(name),
        roleLine:
          roleNames.join(', ') ||
          worker?.role ||
          worker?.type ||
          'Assigned crew',
        badge: worker?.type || worker?.role || 'Crew',
        phone: worker?.phone || '',
        shiftIds,
        shiftRoles,
      };
    });
    const equipment = [
      ...[...equipmentIds].map((id) => {
        const item = maps?.equipmentById.get(id);
        return {
          id,
          name: item?.name || id,
          description:
            item?.notes || item?.brand || item?.type || 'Assigned equipment',
          status: item?.status || 'Assigned',
          type: item?.type || 'Equipment',
          identifier: item?.identifier || '',
          kind: 'equipment',
          shiftIds: [...(equipmentShiftIds.get(id) ?? [])],
        };
      }),
      ...[...materialIds].map((id) => {
        const item = maps?.materialById.get(id);
        return {
          id,
          name: item?.name || id,
          description:
            item?.notes || item?.brand || item?.type || 'Assigned material',
          status: item?.status || 'Assigned',
          type: item?.type || 'Material',
          identifier: item?.identifier || '',
          sku: item?.sku || '',
          kind: 'material',
          shiftIds: [...(materialShiftIds.get(id) ?? [])],
        };
      }),
    ];
    const notes = [
      ...visibleShiftNotes,
      workOrder.dispatchNote?.trim()
        ? {
            id: 'dispatchNote',
            title: 'Dispatch Note',
            body: workOrder.dispatchNote.trim(),
          }
        : null,
      workOrder.notes?.trim()
        ? { id: 'notes', title: 'Notes', body: workOrder.notes.trim() }
        : null,
    ].filter((item): item is MobileQuickAccessNote => Boolean(item));
    const allDocuments = [
      ...(maps?.pdfSubmissionsByWorkOrderId.get(workOrder.id) || []).map(
        (submission, index) => ({
          id: `generated_pdf_${submission.id || index}`,
          title: this.generatedPdfTitle(submission, index),
          url: submission.pdfUrl,
          tag: submission.pdfDirtyToken ? 'PDF outdated' : 'Generated PDF',
        }),
      ),
      ...(workOrder.fileUploads || []).filter(Boolean).map((url, index) => ({
        id: `file_${index}`,
        title: this.fileNameFromUrl(url),
        url,
        tag: 'Required',
      })),
      ...(workOrder.attachments || []).filter(Boolean).map((url, index) => ({
        id: `attachment_${index}`,
        title: this.fileNameFromUrl(url),
        url,
        tag: 'Reference',
      })),
    ];
    const documents = allDocuments.filter((document) =>
      visibleDocumentTypes?.has(document.url),
    );
    const client = project?.clientId?.trim()
      ? (maps?.clientById.get(project.clientId) ?? null)
      : null;

    return {
      crewCount: crew.length,
      equipmentCount: equipment.length,
      hasClient: Boolean(client),
      hasNotes: notes.length > 0,
      documentCount: documents.length,
      crew,
      equipment,
      client: client
        ? {
            id: client.id,
            name: client.name,
            contactName: client.contactName,
            email: client.email,
            phone: client.phone,
            website: client.website,
            address: [
              client.address,
              client.city,
              client.state,
              client.zipCode,
              client.country,
            ]
              .map((item) => item?.trim())
              .filter(Boolean)
              .join(', '),
            projectNumber: project?.number || '',
            projectManager: project?.projectManager || '',
            projectManagerEmail: project?.projectManagerEmail || '',
          }
        : null,
      notes,
      documents,
    };
  }

  private mobileDocumentIsVisible(
    title: string,
    id: string,
    allowed: Set<string>,
  ) {
    const key = `${title} ${id}`.toLowerCase();
    if (key.includes('timesheet')) return allowed.has('Timesheet');
    if (key.includes('incident')) return allowed.has('Incident Report');
    if (
      key.includes('site map') ||
      key.includes('sitemap') ||
      key.includes('site-map')
    )
      return allowed.has('Site Map');
    if (key.includes('safety')) return allowed.has('Safety Plan');
    return allowed.has('Work Order');
  }

  private roleNamesForWorker(workOrder: WorkOrder, workerId: string) {
    const names = new Set<string>();
    for (const shift of Array.isArray(workOrder.shifts)
      ? workOrder.shifts
      : []) {
      const roles = Array.isArray(shift.roles)
        ? (shift.roles as Record<string, unknown>[])
        : [];
      for (const role of roles) {
        const assignedWorkers = Array.isArray(role.assignedWorkers)
          ? role.assignedWorkers
          : [];
        if (!assignedWorkers.includes(workerId)) continue;
        if (typeof role.roleName === 'string' && role.roleName.trim())
          names.add(role.roleName.trim());
      }
    }
    return [...names];
  }

  private shiftRolesForWorker(workOrder: WorkOrder, workerId: string) {
    const rolesByShift: Record<string, string[]> = {};
    for (const shift of Array.isArray(workOrder.shifts)
      ? workOrder.shifts
      : []) {
      const shiftRecord = shift;
      const shiftId = typeof shiftRecord.id === 'string' ? shiftRecord.id : '';
      if (!shiftId) continue;
      const roleNames = new Set<string>();
      const roles = Array.isArray(shiftRecord.roles)
        ? (shiftRecord.roles as Record<string, unknown>[])
        : [];
      for (const role of roles) {
        const assignedWorkers = Array.isArray(role.assignedWorkers)
          ? role.assignedWorkers
          : [];
        if (!assignedWorkers.includes(workerId)) continue;
        if (typeof role.roleName === 'string' && role.roleName.trim()) {
          roleNames.add(role.roleName.trim());
        }
      }
      if (roleNames.size > 0) {
        rolesByShift[shiftId] = [...roleNames];
      }
    }
    return rolesByShift;
  }

  private initialsFromName(name: string) {
    const parts = name.trim().split(/\s+/).filter(Boolean);
    return (parts[0]?.[0] || '?') + (parts[1]?.[0] || '');
  }

  private fileNameFromUrl(url: string) {
    const clean = url.split('?')[0] || url;
    const name = clean.split('/').pop() || 'Document';
    try {
      return decodeURIComponent(name).replace(
        /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}-/i,
        '',
      );
    } catch {
      return name;
    }
  }

  private generatedPdfTitle(submission: FormSubmission, index: number) {
    const fileName = this.fileNameFromUrl(submission.pdfUrl || '');
    if (fileName !== 'Document' && !/^[0-9a-f-]{32,}\.pdf$/i.test(fileName)) {
      return fileName;
    }
    const submittedAt = submission.submittedAt
      ? new Date(submission.submittedAt).toISOString().slice(0, 10)
      : '';
    return [
      submission.workOrderNumber
        ? `Work Order ${submission.workOrderNumber}`
        : `Form ${index + 1}`,
      submittedAt,
    ]
      .filter(Boolean)
      .join(' - ');
  }

  private formatMobileLocation(workOrder: WorkOrder, project?: Project) {
    const assignmentParts = [
      workOrder.assignmentAddress,
      workOrder.assignmentCity,
      workOrder.assignmentState,
    ]
      .map((item) => (item || '').trim())
      .filter(Boolean);
    if (assignmentParts.length > 0) return assignmentParts.join(', ');

    const projectParts = [project?.location, project?.city, project?.state]
      .map((item) => (item || '').trim())
      .filter(Boolean);
    return projectParts.join(', ');
  }

  private assertWorkOrderDelegationChangesAllowed(
    actor: UserAccessContext | undefined,
    previousShifts: Record<string, unknown>[],
    nextShifts: Record<string, unknown>[],
  ) {
    if (!actor || actor.role === 'admin' || actor.roles.includes('admin')) {
      return;
    }

    const normalizedIds = (shift: Record<string, unknown> | undefined) =>
      Array.isArray(shift?.workOrderAuthorizedWorkerIds)
        ? [
            ...new Set(
              shift.workOrderAuthorizedWorkerIds
                .filter((value): value is string => typeof value === 'string')
                .map((value) => value.trim())
                .filter(Boolean),
            ),
          ].sort()
        : [];
    const previousById = new Map(
      previousShifts.map((shift) => [
        String(shift.id || ''),
        normalizedIds(shift),
      ]),
    );

    const changed = nextShifts.some((shift) => {
      const shiftId = String(shift.id || '');
      const previous = previousById.get(shiftId) ?? [];
      const next = normalizedIds(shift);
      return (
        previous.length !== next.length ||
        previous.some((workerId, index) => workerId !== next[index])
      );
    });

    if (changed) {
      throw new ForbiddenException(
        'Only an admin can grant or revoke shift-specific Work Order Form access.',
      );
    }
  }

  private shiftMutationFingerprint(
    value: unknown,
    includeWorkerConfirmations = false,
  ): string {
    const normalize = (entry: unknown, key = ''): unknown => {
      if (
        [
          'effectiveStatus',
          'completed',
          'completedAt',
          'createdAt',
          'updatedAt',
          ...(!includeWorkerConfirmations ? ['workerConfirmations'] : []),
        ].includes(key)
      ) {
        return undefined;
      }
      if (Array.isArray(entry)) {
        return entry.map((item) => normalize(item));
      }
      if (entry && typeof entry === 'object') {
        return Object.fromEntries(
          Object.entries(entry as Record<string, unknown>)
            .sort(([left], [right]) => left.localeCompare(right))
            .map(([childKey, childValue]) => [
              childKey,
              normalize(childValue, childKey),
            ])
            .filter(([, childValue]) => childValue !== undefined),
        );
      }
      return entry;
    };
    return JSON.stringify(normalize(value));
  }

  private assertCompletedShiftsUnchanged(
    workOrderId: string,
    completedShiftKeys: Set<string>,
    previousShifts: Record<string, unknown>[],
    nextShifts: Record<string, unknown>[],
    mutableCompletedShiftId?: string,
  ) {
    const nextById = new Map(
      nextShifts.map((shift) => [String(shift.id || ''), shift]),
    );
    for (const previousShift of previousShifts) {
      const shiftId = String(previousShift.id || '');
      if (
        !shiftId ||
        shiftId === mutableCompletedShiftId ||
        !completedShiftKeys.has(`${workOrderId}:${shiftId}`)
      ) {
        continue;
      }
      const nextShift = nextById.get(shiftId);
      if (
        !nextShift ||
        this.shiftMutationFingerprint(previousShift) !==
          this.shiftMutationFingerprint(nextShift)
      ) {
        throw new ForbiddenException(
          `Completed shift ${shiftId} cannot be modified or deleted.`,
        );
      }
    }
  }

  private preserveUnchangedLockedShifts(
    previousShifts: Record<string, unknown>[],
    nextShifts: Record<string, unknown>[],
    changedShiftIds: string[] | undefined,
    workOrderId: string,
    completedShiftKeys: Set<string>,
  ): Record<string, unknown>[] {
    if (!changedShiftIds) return nextShifts;
    const changed = new Set(changedShiftIds);
    const lockedById = new Map(
      previousShifts
        .filter(
          (shift) =>
            shift.pmApprovedAt ||
            completedShiftKeys.has(`${workOrderId}:${shift.id}`),
        )
        .map((shift) => [String(shift.id), shift]),
    );
    // Preserve locked siblings from the server; missing shifts still hit the deletion guard.
    return nextShifts.map((shift) => {
      const id = String(shift.id);
      return !changed.has(id) && lockedById.has(id)
        ? lockedById.get(id)!
        : shift;
    });
  }

  private assertPmApprovedShiftsUnchanged(
    previousShifts: Record<string, unknown>[],
    nextShifts: Record<string, unknown>[],
  ) {
    const nextById = new Map(
      nextShifts.map((shift) => [String(shift.id || ''), shift]),
    );
    for (const previousShift of previousShifts) {
      if (!previousShift.pmApprovedAt) continue;
      const shiftId = String(previousShift.id || '');
      const nextShift = nextById.get(shiftId);
      if (
        !nextShift ||
        this.shiftMutationFingerprint(previousShift, true) !==
          this.shiftMutationFingerprint(nextShift, true)
      ) {
        throw new ForbiddenException(
          `PM Approved shift ${shiftId} is locked. Reopen it before making changes.`,
        );
      }
    }
  }

  private inheritRequester(
    shifts: Record<string, unknown>[],
    assignment: Pick<CreateWorkOrderDto, 'requesterName' | 'contactPhoneNumber' | 'contactEmail'>,
    previous: Record<string, unknown>[] = [],
  ) {
    const existing = new Set(previous.map((shift) => shift.id));
    for (const shift of shifts) {
      if (existing.has(shift.id)) continue;
      if (assignment.requesterName) shift.requesterName ??= assignment.requesterName;
      if (assignment.contactPhoneNumber) shift.requesterPhone ??= assignment.contactPhoneNumber;
      if (assignment.contactEmail) shift.requesterEmail ??= assignment.contactEmail;
    }
  }

  async create(dto: CreateWorkOrderDto, actor?: UserAccessContext) {
    await this.applyProjectAssignmentDateBounds(
      dto.projectId,
      dto.startDate,
      dto.endDate,
    );

    const shifts = normalizeWorkOrderShifts(dto.shifts);
    this.inheritRequester(shifts, dto);
    prepareShiftPoints(shifts);
    if (dto.navigationPoint) dto.navigationPoint = confirmedPoint(dto);
    this.assertWorkOrderDelegationChangesAllowed(actor, [], shifts);
    assertShiftsWithinAssignmentDateRange(dto.startDate, dto.endDate, shifts);
    await this.assertAssignedWorkersMeetRoleCertifications(shifts);
    const orderNumber =
      dto.orderNumber?.trim() || (await this.numbering.nextWorkOrderNumber());
    const entity = this.workOrdersRepo.create({
      ...dto,
      orderNumber,

      status: '',
      shifts,
      dispatchNote: dto.dispatchNote?.trim() || '',
      fileUploads: this.normalizeTextArray(dto.fileUploads),
    });
    // Relational shifts are not mapped columns, so Repository.create omits them.
    entity.shifts = shifts;
    if (dto.assignmentAddress !== undefined) {
      entity.assignmentAddress = (dto.assignmentAddress ?? '').trim();
    }
    if (dto.assignmentCity !== undefined) {
      entity.assignmentCity = (dto.assignmentCity ?? '').trim();
    }
    if (dto.assignmentState !== undefined) {
      entity.assignmentState = (dto.assignmentState ?? '').trim();
    }
    if (dto.assignmentZipCode !== undefined) {
      entity.assignmentZipCode = (dto.assignmentZipCode ?? '').trim();
    }
    if (dto.assignmentCountry !== undefined) {
      entity.assignmentCountry = (dto.assignmentCountry ?? '').trim() || 'USA';
    }

    return this.workOrdersRepo.save(entity).then(async (saved) => {
      this.realtime.emitTableUpdated('work_orders');
      await this.shiftsWrite.replaceShiftsForWorkOrder(
        saved.id,
        WorkOrderShiftsWriteService.fromJson(saved.id, saved.shifts),
      );
      await this.refreshShifts(saved);
      return saved;
    });
  }

  async update(
    id: string,
    dto: UpdateWorkOrderDto,
    actor?: UserAccessContext,
    options?: { mutableCompletedShiftId?: string },
  ) {
    const workOrder = await this.findOne(id);
    const completedShiftKeys =
      dto.shifts !== undefined
        ? (await this.resolveMobileShiftCompletion([workOrder]))
            .completedShiftKeys
        : new Set<string>();

    const previousShiftsSnapshot: Record<string, unknown>[] =
      dto.shifts !== undefined
        ? (JSON.parse(JSON.stringify(workOrder.shifts ?? [])) as Record<
            string,
            unknown
          >[])
        : [];

    if (dto.shifts !== undefined) {
      dto.shifts = this.preserveUnchangedLockedShifts(
        previousShiftsSnapshot,
        dto.shifts,
        dto.changedShiftIds,
        id,
        completedShiftKeys,
      );
      this.inheritRequester(dto.shifts, { ...workOrder, ...dto }, previousShiftsSnapshot);
      prepareShiftPoints(dto.shifts, previousShiftsSnapshot);
      this.assertPmApprovedShiftsUnchanged(previousShiftsSnapshot, dto.shifts);
      this.assertCompletedShiftsUnchanged(
        id,
        completedShiftKeys,
        previousShiftsSnapshot,
        dto.shifts,
        options?.mutableCompletedShiftId,
      );
    }

    const { changedShiftIds: _changedShiftIds, ...updates } = dto;
    Object.assign(workOrder, updates);
    if (workOrder.navigationPoint) workOrder.navigationPoint = confirmedPoint(workOrder);
    if (dto.shifts !== undefined) {
      workOrder.shifts = invalidateConfirmationsForChangedShiftDates(
        dto.shifts,
        previousShiftsSnapshot,
      );
      workOrder.shifts = placeNewShiftsFirstWithinDates(
        workOrder.shifts,
        previousShiftsSnapshot,
      );
      this.assertWorkOrderDelegationChangesAllowed(
        actor,
        previousShiftsSnapshot,
        workOrder.shifts,
      );
    }
    const removalNotifications =
      dto.shifts !== undefined
        ? shiftWorkerRemovalChanges(
            id,
            previousShiftsSnapshot,
            workOrder.shifts,
          )
        : [];
    const accessNotificationChanges =
      dto.shifts !== undefined
        ? workOrderAccessNotificationChanges(
            previousShiftsSnapshot,
            workOrder.shifts,
          )
        : [];
    assertShiftsWithinAssignmentDateRange(
      workOrder.startDate,
      workOrder.endDate,
      workOrder.shifts as Record<string, unknown>[],
    );

    await this.assertAssignedWorkersMeetRoleCertifications(
      workOrder.shifts as Record<string, unknown>[],
    );

    await this.applyProjectAssignmentDateBounds(
      workOrder.projectId,
      workOrder.startDate,
      workOrder.endDate,
    );

    if (dto.dispatchNote !== undefined) {
      workOrder.dispatchNote = dto.dispatchNote.trim();
    }
    if (dto.fileUploads !== undefined) {
      workOrder.fileUploads = this.normalizeTextArray(dto.fileUploads);
    }
    if (dto.assignmentAddress !== undefined) {
      workOrder.assignmentAddress = (dto.assignmentAddress ?? '').trim();
    }
    if (dto.assignmentCity !== undefined) {
      workOrder.assignmentCity = (dto.assignmentCity ?? '').trim();
    }
    if (dto.assignmentState !== undefined) {
      workOrder.assignmentState = (dto.assignmentState ?? '').trim();
    }
    if (dto.assignmentZipCode !== undefined) {
      workOrder.assignmentZipCode = (dto.assignmentZipCode ?? '').trim();
    }
    if (dto.assignmentCountry !== undefined) {
      workOrder.assignmentCountry =
        (dto.assignmentCountry ?? '').trim() || 'USA';
    }

    const saved = await this.workOrdersRepo.save(workOrder);
    this.realtime.emitTableUpdated('work_orders');
    if (dto.shifts !== undefined) {
      await this.shiftsWrite.replaceShiftsForWorkOrder(
        saved.id,
        WorkOrderShiftsWriteService.fromJson(saved.id, saved.shifts),
        changedPdfShiftIds(previousShiftsSnapshot, saved.shifts ?? []),
      );
    }
    await this.refreshShifts(saved);
    if (removalNotifications.length > 0) {
      const project = saved.projectId
        ? await this.projectsRepo
            .findOne({ where: { id: saved.projectId } })
            .catch(() => null)
        : null;
      const results = await Promise.allSettled(
        removalNotifications.map((change) =>
          this.integrations.notifyShiftWorkerRemoval({
            ...change,
            workOrderName:
              project?.name ||
              saved.title ||
              saved.orderNumber ||
              'your assignment',
          }),
        ),
      );
      results.forEach((result, index) => {
        if (result.status === 'rejected')
          this.logger.warn(
            `Failed to notify worker ${removalNotifications[index].workerId} about removal from shift ${removalNotifications[index].shiftId}: ${String(result.reason)}`,
          );
      });
    }
    if (accessNotificationChanges.length > 0) {
      const notificationResults = await Promise.allSettled(
        accessNotificationChanges.map((change) =>
          this.integrations.notifyWorkOrderAccessChange({
            ...change,
            workOrderId: saved.id,
            workOrderName:
              saved.title || saved.orderNumber || 'your assignment',
          }),
        ),
      );
      notificationResults.forEach((result, index) => {
        if (result.status === 'rejected') {
          const change = accessNotificationChanges[index];
          this.logger.warn(
            `Failed to notify worker ${change.workerId} about Work Order access change for shift ${change.shiftId}: ${String(result.reason)}`,
          );
        }
      });
    }
    return saved;
  }

  async updateShiftFromDetail(
    workOrderId: string,
    shiftId: string,
    shift: Record<string, unknown>,
    actor?: UserAccessContext,
  ) {
    const workOrder = await this.findOne(workOrderId);
    const shifts = workOrder.shifts ?? [];
    const shiftIndex = shifts.findIndex(
      (item) => typeof item.id === 'string' && item.id === shiftId,
    );
    if (shiftIndex < 0) {
      throw new NotFoundException(`Shift ${shiftId} not found`);
    }

    const nextShifts = shifts.map((item, index) =>
      index === shiftIndex ? { ...shift, id: shiftId } : item,
    );
    return this.update(
      workOrderId,
      { shifts: nextShifts } as UpdateWorkOrderDto,
      actor,
      { mutableCompletedShiftId: shiftId },
    );
  }

  async bulkCreateShifts(
    workOrderId: string,
    payload: BulkCreateShiftsDto,
    actor?: UserAccessContext,
  ) {
    const workOrder = await this.findOne(workOrderId);
    this.assertWorkOrderDelegationChangesAllowed(
      actor,
      [],
      [
        {
          id: '__bulk_shift__',
          workOrderAuthorizedWorkerIds:
            payload.workOrderAuthorizedWorkerIds ?? [],
        },
      ],
    );

    if (!Array.isArray(payload.dates) || payload.dates.length === 0) {
      throw new BadRequestException('At least one date is required.');
    }
    if (!Array.isArray(payload.roles) || payload.roles.length === 0) {
      throw new BadRequestException('At least one role is required.');
    }
    const seen = new Set<string>();
    const uniqueDates = payload.dates.filter((d) => {
      if (typeof d !== 'string' || !d.trim()) return false;
      if (seen.has(d)) return false;
      seen.add(d);
      return true;
    });
    if (uniqueDates.length === 0) {
      throw new BadRequestException('No valid dates provided.');
    }

    assertShiftsWithinAssignmentDateRange(
      workOrder.startDate,
      workOrder.endDate,
      uniqueDates.map((date) => ({ date })),
    );

    if (payload.navigationPoint) prepareShiftPoints([{ ...payload }]);
    const existingShifts = Array.isArray(workOrder.shifts)
      ? workOrder.shifts
      : [];

    const created: Record<string, unknown>[] = [];
    const skipped: string[] = [];
    const nowId = Date.now();

    for (const date of uniqueDates) {
      created.push({
        id: `s_bulk_${nowId}_${date.replace(/-/g, '')}`,
        workOrderId,
        shiftName: payload.shiftName?.trim() ?? '',
        shiftTemplateId: payload.shiftTemplateId || undefined,
        defaultRoleStartTime: payload.defaultRoleStartTime || payload.startTime,
        plannedEquipment: payload.plannedEquipment ?? [],
        plannedMaterials: payload.plannedMaterials ?? [],
        workOrderTypes: payload.workOrderTypes ?? [],
        workOrderAuthorizedWorkerIds:
          payload.workOrderAuthorizedWorkerIds ?? [],
        date,
        startTime: payload.startTime,
        endTime: payload.endTime,
        status: payload.status,
        createdByUserId: payload.createdByUserId,
        requesterUserId: payload.requesterUserId,
        address: payload.address,
        crossStreetLocationDetail: payload.crossStreetLocationDetail,
        navigationPoint: payload.navigationPoint,
        addressLatitude: payload.addressLatitude,
        addressLongitude: payload.addressLongitude,
        addressCity: payload.addressCity,
        addressState: payload.addressState,
        addressZipCode: payload.addressZipCode,
        addressCountry: payload.addressCountry,
        requesterName: payload.requesterName ?? workOrder.requesterName,
        requesterPhone: payload.requesterPhone ?? workOrder.contactPhoneNumber,
        requesterEmail: payload.requesterEmail ?? workOrder.contactEmail,
        visibleDocumentTypes: payload.visibleDocumentTypes || [],
        formTemplateIds: this.normalizeTextArray(payload.formTemplateIds),
        notes: payload.notes,
        roles: payload.roles.map((role, roleIdx) => ({
          id: `sr_bulk_${nowId}_${date.replace(/-/g, '')}_${roleIdx}`,
          roleName: role.roleName,
          requiredCount: role.requiredCount,
          startTime: role.startTime || payload.startTime,
          requiredCertificationIds: role.requiredCertificationIds || [],
          requiredSkillIds: role.requiredSkillIds || [],
          assignedWorkers: role.assignedWorkers || [],
        })),
      });
    }

    if (created.length === 0) {
      return { workOrder, created: [], skipped };
    }

    workOrder.shifts = [...existingShifts, ...created];
    const saved = await this.workOrdersRepo.save(workOrder);
    this.realtime.emitTableUpdated('work_orders');
    if (created.length > 0) {
      const existingRelational =
        (await this.shiftsQuery.loadShiftsForWorkOrder(saved.id)) ?? [];
      const existingWriteInputs = WorkOrderShiftsWriteService.fromJson(
        saved.id,
        existingRelational,
      );
      const newWriteInputs = WorkOrderShiftsWriteService.fromJson(
        saved.id,
        created,
      );
      await this.shiftsWrite.replaceShiftsForWorkOrder(saved.id, [
        ...newWriteInputs,
        ...existingWriteInputs,
      ]);
    }
    await this.refreshShifts(saved);
    return { workOrder: saved, created, skipped };
  }

  async remove(id: string) {
    const workOrder = await this.findOne(id);
    const completedShiftKeys = (
      await this.resolveMobileShiftCompletion([workOrder])
    ).completedShiftKeys;
    if ([...completedShiftKeys].some((key) => key.startsWith(`${id}:`))) {
      throw new ForbiddenException(
        'Assignments containing completed shifts cannot be deleted.',
      );
    }
    await this.workOrdersRepo.softRemove(workOrder);
    this.realtime.emitTableUpdated('work_orders');
    return { success: true, trashed: true };
  }

  findTrash() {
    return this.workOrdersRepo.find({
      withDeleted: true,
      where: { deletedAt: Not(IsNull()) },
      order: { deletedAt: 'DESC' },
    });
  }

  async restore(id: string) {
    const workOrder = await this.workOrdersRepo.findOne({
      withDeleted: true,
      where: { id },
    });
    if (!workOrder || !workOrder.deletedAt) {
      throw new NotFoundException(`Deleted assignment ${id} not found`);
    }
    await this.workOrdersRepo.restore(id);
    const restored = await this.findOne(id);
    this.realtime.emitTableUpdated('work_orders');
    return restored;
  }

  private async assertAssignedWorkersMeetRoleCertifications(
    shifts: Record<string, unknown>[],
  ): Promise<void> {
    const workerIds = new Set<string>();
    for (const shift of shifts) {
      const roles = Array.isArray(shift.roles) ? shift.roles : [];
      for (const raw of roles) {
        const role = raw as Record<string, unknown>;
        const assigned = Array.isArray(role.assignedWorkers)
          ? role.assignedWorkers.filter(
              (id): id is string => typeof id === 'string' && id.trim() !== '',
            )
          : [];
        assigned.forEach((id) => workerIds.add(id.trim()));
      }
    }
    if (workerIds.size === 0) return;

    const ids = [...workerIds];
    const workers = await this.workerRepo.find({
      where: { id: In(ids) },
      relations: {
        workerCertifications: { certification: true },
        workerRoles: true,
      },
    });
    if (workers.length !== ids.length) {
      throw new BadRequestException(
        'One or more assigned workers do not exist or could not be loaded.',
      );
    }
    const byId = new Map(workers.map((w) => [w.id, w]));

    const activeCertificationIdSetForWorker = (w: Worker): Set<string> =>
      new Set(
        (w.workerCertifications ?? [])
          .filter((wc) => {
            const st = String(wc.certification?.status ?? '').toLowerCase();
            return st !== 'inactive';
          })
          .map((wc) => wc.certificationId),
      );
    const workerHasRequiredRole = (w: Worker, roleName: string): boolean => {
      const target = roleName.trim().toLowerCase();
      if (!target) return true;
      return (w.workerRoles ?? []).some((role) => {
        const status = String(role.status ?? '').toLowerCase();
        return (
          status !== 'inactive' && role.name.trim().toLowerCase() === target
        );
      });
    };

    for (const shift of shifts) {
      const roles = Array.isArray(shift.roles) ? shift.roles : [];
      for (const raw of roles) {
        const role = raw as Record<string, unknown>;
        const roleName =
          typeof role.roleName === 'string' && role.roleName.trim()
            ? role.roleName.trim()
            : 'Role';

        const rawRequired = Array.isArray(role.requiredCertificationIds)
          ? role.requiredCertificationIds
          : Array.isArray(role.requiredSkillIds)
            ? role.requiredSkillIds
            : [];
        const required = rawRequired
          .filter(
            (id): id is string => typeof id === 'string' && id.trim() !== '',
          )
          .map((id) => id.trim());
        if (required.length === 0) continue;

        const requiredSet = new Set(required);

        const assigned = Array.isArray(role.assignedWorkers)
          ? role.assignedWorkers
              .filter(
                (id): id is string =>
                  typeof id === 'string' && id.trim() !== '',
              )
              .map((id) => id.trim())
          : [];

        for (const workerId of assigned) {
          const w = byId.get(workerId);
          if (!w) {
            throw new BadRequestException(
              `Assigned worker "${workerId}" was not found.`,
            );
          }
          if (!workerHasRequiredRole(w, roleName)) {
            throw new BadRequestException(
              `Worker "${w.firstName} ${w.lastName}" cannot be assigned to "${roleName}": missing required worker role.`,
            );
          }
          const have = activeCertificationIdSetForWorker(w);
          const missing = [...requiredSet].filter((sid) => !have.has(sid));
          if (missing.length > 0) {
            throw new BadRequestException(
              `Worker "${w.firstName} ${w.lastName}" cannot be assigned to "${roleName}": missing one or more required certifications.`,
            );
          }
        }
      }
    }
  }

  private async applyProjectAssignmentDateBounds(
    projectId: string | undefined,
    woStart: unknown,
    woEnd: unknown,
  ): Promise<void> {
    const pid = typeof projectId === 'string' ? projectId.trim() : '';
    if (!pid) return;

    const project = await this.projectsRepo.findOne({ where: { id: pid } });
    if (!project) throw new NotFoundException(`Project ${pid} not found`);

    assertAssignmentWithinProjectDates(
      project.startDate,
      project.endDate,
      woStart,
      woEnd,
    );
  }

  private async mergeShiftsWithRelational<T extends WorkOrder>(
    rows: T[],
  ): Promise<T[]> {
    if (rows.length === 0) return rows;
    try {
      const ids = rows.map((r) => r.id);
      const shiftsByWorkOrder =
        await this.shiftsQuery.loadShiftsForWorkOrders(ids);
      for (const row of rows) {
        const relational = shiftsByWorkOrder.get(row.id);
        (row as unknown as { shifts: unknown }).shifts = relational ?? [];
      }
    } catch (err) {
      if (process.env.NODE_ENV !== 'test') {
        this.logger.warn(
          `[shifts-merge] failed to load relational shifts: ${(err as Error).message}`,
        );
      }
      for (const row of rows) {
        (row as unknown as { shifts: unknown }).shifts = [];
      }
    }
    return rows;
  }

  private async refreshShifts<T extends WorkOrder>(row: T): Promise<T> {
    const [refreshed] = await this.mergeShiftsWithRelational([row]);
    return refreshed;
  }

  private normalizeTextArray(value: string[] | undefined) {
    if (!Array.isArray(value)) return [];
    const seen = new Set<string>();
    return value
      .map((entry) => (typeof entry === 'string' ? entry.trim() : ''))
      .filter((entry) => {
        if (!entry || seen.has(entry)) return false;
        seen.add(entry);
        return true;
      });
  }
}
