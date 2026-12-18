const assert = require('node:assert/strict');
const { load } = require('./pagination-harness.cjs');
const dates = load('lib/dates.ts');
const { getShiftRepeatDates, getShiftRepeatWeeks } = load(
  'lib/shiftRepeat.ts',
  {
    './dates': dates,
  },
);
const { isShiftDateWithinAssignmentRange } = load(
  'lib/workOrderShiftDateRange.ts',
);

// The original week's behavior stays identical for every weekday selection.
let combinations = 0;
for (const source of ['2026-12-07', '2026-12-09', '2026-12-13']) {
  for (const today of ['2026-12-06', '2026-12-09', '2026-12-13']) {
    for (let mask = 0; mask < 128; mask++) {
      const selected = Object.fromEntries(
        Array.from({ length: 7 }, (_, day) => [
          day,
          Boolean(mask & (1 << day)),
        ]),
      );
      const original = [
        ...new Set([
          source,
          ...dates
            .getWeekDates(source)
            .filter(
              ({ date, dayOfWeek }) =>
                date >= today && date !== source && selected[dayOfWeek],
            )
            .map(({ date }) => date),
        ]),
      ];
      assert.deepEqual(getShiftRepeatDates(source, today, selected), original);
      combinations++;
    }
  }
}

assert.deepEqual(
  getShiftRepeatDates(
    '2026-12-07',
    '2026-12-06',
    { 3: true },
    { 1: true, 5: true },
  ),
  ['2026-12-07', '2026-12-09', '2026-12-14', '2026-12-18'],
  'Each week must have an independent weekday selection',
);
assert.deepEqual(
  getShiftRepeatDates('2026-12-07', '2026-12-06', {}, {}),
  ['2026-12-07'],
  'Enabling next week without selecting days must not create extra shifts',
);
assert.deepEqual(
  getShiftRepeatDates('2026-12-07', '2026-12-06', {}, undefined),
  ['2026-12-07'],
  'Disabling next week must omit its stored selections',
);
assert.deepEqual(
  getShiftRepeatDates('2026-12-13', '2026-12-13', { 1: true }, { 1: true }),
  ['2026-12-13', '2026-12-14'],
  'Sunday must repeat into the immediately following Monday and skip past days',
);
assert.deepEqual(
  getShiftRepeatWeeks('2026-12-31')[1].map(({ date }) => date),
  [
    '2027-01-04',
    '2027-01-05',
    '2027-01-06',
    '2027-01-07',
    '2027-01-08',
    '2027-01-09',
    '2027-01-10',
  ],
  'Next week must cross the year boundary correctly',
);
assert.equal(getShiftRepeatWeeks('2028-02-27')[1][0].date, '2028-02-28');
assert.equal(getShiftRepeatWeeks('2028-02-27')[1][2].date, '2028-03-01');

const allDays = Object.fromEntries(
  Array.from({ length: 7 }, (_, day) => [day, true]),
);
const all = getShiftRepeatDates('2026-12-07', '2026-12-06', allDays, allDays);
assert.equal(all.length, 14);
assert.equal(new Set(all).size, 14);
assert.deepEqual(
  all.filter((date) =>
    isShiftDateWithinAssignmentRange(date, {
      startDate: '2026-12-07',
      endDate: '2026-12-15',
    }),
  ),
  [
    '2026-12-07',
    '2026-12-08',
    '2026-12-09',
    '2026-12-10',
    '2026-12-11',
    '2026-12-12',
    '2026-12-13',
    '2026-12-14',
    '2026-12-15',
  ],
  'Existing assignment range validation must still exclude next-week dates outside the range',
);
console.log(
  `Shift repeat: ${combinations} legacy combinations and next-week boundary cases passed.`,
);

// Verify the calendar opens an unsaved copy, so closing it never writes a shift.
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const calendar = fs.readFileSync(
  path.join(__dirname, '../src/components/scheduler/SchedulerCalendarView.tsx'),
  'utf8',
);
const handler = calendar.slice(
  calendar.indexOf('const handleDuplicateShift ='),
  calendar.indexOf('const handleMoveShift ='),
);
const { prepareShiftDuplicate } = load('components/scheduler/shiftConfirmation.ts', {
  '@/lib/shiftDate': {},
});
const originalShift = {
  id: 'source', date: '2026-12-14', shiftName: 'Day',
  roles: [{ id: 'role', assignedWorkers: ['worker'] }],
};
const assignment = { id: 'assignment', shifts: [originalShift] };
let draft;
const deps = {
  prepareShiftDuplicate,
  getRoleRequiredCertificationIds: () => [],
  workOrders: [assignment],
  setEditingShift: (value) => { draft = value; },
  useCallback: (callback) => callback,
};
const script = ts.transpileModule(handler, {
  compilerOptions: { target: ts.ScriptTarget.ES2020 },
}).outputText;
const duplicate = new Function(...Object.keys(deps), script + 'return handleDuplicateShift;')(...Object.values(deps));
duplicate(originalShift, assignment.id);
assert.equal(assignment.shifts.length, 1);
assert.match(draft.shift.id, /^draft_new_copy_/);
assert.notEqual(draft.shift.roles[0].id, originalShift.roles[0].id);
assert.deepEqual(
  getShiftRepeatDates(draft.shift.date, '2026-12-14', { 2: true }, { 1: true }),
  ['2026-12-14', '2026-12-15', '2026-12-21'],
);
console.log('Duplicate draft and selection across two weeks passed.');
