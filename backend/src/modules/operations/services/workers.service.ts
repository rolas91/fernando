import {
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Repository } from 'typeorm';
import { Certification } from '../../../entities/certification.entity';
import { Skill } from '../../../entities/skill.entity';
import { Worker } from '../../../entities/worker.entity';
import { WorkerCertification } from '../../../entities/worker-certification.entity';
import { WorkerRole } from '../../../entities/worker-role.entity';
import { User } from '../../../entities/user.entity';
import { AccessService } from '../../access/services/access.service';
import { PasswordHasherService } from '../../auth/services/password-hasher.service';
import { UsersService } from '../../users/services/users.service';
import { RealtimeGateway } from '../../realtime/realtime.gateway';
import {
  CreateWorkerDto,
  WorkerCertificationAssignmentDto,
} from '../dto/create-worker.dto';
import { UpdateWorkerDto } from '../dto/update-worker.dto';
import { SpacesStorageService } from './spaces-storage.service';
import type { UserAccessContext } from '../../access/ports/access.port';
import { findWorkerForActor } from '../utils/worker-actor-lookup.util';
import {
  readFcmTokenState,
  registerFcmToken,
  removeFcmDevice,
} from '../utils/fcm-token-registry.util';

type LinkedAppRole = 'admin' | 'manager' | 'scheduler' | 'viewer';

@Injectable()
export class WorkersService {
  constructor(
    @InjectRepository(Worker)
    private readonly workersRepo: Repository<Worker>,
    @InjectRepository(Certification)
    private readonly certificationsRepo: Repository<Certification>,
    @InjectRepository(Skill)
    private readonly skillsRepo: Repository<Skill>,
    @InjectRepository(WorkerRole)
    private readonly workerRolesRepo: Repository<WorkerRole>,
    @InjectRepository(WorkerCertification)
    private readonly workerCertificationsRepo: Repository<WorkerCertification>,
    private readonly realtime: RealtimeGateway,
    private readonly spacesStorage: SpacesStorageService,
    private readonly usersService: UsersService,
    private readonly accessService: AccessService,
    private readonly passwordHasher: PasswordHasherService,
  ) {}

  async findAll() {
    const workers = await this.workersRepo.find({
      relations: {
        workerCertifications: { certification: true },
        skills: true,
        workerRoles: true,
      },
      order: { firstName: 'ASC' },
    });
    return workers.map((worker) => this.serializeWorker(worker));
  }

  async findManyByIds(ids: string[]) {
    if (!ids.length) return [];
    const workers: Worker[] = [];
    for (let offset = 0; offset < ids.length; offset += 500) {
      workers.push(
        ...(await this.workersRepo.find({
          where: { id: In(ids.slice(offset, offset + 500)) },
          relations: {
            workerCertifications: { certification: true },
            skills: true,
            workerRoles: true,
          },
        })),
      );
    }
    const byId = new Map(
      workers.map((worker) => [worker.id, this.serializeWorker(worker)]),
    );
    return ids.flatMap((id) => (byId.has(id) ? [byId.get(id)!] : []));
  }

  async findOne(id: string) {
    const worker = await this.workersRepo.findOne({
      where: { id },
      relations: {
        workerCertifications: { certification: true },
        skills: true,
        workerRoles: true,
      },
    });
    if (!worker) throw new NotFoundException(`Worker ${id} not found`);
    return this.serializeWorker(worker);
  }

  async findMyProfile(actor: UserAccessContext | undefined) {
    const email = actor?.email?.trim().toLowerCase();
    if (!email) {
      throw new ForbiddenException('Authenticated user email is required.');
    }
    const worker = await findWorkerForActor(this.workersRepo, actor, {
      workerCertifications: { certification: true },
      skills: true,
      workerRoles: true,
    });
    if (!worker) {
      throw new NotFoundException(`Worker profile for ${email} was not found.`);
    }

    return {
      id: worker.id,
      firstName: worker.firstName,
      lastName: worker.lastName,
      email: worker.email,
      phone: worker.phone,
      type: worker.type,
      role: worker.role,
      status: worker.status,
      primaryAddress: worker.primaryAddress,
      city: worker.city,
      state: worker.state,
      zipCode: worker.zipCode,
      country: worker.country,
      workerRoles: (worker.workerRoles || []).map((role) => ({
        id: role.id,
        name: role.name,
        description: role.description,
      })),
      certifications: (worker.workerCertifications || []).map((assignment) => ({
        id: assignment.certificationId,
        name: assignment.certification?.name || assignment.certificationId,
        description: assignment.certification?.description || '',
        expirationDate: assignment.expirationDate || undefined,
      })),
      skills: (worker.skills || []).map((skill) => ({
        id: skill.id,
        name: skill.name,
        description: skill.description,
      })),
    };
  }

