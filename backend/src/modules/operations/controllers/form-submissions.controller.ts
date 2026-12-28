import {
  Body,
  ForbiddenException,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
  Query,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import type { Request } from 'express';
import type { Response } from 'express';
import type { UserAccessContext } from '../../access/ports/access.port';
import { ApiBody, ApiTags } from '@nestjs/swagger';
import { OperationsAuthGuard } from '../operations-auth.guard';
import { CreateFormSubmissionDto } from '../dto/create-form-submission.dto';
import { UpdateFormSubmissionDto } from '../dto/update-form-submission.dto';
import { FormSubmissionsService } from '../services/form-submissions.service';

type ReqWithOpsUser = Request & { user?: UserAccessContext };

@ApiTags('operations')
@Controller('form-submissions')
@UseGuards(OperationsAuthGuard)
export class FormSubmissionsController {
  constructor(private readonly service: FormSubmissionsService) {}

  @Post('pdf-builder/preview')
  async previewPdfBuilder(
    @Body() body: { config?: unknown },
    @Res() res: Response,
  ) {
    const pdf = await this.service.buildPdfBuilderPreview(body?.config);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader(
      'Content-Disposition',
      'inline; filename="work-order-pdf-builder-preview.pdf"',
    );
    return res.send(pdf);
  }

  @Patch(':id/worker-notes')
  saveWorkerNotes(
    @Param('id') id: string,
    @Body() body: { changes: { field: string; previous: string; value: string }[] },
    @Req() req: ReqWithOpsUser,
  ) {
    return this.service.saveWorkerNotes(id, body?.changes, req.user);
  }

  @Patch(':id/office-notes')
  saveOfficeNotes(
    @Param('id') id: string,
    @Body() body: { notes: string; previousNotes: string },
    @Req() req: ReqWithOpsUser,
  ) {
    return this.service.saveOfficeNotes(id, body?.notes, body?.previousNotes, req.user);
  }

  @Post(':id/regenerate-pdf')
  regeneratePdf(@Param('id') id: string, @Req() req: ReqWithOpsUser,
    @Body() body?: { sendUpdatedCopyToCustomer?: boolean }) {
    return this.service.regeneratePdf(id, req.user, body?.sendUpdatedCopyToCustomer === true);
  }

  @Post(':id/reopen')
  reopenForEdit(@Param('id') id: string, @Req() req: ReqWithOpsUser) {
    return this.service.reopenForEdit(id, req.user);
  }

  @Get()
  findAll(
    @Query('projectId') projectId?: string,
    @Query('workOrderId') workOrderId?: string,
    @Query('templateId') templateId?: string,
    @Query('shiftId') shiftId?: string,
    @Query('timesheetScope') timesheetScope?: 'own' | 'all',
    @Req() req?: ReqWithOpsUser,
  ) {
    const normalizedTimesheetScope =
      timesheetScope === 'own' || timesheetScope === 'all'
        ? timesheetScope
        : undefined;
    if (projectId || workOrderId || templateId || shiftId) {
      return this.service.findAll(
        {
          projectId,
          workOrderId,
          templateId,
          shiftId,
          timesheetScope: normalizedTimesheetScope,
        },
        req?.user,
      );
    }
    return this.service.findAll(
      normalizedTimesheetScope
        ? { timesheetScope: normalizedTimesheetScope }
        : undefined,
      req?.user,
    );
  }

  private checkRead(actor?: UserAccessContext) {
    if (actor && !actor.permissions.includes('form-submissions.read'))
      throw new ForbiddenException(
        'Submitted form read permission is required',
      );
  }

  @Get('views/schedule-index')
  scheduleIndex(@Req() req: ReqWithOpsUser) {
    this.checkRead(req.user);
    return this.service.findScheduleReadMetadata(undefined, req.user);
  }

  @Get('views/assignment/:workOrderId')
  assignmentDocuments(
    @Param('workOrderId') workOrderId: string,
    @Req() req: ReqWithOpsUser,
  ) {
    this.checkRead(req.user);
    return this.service.findScheduleReadMetadata(workOrderId, req.user);
  }

  @Get('reports/count')
  async count(@Req() req: ReqWithOpsUser) {
    const result = await this.service.findPaged('1', '1', '', req.user);
    return { total: result.meta.totalItems };
  }

  @Get(':id')
  findOne(@Param('id') id: string, @Req() req: ReqWithOpsUser) {
    return this.service.findOneForActor(id, req.user);
  }

  @Post()
  @ApiBody({ type: CreateFormSubmissionDto })
  create(@Body() dto: CreateFormSubmissionDto, @Req() req: ReqWithOpsUser) {
    return this.service.create(dto, req.user);
  }

  @Patch(':id')
  @ApiBody({ type: UpdateFormSubmissionDto })
  update(
    @Param('id') id: string,
    @Body() dto: UpdateFormSubmissionDto,
    @Req() req: ReqWithOpsUser,
  ) {
    return this.service.update(id, dto, req.user);
  }

  @Delete(':id')
  remove(@Param('id') id: string) {
    return this.service.remove(id);
  }
}
