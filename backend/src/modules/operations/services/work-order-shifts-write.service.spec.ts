import { BadRequestException } from '@nestjs/common';
import type { ShiftWriteInput } from './work-order-shifts-write.service';
import { WorkOrderShiftsWriteService } from './work-order-shifts-write.service';

describe('WorkOrderShiftsWriteService role identifier validation', () => {
  const dataSource = { transaction: jest.fn() };
  const service = new WorkOrderShiftsWriteService(
    dataSource as never,
    {} as never,
    {} as never,
    {} as never,
  );

  beforeEach(() => jest.clearAllMocks());

  it('stores position and worker order independently of duplicate IDs', async () => {
    const repo = { find: jest.fn().mockResolvedValue([]), insert: jest.fn() };
    dataSource.transaction.mockImplementationOnce((save) =>
      save({ getRepository: () => repo }),
    );
    await service.replaceShiftsForWorkOrder('wo', [{
      id: 'copy', shiftName: 'Copy', date: '2026-12-14',
      startTime: '08:00', endTime: '16:00',
      roles: [
        { id: 'z', roleName: 'Lead', requiredCount: 2,
          assignedWorkers: [{ workerId: 'w2' }, { workerId: 'w1' }] },
        { id: 'a', roleName: 'Flagger', requiredCount: 1, assignedWorkers: [] },
      ],
    }]);
    expect(repo.insert.mock.calls[1][0]).toMatchObject([
      { id: 'z', displayOrder: 0 }, { id: 'a', displayOrder: 1 },
    ]);
    expect(repo.insert.mock.calls[2][0]).toMatchObject([
      { workerId: 'w2', displayOrder: 0 }, { workerId: 'w1', displayOrder: 1 },
    ]);
  });

  it('rejects duplicate role identifiers before opening a transaction', async () => {
    const shift: ShiftWriteInput = {
      id: 'shift-1',
      shiftName: 'Night Shift',
      date: '2026-08-19',
      startTime: '19:00',
      endTime: '04:00',
      roles: [
        {
          id: 'role-1',
          roleName: 'Flagger',
          requiredCount: 1,
          assignedWorkers: [],
        },
        {
          id: 'role-1',
          roleName: 'Lead',
          requiredCount: 2,
          assignedWorkers: [],
        },
      ],
    };

    await expect(
      service.replaceShiftsForWorkOrder('work-order-1', [shift]),
    ).rejects.toEqual(
      new BadRequestException(
        'Duplicate shift role identifier "role-1". Refresh the page and try again.',
      ),
    );
    expect(dataSource.transaction).not.toHaveBeenCalled();
  });
});
