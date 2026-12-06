import { shiftWorkerRemovalChanges as changes } from './shift-worker-removal.util';

describe('shift worker removal events', () => {
  const shift = (workers = ['w1'], requestedAt = '2026-12-04T10:00:00Z') => ({
    id: 's1',
    date: '2026-12-05',
    startTime: '05:00',
    endTime: '17:00',
    roles: [
      {
        id: 'r1',
        assignedWorkers: workers,
        workerConfirmations: [{ workerId: 'w1', requestedAt }],
      },
    ],
  });

  it('notifies the original removal but not later equipment, material, note or document edits', () => {
    const removed = shift([]);
    expect(changes('wo', [shift()], [removed])).toHaveLength(1);
    for (const fields of [
      { plannedEquipment: [] },
      { plannedMaterials: [] },
      { notes: 'changed' },
      { visibleDocumentTypes: [] },
    ]) {
      expect(changes('wo', [removed], [{ ...removed, ...fields }])).toEqual([]);
    }
  });
  it('uses the same event ID for concurrent saves and retries, despite unrelated edits', () => {
    const first = changes('wo', [shift()], [shift([])])[0];
    const again = changes(
      'wo',
      [shift()],
      [{ ...shift([]), notes: 'later' }],
    )[0];
    expect(again.notificationId).toBe(first.notificationId);
    expect(first.notificationId.length).toBeLessThanOrEqual(64);
  });
  it('allows a new removal after reassignment and a new assignment notification', () => {
    const first = changes('wo', [shift()], [shift([])])[0];
    const reassigned = shift(['w1'], '2026-12-05T12:00:00Z');
    expect(changes('wo', [shift([])], [reassigned])).toEqual([]);
    expect(changes('wo', [reassigned], [shift([])])[0].notificationId).not.toBe(
      first.notificationId,
    );
  });
  it('keeps never-notified workers silent and supports channel-only legacy notifications', () => {
    expect(changes('wo', [shift(['w1'], '')], [shift([])])).toEqual([]);
    const legacy = shift(['w1'], '');
    Object.assign(legacy.roles[0].workerConfirmations[0], {
      notificationChannel: 'sms',
    });
    expect(changes('wo', [legacy], [shift([])])).toHaveLength(1);
  });
  it('does not notify a role transfer, duplicate worker or shift cancellation/deletion as an ordinary removal', () => {
    const previous = shift();
    previous.roles.push({ ...previous.roles[0], id: 'r2' });
    expect(changes('wo', [previous], [shift([])])).toHaveLength(1);
    expect(
      changes(
        'wo',
        [previous],
        [{ ...shift(), roles: [{ ...shift().roles[0], id: 'r3' }] }],
      ),
    ).toEqual([]);
    expect(
      changes('wo', [previous], [{ ...shift([]), cancelled: true }]),
    ).toEqual([]);
    expect(changes('wo', [previous], [])).toEqual([]);
  });
});