  private serializeWorker(worker: Worker) {
    const { workerCertifications, ...rest } = worker as Worker & {
      workerCertifications?: WorkerCertification[];
    };
    const assignments = (workerCertifications || []).map(
      (workerCertification) => ({
        certificationId: workerCertification.certificationId,
        expirationDate: workerCertification.expirationDate || undefined,
      }),
    );

    return {
      ...rest,
      certifications: (workerCertifications || []).map(
        (workerCertification) => ({
          ...workerCertification.certification,
          expirationDate: workerCertification.expirationDate || undefined,
        }),
      ),
      certificationAssignments: assignments,
      skillIds: (worker.skills || []).map((skill) => skill.id),
      workerRoleIds: (worker.workerRoles || []).map((role) => role.id),
    };
  }

  private finalizeWorkerPostalFields(worker: Worker) {
    worker.country = (worker.country ?? '').trim() || 'USA';
  }

  syncLegacyTypeField(worker: Worker, workerRoles: WorkerRole[]) {
    applyLegacyTypeField(worker, workerRoles);
  }

  private normalizeCertificationAssignments(
    dto: Pick<CreateWorkerDto, 'certificationIds' | 'certificationAssignments'>,
  ) {
    if (dto.certificationAssignments !== undefined) {
      return dto.certificationAssignments
        .filter((assignment) => assignment?.certificationId)
        .reduce<WorkerCertificationAssignmentDto[]>((acc, assignment) => {
          if (
            acc.some(
              (item) => item.certificationId === assignment.certificationId,
            )
          ) {
            return acc;
          }
          acc.push({
            certificationId: assignment.certificationId,
            expirationDate: assignment.expirationDate || undefined,
          });
          return acc;
        }, []);
    }

    if (dto.certificationIds !== undefined) {
      return dto.certificationIds.reduce<WorkerCertificationAssignmentDto[]>(
        (acc, certificationId) => {
          if (
            !certificationId ||
            acc.some((item) => item.certificationId === certificationId)
          ) {
            return acc;
          }
          acc.push({ certificationId });
          return acc;
        },
        [],
      );
    }

    return undefined;
  }

  private normalizeSkillIds(dto: Pick<CreateWorkerDto, 'skillIds' | 'skills'>) {
    const rawIds = dto.skillIds || dto.skills;
    if (rawIds === undefined) return undefined;
    return rawIds.reduce<string[]>((acc, skillId) => {
      if (!skillId || acc.includes(skillId)) return acc;
      acc.push(skillId);
      return acc;
    }, []);
  }

  private normalizeWorkerRoleIds(
    dto: Pick<CreateWorkerDto, 'workerRoleIds' | 'workerRoles'>,
  ) {
    const rawIds = dto.workerRoleIds || dto.workerRoles;
    if (rawIds === undefined) return undefined;
    return rawIds.reduce<string[]>((acc, roleId) => {
      if (!roleId || acc.includes(roleId)) return acc;
      acc.push(roleId);
      return acc;
    }, []);
  }

  private async resolveSkills(skillIds: string[]) {
    if (skillIds.length === 0) return [];
    return this.skillsRepo.findBy(skillIds.map((id) => ({ id })));
  }

  private async resolveWorkerRoles(workerRoleIds: string[]) {
    if (workerRoleIds.length === 0) return [];
    return this.workerRolesRepo.findBy(workerRoleIds.map((id) => ({ id })));
  }

  private ensureUsersWrite(actor: UserAccessContext | undefined) {
    if (actor?.permissions.includes('users.write')) return;
    throw new ForbiddenException(
      'Only administrators can link workers to platform users (requires users.write).',
    );
  }

  private async provisionLinkedAppUser(payload: {
    email: string;
    firstName: string;
    lastName: string;
    phone: string;
    password: string;
    role: LinkedAppRole;
  }): Promise<User> {
    const passwordHash = await this.passwordHasher.hash(payload.password);
    const user = await this.usersService.create({
      email: payload.email.trim().toLowerCase(),
      passwordHash,
      firstName: payload.firstName.trim(),
      lastName: payload.lastName.trim(),
      phone: (payload.phone || '').trim(),
      status: 'active',
      lastLogin: null,
    });
    try {
      await this.accessService.replaceAppRoleForUser(user.id, payload.role);
    } catch (roleErr) {
      await this.usersService.delete(user.id);
      throw roleErr;
    }
    return user;
  }

