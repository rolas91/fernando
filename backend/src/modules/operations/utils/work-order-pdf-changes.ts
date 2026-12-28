import { isDeepStrictEqual } from 'node:util';

type Row = Record<string, unknown>;

function sortedIds(value: unknown) {
  return Array.isArray(value) ? [...value].sort() : [];
}

// Match complete entries, including quantities and duplicate occurrences.
function sameResources(previous: Row[], current: Row[]) {
  if (previous.length !== current.length) return false;
  const remaining = [...current];
  return previous.every(item => {
    const index = remaining.findIndex(other => isDeepStrictEqual(item, other));
    if (index < 0) return false;
    remaining.splice(index, 1);
    return true;
  });
}

function resources(shift: Row) {
  const materials = Array.isArray(shift.plannedMaterials) ? shift.plannedMaterials : [];
  return {
    equipment: Array.isArray(shift.plannedEquipment) ? shift.plannedEquipment : [],
    materials: materials.map(item => ({ ...item, materialIds: sortedIds(item?.materialIds) })),
  };
}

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
    roles: roles.map((role) => [
      role.roleName, role.startTime || '', sortedIds(role.assignedWorkers),
    ]),
  };
}

// The writer replaces every sibling. Ignore unchanged siblings and confirmation metadata.
export function changedPdfShiftIds(previous: Row[], current: Row[]) {
  const before = new Map(previous.map((shift) => [shift.id, shift]));
  return current.flatMap((shift) => {
    const original = before.get(shift.id);
    if (!original || original.pmApprovedAt || shift.pmApprovedAt || typeof shift.id !== 'string') return [];
    if (!isDeepStrictEqual(pdfFields(original), pdfFields(shift))) return [shift.id];
    const oldPlan = resources(original);
    const newPlan = resources(shift);
    return sameResources(oldPlan.equipment, newPlan.equipment) &&
      sameResources(oldPlan.materials, newPlan.materials) ? [] : [shift.id];
  });
}
