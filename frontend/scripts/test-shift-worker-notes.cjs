const assert = require('node:assert/strict');
const { load } = require('./pagination-harness.cjs');
const { collectShiftWorkerNotes } = load('lib/shiftWorkerNotes.ts');
const wo = { id: 'wo', shifts: [{ id: 'shift' }, { id: 'other' }] };
const submission = {
  id: 'form',
  workOrderId: 'wo',
  shiftId: 'shift',
  workerId: 'worker',
  status: 'submitted',
  submittedAt: '2026-12-01T12:00:00Z',
  templateId: 'template',
  data: { extra_work_details: '1 roll 8? temp tape' },
};
const read = (submissions, timesheets = [], config) =>
  collectShiftWorkerNotes(wo, 'shift', submissions, timesheets, config);
assert.equal(read([submission])[0].employeeNote, '1 roll 8? temp tape');
for (const submittedAt of [null, undefined, '']) {
  const notes = read([{ ...submission, id: 'undated', submittedAt }, submission]);
  assert.equal(notes.length, 2);
  assert.equal(notes[0].date, '—');
  assert.equal(notes[0].employeeNote, submission.data.extra_work_details);
  assert.equal(notes[1].date, '2026-12-01');
}
assert.equal(
  read([{ ...submission, data: { notes: 'General note' } }])[0].employeeNote,
  'General note',
);
assert.equal(
  read([{ ...submission, data: { extraWorkDetails: 'Legacy note' } }])[0]
    .employeeNote,
  'Legacy note',
);
for (const change of [
  { shiftId: 'other' },
  { workOrderId: 'other' },
  { status: 'draft' },
  { shiftId: undefined },
]) {
  assert.equal(read([{ ...submission, ...change }]).length, 0);
}
assert.equal(read([{ ...submission, data: { notes: '  ' } }]).length, 0);
assert.equal(
  read([{ ...submission, data: { custom: 'Mapped note' } }], [], {
    templateId: 'template',
    fields: { notes: 'custom' },
  })[0].employeeNote,
  'Mapped note',
);
const row = {
  id: 'row',
  workOrderId: 'wo',
  shiftId: 'shift',
  workerId: 'worker',
  date: '2026-12-01',
  employeeNote: 'Individual note',
  variant: 'internal',
};
assert.equal(
  read([submission], [row, { ...row, id: 'client', variant: 'client' }]).length,
  2,
);
assert.equal(read([], [{ ...row, shiftId: 'other' }]).length, 0);
console.log(
  'Shift worker notes: form notes, mapped fields, employee notes and shift isolation passed.',
);
