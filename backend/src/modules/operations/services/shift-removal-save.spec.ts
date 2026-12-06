jest.mock('../../integrations/integrations.service', () => ({
  IntegrationsService: class IntegrationsService {},
}));
import { WorkOrdersService } from './work-orders.service';
import { WorkOrder } from '../../../entities/work-order.entity';

describe('saving shifts after a worker removal', () => {
  it('notifies the real removal once and stays silent for subsequent resource/document edits and stale retries', async () => {
    let saved = {
      id: 'wo-1',
      title: 'Assignment',
      projectId: '',
      shifts: [
        {
          id: 's1',
          date: '2026-12-05',
          startTime: '05:00',
          endTime: '17:00',
          roles: [
            {
              id: 'r1',
              roleName: 'Flagger',
              requiredCount: 2,
              assignedWorkers: ['w1', 'w2'],
              workerConfirmations: [
                {
                  workerId: 'w1',
                  status: 'confirmed',
                  requestedAt: '2026-12-04T10:00:00Z',
                },
              ],
            },
          ],
        },
      ],
    } as unknown as WorkOrder;
    const notify = jest.fn().mockResolvedValue(undefined);
    const service = Object.create(
      WorkOrdersService.prototype,
    ) as WorkOrdersService;
    Object.assign(service, {
      findOne: () => Promise.resolve(structuredClone(saved)),
      resolveMobileShiftCompletion: () =>
        Promise.resolve({ completedShiftKeys: new Set() }),
      preserveUnchangedLockedShifts: (_previous: unknown, next: unknown) =>
        next,
      assertPmApprovedShiftsUnchanged: jest.fn(),
      assertCompletedShiftsUnchanged: jest.fn(),
      assertWorkOrderDelegationChangesAllowed: jest.fn(),
      assertAssignedWorkersMeetRoleCertifications: jest
        .fn()
        .mockResolvedValue(undefined),
      applyProjectAssignmentDateBounds: jest.fn().mockResolvedValue(undefined),
      workOrdersRepo: {
        save: (row: WorkOrder) => {
          saved = structuredClone(row);
          return Promise.resolve(row);
        },
      },
      realtime: { emitTableUpdated: jest.fn() },
      shiftsWrite: {
        replaceShiftsForWorkOrder: jest.fn().mockResolvedValue(undefined),
      },
      refreshShifts: jest.fn().mockResolvedValue(undefined),
      integrations: { notifyShiftWorkerRemoval: notify },
      logger: { warn: jest.fn() },
    });
    type TestShift = { roles: { assignedWorkers: string[] }[] };
    const removed = structuredClone(saved.shifts) as TestShift[];
    removed[0].roles[0].assignedWorkers = ['w2'];
    await service.update(saved.id, { shifts: removed });
    expect(notify).toHaveBeenCalledTimes(1);
    expect(notify).toHaveBeenCalledWith(
      expect.objectContaining({ workerId: 'w1', shiftId: 's1' }),
    );
    for (const edit of [
      { plannedEquipment: [] },
      { plannedMaterials: [] },
      { notes: 'new note' },
      { visibleDocumentTypes: [] },
    ]) {
      const next = structuredClone(saved.shifts);
      Object.assign(next[0], edit);
      await service.update(saved.id, { shifts: next });
    }
    // The stale form still contains w1's previous confirmation, but not w1 in assignedWorkers.
    await service.update(saved.id, { shifts: removed });
    expect(notify).toHaveBeenCalledTimes(1);
    expect((saved.shifts as TestShift[])[0].roles[0].assignedWorkers).toEqual([
      'w2',
    ]);
  });
});
