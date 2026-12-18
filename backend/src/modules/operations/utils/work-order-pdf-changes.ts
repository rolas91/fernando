import { isDeepStrictEqual } from 'node:util';

type Row = Record<string, unknown>;

function pdfFields(shift: Row) {
  const roles = Array.isArray(shift.roles) ? shift.roles : [];
  return {
    date: shift.date,
    name: shift.shiftName || '',
    start: shift.startTime,
    end: shift.endTime,
    defaultStart: shift.defaultRoleStartTime || '',
    template: shift.shiftTemplateId || '',
    address: shift.address || '',
    crossStreet: shift.crossStreetLocationDetail || '',
    requester: [shift.requesterName || '', shift.requesterPhone || '', shift.requesterEmail || ''],
    notes: shift.clientTimesheetNotes || '',
    types: shift.workOrderTypes || [],
    equipment: shift.plannedEquipment || [],
    materials: shift.plannedMaterials || [],
    roles: roles.map((role) => [
      role.roleName, role.startTime || '', role.assignedWorkers || [],
    ]),
  };
}

// The writer replaces every sibling. Ignore unchanged siblings and confirmation metadata.
export function changedPdfShiftIds(previous: Row[], current: Row[]) {
  const before = new Map(previous.map((shift) => [shift.id, shift]));
  return current.flatMap((shift) => {
    const original = before.get(shift.id);
    if (!original || original.pmApprovedAt || shift.pmApprovedAt || typeof shift.id !== 'string') return [];
    return isDeepStrictEqual(pdfFields(original), pdfFields(shift)) ? [] : [shift.id];
  });
}
