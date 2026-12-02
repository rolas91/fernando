import { applyLegacyTypeField, WorkersService } from './workers.service';
import type { Worker } from '../../../entities/worker.entity';
import type { WorkerRole } from '../../../entities/worker-role.entity';

function makeRole(
  name: string,
  status: 'active' | 'inactive' = 'active',
): WorkerRole {
  return { id: `r-${name}`, name, status };
}

function makeWorker(type = ''): Worker {
  return { type } as unknown as Worker;
}

describe('applyLegacyTypeField', () => {
  it('keeps the worker type independent from active role names', () => {
    const worker = makeWorker('Full-Time Employee');
    applyLegacyTypeField(worker, [makeRole('Flagger'), makeRole('Foreman')]);
    expect(worker.type).toBe('Full-Time Employee');
  });

  it('trims whitespace from the existing worker type', () => {
    const worker = makeWorker('  Part-Time Employee  ');
    applyLegacyTypeField(worker, [makeRole('  Flagger  ')]);
    expect(worker.type).toBe('Part-Time Employee');
  });

  it('ignores inactive roles', () => {
    const worker = makeWorker('Temporary / Seasonal');
    applyLegacyTypeField(worker, [
      makeRole('Flagger', 'inactive'),
      makeRole('Foreman'),
    ]);
    expect(worker.type).toBe('Temporary / Seasonal');
  });

  it('ignores roles with empty names', () => {
    const worker = makeWorker('Subcontractor');
    applyLegacyTypeField(worker, [makeRole(''), makeRole('Foreman')]);
    expect(worker.type).toBe('Subcontractor');
  });

  it('leaves type unchanged when no active role is provided', () => {
    const worker = makeWorker('OriginalType');
    applyLegacyTypeField(worker, []);
    expect(worker.type).toBe('OriginalType');
  });

  it('leaves type unchanged when all roles are inactive', () => {
    const worker = makeWorker('OriginalType');
    applyLegacyTypeField(worker, [makeRole('Flagger', 'inactive')]);
    expect(worker.type).toBe('OriginalType');
  });

  it('handles a missing workerRoles argument as an empty list', () => {
    const worker = makeWorker('OriginalType');
    applyLegacyTypeField(worker, undefined as unknown as WorkerRole[]);
    expect(worker.type).toBe('OriginalType');
  });
});

describe('push token registration', () => {
  const actor = {
    id: 'user-1',
    email: 'worker@example.com',
    permissions: [],
    roles: [],
  } as never;

  function createService(worker: Record<string, unknown>) {
    const repo = {
      findOne: jest.fn().mockResolvedValue(worker),
      save: jest.fn((value: unknown) => Promise.resolve(value)),
    };
    const realtime = { emitTableUpdated: jest.fn() };
    const service = new WorkersService(
      repo as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      realtime as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    );
    return { service, repo, realtime };
  }

  it('replaces the previous token of the same device on rotation', async () => {
    const worker = {
      id: 'w1',
      email: 'worker@example.com',
      userId: 'user-1',
      fcmTokens: ['token-a'],
      fcmDevices: { 'device-1': ['token-a'] },
    };
    const { service } = createService(worker);

    await service.registerFcmTokenForActor('token-b', actor, 'device-1');

    expect(worker.fcmTokens).toEqual(['token-b']);
    expect(worker.fcmDevices).toEqual({ 'device-1': ['token-b'] });
  });

  it('removes every token of the device on sign-out', async () => {
    const worker = {
      id: 'w1',
      email: 'worker@example.com',
      userId: 'user-1',
      fcmTokens: ['token-a', 'token-b'],
      fcmDevices: { 'device-1': ['token-a'], 'device-2': ['token-b'] },
    };
    const { service } = createService(worker);

    const result = await service.unregisterFcmTokenForActor(
      'token-a',
      actor,
      'device-1',
    );

    expect(worker.fcmTokens).toEqual(['token-b']);
    expect(worker.fcmDevices).toEqual({ 'device-2': ['token-b'] });
    expect(result.removed).toBe(true);
  });

  it('keeps the tokens of the other devices when a device signs out', async () => {
    const worker = {
      id: 'w1',
      email: 'worker@example.com',
      userId: 'user-1',
      fcmTokens: ['token-a', 'token-b'],
      fcmDevices: { 'device-1': ['token-a'], 'device-2': ['token-b'] },
    };
    const { service } = createService(worker);

    await service.unregisterFcmTokenForActor('token-a', actor, 'device-1');

    expect(worker.fcmTokens).toEqual(['token-b']);
  });
});
