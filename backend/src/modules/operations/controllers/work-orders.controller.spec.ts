jest.mock('../../integrations/integrations.service', () => ({
  IntegrationsService: class IntegrationsService {},
}));

import { WorkOrdersController } from './work-orders.controller';

describe('mobile assignment shift scope contracts', () => {
  const user = { email: 'worker@example.com' };

  function setup() {
    const service = {
      findMobileAssignmentsForUser: jest.fn(async () => []),
      findMobileAssignmentForUser: jest.fn(async () => ({})),
    };
    const controller = new WorkOrdersController(
      service as never,
      {} as never,
    );
    return { service, controller };
  }

  it('forwards the requested shift to the mobile assignment list', async () => {
    const { service, controller } = setup();
    await controller.findMobileAssignments(
      { user } as never,
      'bridge',
      'upcoming',
      '2026-12-04',
      '2026-12-04T09:00',
      '1',
      '20',
      'shift-1',
    );
    expect(service.findMobileAssignmentsForUser).toHaveBeenCalledWith(
      user,
      expect.objectContaining({ shiftId: 'shift-1', filter: 'upcoming' }),
    );
  });

  it('forwards the requested shift to the mobile assignment detail', async () => {
    const { service, controller } = setup();
    await controller.findMobileAssignment(
      { user } as never,
      'assignment-1',
      'shift-1',
    );
    expect(service.findMobileAssignmentForUser).toHaveBeenCalledWith(
      user,
      'assignment-1',
      'shift-1',
    );
  });

  it('keeps the legacy contract when no shift is requested', async () => {
    const { service, controller } = setup();
    await controller.findMobileAssignment({ user } as never, 'assignment-1');
    expect(service.findMobileAssignmentForUser).toHaveBeenCalledWith(
      user,
      'assignment-1',
      undefined,
    );
    await controller.findMobileAssignments(
      { user } as never,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
    );
    expect(service.findMobileAssignmentsForUser).toHaveBeenCalledWith(
      user,
      expect.objectContaining({ shiftId: undefined }),
    );
  });
});
