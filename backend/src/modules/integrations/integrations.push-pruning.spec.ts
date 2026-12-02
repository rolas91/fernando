jest.mock('expo-server-sdk', () => ({
  Expo: class Expo {
    static isExpoPushToken() {
      return true;
    }
    chunkPushNotifications(messages: unknown[]) {
      return [messages];
    }
    sendPushNotificationsAsync(messages: Array<{ to: string }>) {
      return Promise.resolve(
        messages.map((message) =>
          message.to.includes('dead')
            ? {
                status: 'error',
                message: 'This device is no longer registered.',
                details: { error: 'DeviceNotRegistered' },
              }
            : { status: 'ok', id: `receipt-${message.to}` },
        ),
      );
    }
  },
}));

import { IntegrationsService } from './integrations.service';

function makeService(worker: Record<string, unknown>) {
  const repo = () => ({
    findOne: jest.fn().mockResolvedValue(worker),
    save: jest.fn((value: unknown) => Promise.resolve(value)),
    create: jest.fn((input: unknown) => input),
  });
  const workersRepo = repo();
  const service = new IntegrationsService(
    repo() as never,
    repo() as never,
    workersRepo as never,
    repo() as never,
    { emitTableUpdated: jest.fn() } as never,
    {
      loadShiftsForWorkOrder: jest.fn(),
      loadShiftsForWorkOrders: jest.fn(),
    } as never,
    { updateShiftConfirmation: jest.fn() } as never,
  );
  return { service, workersRepo };
}

describe('push token pruning', () => {
  it('removes the tokens that Expo reports as unregistered', async () => {
    const worker = {
      id: 'w1',
      email: 'worker@example.com',
      fcmTokens: ['ExponentPushToken[dead]', 'ExponentPushToken[alive]'],
      fcmDevices: { 'device-1': ['ExponentPushToken[dead]'] },
    };
    const { service, workersRepo } = makeService(worker);

    const result = await (
      service as unknown as {
        sendFirebaseCloudMessage: (body: unknown) => Promise<unknown>;
      }
    ).sendFirebaseCloudMessage({
      title: 'Turno',
      message: 'Hola',
      confirmation: { workerId: 'w1' },
    });

    expect(result).toMatchObject({ success: true });
    expect(worker.fcmTokens).toEqual(['ExponentPushToken[alive]']);
    expect(worker.fcmDevices).toEqual({});
    expect(workersRepo.save).toHaveBeenCalled();
  });

  it('keeps the tokens when the worker is unknown', async () => {
    const worker = {
      id: 'w1',
      email: 'worker@example.com',
      fcmTokens: ['ExponentPushToken[dead]'],
      fcmDevices: {},
    };
    const { service } = makeService(worker);

    await (
      service as unknown as {
        sendFirebaseCloudMessage: (body: unknown) => Promise<unknown>;
      }
    ).sendFirebaseCloudMessage({
      title: 'Turno',
      message: 'Hola',
      confirmation: { workerId: 'w1' },
    });

    expect(worker.fcmTokens).toEqual([]);
  });
});