  private async linkMatchingExistingAppUser(worker: Worker) {
    if (worker.userId || !worker.email?.trim()) return;
    const user = await this.usersService.findByEmail(worker.email);
    if (!user) return;
    const alreadyLinked = await this.workersRepo.findOne({
      where: { userId: user.id },
    });
    if (alreadyLinked && alreadyLinked.id !== worker.id) return;
    worker.userId = user.id;
    await this.workersRepo.save(worker);
  }

  private async replaceWorkerCertifications(
    workerId: string,
    assignments: WorkerCertificationAssignmentDto[],
  ) {
    await this.workerCertificationsRepo.delete({ workerId });

    if (assignments.length === 0) return;

    const certifications = await this.certificationsRepo.findBy(
      assignments.map((assignment) => ({ id: assignment.certificationId })),
    );
    const knownCertificationIds = new Set(
      certifications.map((certification) => certification.id),
    );

    const records = assignments
      .filter((assignment) =>
        knownCertificationIds.has(assignment.certificationId),
      )
      .map((assignment) =>
        this.workerCertificationsRepo.create({
          workerId,
          certificationId: assignment.certificationId,
          expirationDate: assignment.expirationDate || null,
        }),
      );

    if (records.length > 0) {
      await this.workerCertificationsRepo.save(records);
    }
  }

  async create(dto: CreateWorkerDto, actor: UserAccessContext | undefined) {
    if (dto.createAppUser === true) {
      this.ensureUsersWrite(actor);
    }

    const certificationAssignments =
      this.normalizeCertificationAssignments(dto);
    const skillIds = this.normalizeSkillIds(dto);
    const workerRoleIds = this.normalizeWorkerRoleIds(dto);
    const {
      certificationIds: _certificationIds,
      certificationAssignments: _certificationAssignments,
      skillIds: _skillIds,
      skills: _skills,
      workerRoleIds: _workerRoleIds,
      workerRoles: _workerRoles,
      createAppUser,
      appUserPassword,
      appUserRole,
      hourlyRate,
      ...rest
    } = dto;
    const skills =
      skillIds !== undefined ? await this.resolveSkills(skillIds) : [];
    const workerRoles =
      workerRoleIds !== undefined
        ? await this.resolveWorkerRoles(workerRoleIds)
        : [];
    const entity = this.workersRepo.create({
      ...rest,
      email: dto.email.trim().toLowerCase(),
      skills,
      workerRoles,
      hourlyRate: hourlyRate !== undefined ? String(hourlyRate) : undefined,
    });
    this.finalizeWorkerPostalFields(entity);
    this.syncLegacyTypeField(entity, workerRoles);
    const saved = await this.workersRepo.save(entity);
    if (createAppUser !== true) {
      await this.linkMatchingExistingAppUser(saved);
    }
    if (certificationAssignments !== undefined) {
      await this.replaceWorkerCertifications(
        saved.id,
        certificationAssignments,
      );
    }

    if (createAppUser === true && appUserPassword && appUserRole) {
      let linkedUser: User | null = null;
      try {
        linkedUser = await this.provisionLinkedAppUser({
          email: dto.email,
          firstName: dto.firstName,
          lastName: dto.lastName,
          phone: dto.phone,
          password: appUserPassword,
          role: appUserRole,
        });
        saved.userId = linkedUser.id;
        await this.workersRepo.save(saved);
      } catch (err) {
        if (linkedUser) {
          await this.usersService.delete(linkedUser.id);
        }
        await this.workersRepo.delete(saved.id);
        throw err;
      }
    }

    this.realtime.emitTableUpdated('workers');
    return this.findOne(saved.id);
  }

