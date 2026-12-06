jest.mock('expo-server-sdk', () => ({ Expo: class Expo {} }));
import { IntegrationsService } from './integrations.service';

describe('one notification per shift removal event', () => {
  function setup() {
    const stored = new Map<string, Record<string, unknown>>();
    const push = jest.fn().mockResolvedValue({
      success: true,
      simulated: false,
      messageId: 'push-1',
    });
    const service = Object.create(
      IntegrationsService.prototype,
    ) as IntegrationsService;
    Object.assign(service, {
      workersRepo: {
        findOne: jest.fn().mockResolvedValue({
          firstName: 'Richard',
          lastName: 'Worker',
          email: 'worker@example.test',
        }),
      },
      notificationsRepo: {
        createQueryBuilder: () => {
          let row: Record<string, unknown>;
          const builder = {
            insert: () => builder,
            into: () => builder,
            values: (value: Record<string, unknown>) => {
              row = value;
              return builder;
            },
            orIgnore: () => builder,
            returning: () => builder,
            execute: () => {
              const id = row.id as string;
              if (stored.has(id)) return Promise.resolve({ raw: [] });
              stored.set(id, row);
              return Promise.resolve({ raw: [{ id }] });
            },
          };
          return builder;
        },
        update: (id: string, values: Record<string, unknown>) => {
          Object.assign(stored.get(id)!, values);
          return Promise.resolve({ affected: 1 });
        },
      },
      sendFirebaseCloudMessage: push,
      realtime: { emitTableUpdated: jest.fn() },
    });
    const event = {
      notificationId: 'removal-1',
      workerId: 'w1',
      shiftId: 's1',
      shiftDate: '2026-12-05',
      startTime: '05:00',
      endTime: '17:00',
      workOrderName: 'Assignment',
    };
    return { service, stored, push, event };
  }
  it('inserts one in-app notification and sends one push for concurrent duplicate requests and later retries', async () => {
    const { service, stored, push, event } = setup();
    await Promise.all([
      service.notifyShiftWorkerRemoval(event),
      service.notifyShiftWorkerRemoval(event),
    ]);
    await service.notifyShiftWorkerRemoval(event);
    expect(push).toHaveBeenCalledTimes(1);
    expect(stored.size).toBe(1);
    expect(stored.get(event.notificationId)).toMatchObject({
      deliveryStatus: 'sent',
      link: null,
    });
    expect(stored.get(event.notificationId)?.message).toContain(
      'you have been removed from the shift',
    );
  });
  it('a new removal event can notify again after reassignment', async () => {
    const { service, push, event } = setup();
    await service.notifyShiftWorkerRemoval(event);
    await service.notifyShiftWorkerRemoval({
      ...event,
      notificationId: 'removal-2',
    });
    expect(push).toHaveBeenCalledTimes(2);
  });
  it('retains the in-app notification when push fails without duplicating it on another save', async () => {
    const { service, stored, push, event } = setup();
    push.mockRejectedValueOnce(new Error('provider unavailable'));
    await expect(service.notifyShiftWorkerRemoval(event)).rejects.toThrow(
      'provider unavailable',
    );
    await service.notifyShiftWorkerRemoval(event);
    expect(stored.size).toBe(1);
    expect(stored.get(event.notificationId)?.deliveryStatus).toBe('failed');
    expect(push).toHaveBeenCalledTimes(1);
  });
});
