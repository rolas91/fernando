import type {
  FormSubmission,
  CompanySettings,
  Timesheet,
  WorkOrder,
} from './types';

type Note = {
  id: string;
  workerId: string;
  date: string;
  employeeNote: string;
  source: string;
};

export function collectShiftWorkerNotes(
  workOrder: WorkOrder,
  shiftId: string,
  submissions: FormSubmission[],
  timesheets: Timesheet[],
  config?: CompanySettings['workOrderPdfBuilder'],
): Note[] {
  const notes: Note[] = [];
  const text = (value: unknown) =>
    typeof value === 'string' ? value.trim() : '';
  for (const submission of submissions) {
    if (
      submission.workOrderId !== workOrder.id ||
      submission.status !== 'submitted'
    )
      continue;
    // Unscoped legacy submissions are only unambiguous on a single-shift WO.
    if (
      submission.shiftId
        ? submission.shiftId !== shiftId
        : workOrder.shifts.length !== 1
    )
      continue;
    const data = submission.data || {};
    const mapped =
      !config?.templateId || config.templateId === submission.templateId
        ? config?.fields?.notes?.trim()
        : undefined;
    const body = mapped
      ? text(data[mapped])
      : [
          text(data.extra_work_details) || text(data.extraWorkDetails),
          text(data.notes),
        ]
          .filter(Boolean)
          .join('\n\n');
    if (body)
      notes.push({
        id: `submission-${submission.id}`,
        workerId: submission.workerId,
        date: text(submission.submittedAt).slice(0, 10) || '—',
        employeeNote: body,
        source: 'Work Order form',
      });
  }
  for (const row of timesheets) {
    if (
      row.workOrderId !== workOrder.id ||
      row.shiftId !== shiftId ||
      (row.variant || 'internal') !== 'internal' ||
      !text(row.employeeNote)
    )
      continue;
    notes.push({
      id: `timesheet-${row.id}`,
      workerId: row.workerId,
      date: row.date,
      employeeNote: text(row.employeeNote),
      source: 'Employee note',
    });
  }
  return notes;
}
