import { createHash } from 'crypto';

type Row = Record<string, unknown>;
const rows = (value: unknown): Row[] =>
  Array.isArray(value)
    ? value.filter(
        (item): item is Row => Boolean(item) && typeof item === 'object',
      )
    : [];
const text = (value: unknown) => (typeof value === 'string' ? value : '');

export function shiftWorkerRemovalChanges(
  workOrderId: string,
  previousShifts: unknown,
  nextShifts: unknown,
) {
  const previousById = new Map(
    rows(previousShifts).map((shift) => [text(shift.id), shift]),
  );
  return rows(nextShifts).flatMap((next) => {
    const previous = previousById.get(text(next.id));
    if (!previous || next.cancelled === true) return [];
    const remaining = new Set(
      rows(next.roles).flatMap((role) =>
        Array.isArray(role.assignedWorkers)
          ? (role.assignedWorkers as unknown[])
          : [],
      ),
    );
    const notified = new Map<string, Set<string>>();
    for (const role of rows(previous.roles)) {
      const assigned = new Set(
        Array.isArray(role.assignedWorkers) ? role.assignedWorkers : [],
      );
      for (const confirmation of rows(role.workerConfirmations)) {
        const workerId = text(confirmation.workerId);
        const request =
          text(confirmation.requestedAt).trim() ||
          text(confirmation.notificationChannel).trim();
        if (
          !workerId ||
          !request ||
          !assigned.has(workerId) ||
          remaining.has(workerId)
        )
          continue;
        const requests = notified.get(workerId) ?? new Set<string>();
        requests.add(request);
        notified.set(workerId, requests);
      }
    }
    return [...notified].map(([workerId, requests]) => ({
      workerId,
      shiftId: text(next.id),
      shiftDate: text(next.date),
      startTime: text(next.startTime),
      endTime: text(next.endTime),
      // Stable across retries; a new assignment notification creates a new event.
      notificationId: `notif_removed_${createHash('sha256')
        .update(
          JSON.stringify([
            workOrderId,
            next.id,
            workerId,
            [...requests].sort(),
          ]),
        )
        .digest('hex')
        .slice(0, 40)}`,
    }));
  });
}