  async update(
    id: string,
    dto: UpdateWorkerDto,
    actor: UserAccessContext | undefined,
  ) {
    const worker = await this.workersRepo.findOne({
      where: { id },
      relations: { skills: true, workerRoles: true },
    });
    if (!worker) throw new NotFoundException(`Worker ${id} not found`);

    if (dto.createAppUser === true) {
      this.ensureUsersWrite(actor);
    }

    const certificationAssignments =
      this.normalizeCertificationAssignments(dto);
    const skillIds = this.normalizeSkillIds(dto);
    const workerRoleIds = this.normalizeWorkerRoleIds(dto);
    const {
      certificationIds: _certificationIds,
      certificationAssignments: _certificationAssignments,
      skillIds: _skillIds,
      skills: _skills,
      workerRoleIds: _workerRoleIds,
      workerRoles: _workerRoles,
      createAppUser,
      appUserPassword,
      appUserRole,
      hourlyRate,
      ...rest
    } = dto;
    const skills =
      skillIds !== undefined
        ? await this.resolveSkills(skillIds)
        : worker.skills || [];
    const workerRoles =
      workerRoleIds !== undefined
        ? await this.resolveWorkerRoles(workerRoleIds)
        : worker.workerRoles || [];
    Object.assign(worker, {
      ...rest,
      ...(dto.email !== undefined
        ? { email: dto.email.trim().toLowerCase() }
        : {}),
      skills,
      workerRoles,
      hourlyRate:
        hourlyRate !== undefined ? String(hourlyRate) : worker.hourlyRate,
    });
    this.finalizeWorkerPostalFields(worker);
    this.syncLegacyTypeField(worker, workerRoles);
    const saved = await this.workersRepo.save(worker);
    if (createAppUser !== true) {
      await this.linkMatchingExistingAppUser(saved);
    }
    if (certificationAssignments !== undefined) {
      await this.replaceWorkerCertifications(
        saved.id,
        certificationAssignments,
      );
    }

    if (createAppUser === true && appUserPassword && appUserRole) {
      const linkedUser = await this.provisionLinkedAppUser({
        email: saved.email || '',
        firstName: saved.firstName || '',
        lastName: saved.lastName || '',
        phone: saved.phone || '',
        password: appUserPassword,
        role: appUserRole,
      });
      saved.userId = linkedUser.id;
      try {
        await this.workersRepo.save(saved);
      } catch (error) {
        await this.usersService.delete(linkedUser.id);
        throw error;
      }
    }

    this.realtime.emitTableUpdated('workers');
    return this.findOne(saved.id);
  }

  async remove(id: string) {
    const worker = await this.workersRepo.findOne({ where: { id } });
    if (!worker) throw new NotFoundException(`Worker ${id} not found`);
    await this.spacesStorage.deleteManyPublicFiles(worker.fileUploads || []);
    await this.workersRepo.remove(worker);
    this.realtime.emitTableUpdated('workers');
    return { success: true };
  }

  async registerFcmTokenForActor(
    rawToken: string,
    actor: UserAccessContext | undefined,
    deviceId?: string,
  ) {
    const token = rawToken.trim();
    if (!token) throw new ForbiddenException('FCM token is required.');
    if (!actor?.email) {
      throw new ForbiddenException('Authenticated user email is required.');
    }

    const worker = await findWorkerForActor(this.workersRepo, actor);
    if (!worker) {
      throw new NotFoundException(
        `Worker profile for ${actor.email} was not found.`,
      );
    }

    const state = registerFcmToken(readFcmTokenState(worker), token, deviceId);
    worker.fcmTokens = state.tokens;
    worker.fcmDevices = state.devices;
    await this.workersRepo.save(worker);
    this.realtime.emitTableUpdated('workers');
    return {
      success: true,
      workerId: worker.id,
      tokenCount: worker.fcmTokens.length,
    };
  }

  async unregisterFcmTokenForActor(
    rawToken: string,
    actor?: UserAccessContext,
    deviceId?: string,
  ) {
    const token = rawToken.trim();
    if (!token) throw new ForbiddenException('FCM token is required.');
    if (!actor?.email) {
      throw new ForbiddenException('Authenticated user email is required.');
    }

    const worker = await findWorkerForActor(this.workersRepo, actor);
    if (!worker) {
      throw new NotFoundException(
        `Worker profile for ${actor.email} was not found.`,
      );
    }

    const previous = worker.fcmTokens || [];
    const state = removeFcmDevice(readFcmTokenState(worker), deviceId, token);
    worker.fcmTokens = state.tokens;
    worker.fcmDevices = state.devices;
    await this.workersRepo.save(worker);
    this.realtime.emitTableUpdated('workers');
    return {
      success: true,
      workerId: worker.id,
      removed: previous.length > worker.fcmTokens.length,
      tokenCount: worker.fcmTokens.length,
    };
  }
}

export function applyLegacyTypeField(
  worker: Worker,
  workerRoles: WorkerRole[],
): void {
  void workerRoles;
  worker.type = (worker.type || '').trim();
}
