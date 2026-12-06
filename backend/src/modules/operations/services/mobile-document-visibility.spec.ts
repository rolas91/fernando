jest.mock('../../integrations/integrations.service', () => ({
  IntegrationsService: class IntegrationsService {},
}));

import { WorkOrder } from '../../../entities/work-order.entity';
import { WorkOrdersService } from './work-orders.service';

describe('mobile assignment document visibility', () => {
  const shared = 'https://files.example/shared.pdf';
  const restricted = 'https://files.example/restricted.pdf';
  const generated = 'https://files.example/generated.pdf';

  function setup() {
    const shift = (id: string, urls: string[], workerId = 'worker-a') => ({
      id,
      date: '2026-12-04',
      visibleDocumentTypes: urls,
      notes: `${id} note`,
      roles: [
        {
          assignedWorkers: [workerId],
          workerConfirmations: [
            { workerId, requestedAt: '2026-12-01', status: 'confirmed' },
          ],
        },
      ],
    });
    const workOrder = {
      id: 'assignment-1',
      title: 'Assignment',
      projectId: '',
      fileUploads: [shared],
      attachments: [restricted],
      shifts: [
        shift('checked', [shared, restricted, generated]),
        shift('unchecked', [shared]),
        shift('other-worker', [restricted], 'worker-b'),
      ],
    } as unknown as WorkOrder;
    const service = Object.create(
      WorkOrdersService.prototype,
    ) as WorkOrdersService;
    Object.assign(service, {
      workOrdersRepo: {
        find: jest.fn().mockResolvedValue([workOrder]),
        findOne: jest.fn().mockResolvedValue(workOrder),
      },
      shiftCatalogRepo: { find: jest.fn().mockResolvedValue([]) },
      resolveWorkerForMobileUser: jest
        .fn()
        .mockResolvedValue({ id: 'worker-a' }),
      mergeShiftsWithRelational: jest.fn().mockResolvedValue([workOrder]),
      resolveMobileShiftCompletion: jest.fn().mockResolvedValue({
        completedShiftKeys: new Set(),
        completedTemplateIdsByShift: new Map(),
        completedAtByShift: new Map(),
      }),
      loadMobileQuickAccessMaps: jest.fn().mockResolvedValue({
        workerById: new Map(),
        equipmentById: new Map(),
        materialById: new Map(),
        clientById: new Map(),
        pdfSubmissionsByWorkOrderId: new Map([
          [workOrder.id, [{ id: 'pdf', pdfUrl: generated }]],
        ]),
        resourceSubmissionsByWorkOrderId: new Map(),
      }),
    });
    return { service, workOrder };
  }

  it('does not leak a checked document into another shift in paginated rows', async () => {
    const { service } = setup();
    const result = await service.findMobileAssignmentsForUser(undefined, {
      page: 1,
      today: '2026-12-04',
    });
    if (Array.isArray(result)) throw new Error('Expected paginated rows');
    const checked = result.items.find(
      (item) => item.shifts[0].id === 'checked',
    )!;
    const unchecked = result.items.find(
      (item) => item.shifts[0].id === 'unchecked',
    )!;
    expect(checked.quickAccess.documents.map((doc) => doc.url)).toEqual([
      generated,
      shared,
      restricted,
    ]);
    expect(unchecked.quickAccess.documents.map((doc) => doc.url)).toEqual([
      shared,
    ]);
    expect(unchecked.quickAccess.documentCount).toBe(1);
    expect(result.total).toBe(2);
  });

  it('only returns documents allowed in every visible shift to legacy list and detail clients', async () => {
    const { service } = setup();
    const result = await service.findMobileAssignmentsForUser(undefined, {});
    if (!Array.isArray(result)) throw new Error('Expected assignment list');
    const detail = await service.findMobileAssignmentForUser(
      undefined,
      'assignment-1',
    );
    for (const item of [result[0], detail]) {
      expect(item.quickAccess.documents.map((doc) => doc.url)).toEqual([
        shared,
      ]);
      expect(item.quickAccess.documentCount).toBe(1);
      expect(item.shifts).toHaveLength(2);
      expect(item.quickAccess.notes).toHaveLength(2);
    }
  });

  it.each(['checked', 'unchecked', 'other-worker', 'missing', ''])(
    'scopes list and detail document reads to authorized shift %s',
    async (shiftId) => {
      const { service } = setup();
      const expected =
        shiftId === 'checked'
          ? [generated, shared, restricted]
          : shiftId === 'unchecked'
            ? [shared]
            : [];
      const result = await service.findMobileAssignmentsForUser(undefined, {
        shiftId,
      });
      if (!Array.isArray(result)) throw new Error('Expected assignment list');
      const detail = await service.findMobileAssignmentForUser(
        undefined,
        'assignment-1',
        shiftId,
      );
      for (const item of [result[0], detail]) {
        expect(item.quickAccess.documents.map((doc) => doc.url)).toEqual(
          expected,
        );
        expect(item.quickAccess.documentCount).toBe(expected.length);
      }
    },
  );

  it('hides all documents after the last checkbox is cleared', async () => {
    const { service, workOrder } = setup();
    workOrder.shifts[0].visibleDocumentTypes = [];
    const detail = await service.findMobileAssignmentForUser(
      undefined,
      'assignment-1',
      'checked',
    );
    expect(detail.quickAccess.documents).toEqual([]);
    expect(detail.quickAccess.documentCount).toBe(0);
  });

  it('preserves checked documents for an assignment with one visible shift', async () => {
    const { service, workOrder } = setup();
    workOrder.shifts = [workOrder.shifts[0], workOrder.shifts[2]];
    const detail = await service.findMobileAssignmentForUser(
      undefined,
      'assignment-1',
    );
    expect(detail.quickAccess.documents.map((doc) => doc.url)).toEqual([
      generated,
      shared,
      restricted,
    ]);
  });
});
