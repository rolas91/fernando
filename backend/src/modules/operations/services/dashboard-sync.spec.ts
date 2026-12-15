import { TimesheetsService } from './timesheets.service';

describe('Dashboard reconciliation', () => {
  function setup() {
    const query = {
      select: jest.fn().mockReturnThis(),
      where: jest.fn().mockReturnThis(),
      andWhere: jest.fn().mockReturnThis(),
      orderBy: jest.fn().mockReturnThis(),
      addOrderBy: jest.fn().mockReturnThis(),
      getRawMany: jest
        .fn()
        .mockResolvedValue(
          Array.from({ length: 41 }, (_, i) => ({ id: String(i) })),
        ),
    };
    const forms = {
      createQueryBuilder: jest.fn(() => query),
      find: jest.fn().mockResolvedValue([]),
    };
    const service = new TimesheetsService(
      { count: jest.fn().mockResolvedValue(7) } as never,
      forms as never,
      { find: async () => [{ id: 't', category: 'Timesheet' }] } as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    );
    return { service, forms, query };
  }

  it('shares active work with the badge and bounds payload reads', async () => {
    const { service, forms, query } = setup();
    const [, badge] = await Promise.all([
      service.prepareDashboard(),
      service.pendingSummary(true),
    ]);
    expect(badge).toEqual({ pending: 7 });
    expect(query.getRawMany).toHaveBeenCalledTimes(1);
    expect(
      forms.find.mock.calls.map(([options]) => options.where.id.value.length),
    ).toEqual([20, 20, 1]);
    await service.prepareDashboard();
    expect(query.getRawMany).toHaveBeenCalledTimes(2);
  });

  it('releases failed work and keeps normal reads independent', async () => {
    const { service, forms, query } = setup();
    query.getRawMany.mockRejectedValueOnce(new Error('offline'));
    await expect(service.prepareDashboard()).rejects.toThrow('offline');
    await service.pendingSummary();
    expect(forms.find).toHaveBeenCalledTimes(1);
    await service.prepareDashboard();
    expect(query.getRawMany).toHaveBeenCalledTimes(2);
  });
});
