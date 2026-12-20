import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useAppContext } from '@/contexts/AppContext';
import { useAuth } from '@/contexts/AuthContext';
import { useAssignmentDocuments } from '@/hooks/use-assignment-documents';
import { dbSaveWorkerNotes, fetchSubmissionDetail } from '@/lib/db';
import { appDataKey } from '@/lib/appDataQueries';
import type { FormSubmission } from '@/lib/types';

type Props = {
  workOrderId: string;
  shiftId: string;
  locked: boolean;
  onSaved?: (submission: FormSubmission) => void;
};

export default function WorkOrderNotes(props: Props) {
  const { formTemplates } = useAppContext();
  const documents = useAssignmentDocuments(props.workOrderId);
  if (documents.isError) return <p role="alert">Unable to load WO notes. <button onClick={() => void documents.refetch()}>Retry</button></p>;
  if (!documents.data) return <p>Loading WO notes…</p>;
  const forms = documents.data.filter((row) => {
    if (row.shiftId !== props.shiftId || row.status !== 'submitted') return false;
    const template = formTemplates.find((item) => item.id === row.templateId);
    return /work[ _-]*order/i.test([template?.name, template?.category].join(' '));
  });
  if (!forms.length) return <p className="my-3 text-sm">No submitted Work Order for this shift.</p>;
  return forms.map((row) => <NoteForm key={row.id} id={row.id} {...props} />);
}

function NoteForm({ id, locked, onSaved }: Props & { id: string }) {
  const { user } = useAuth();
  const { settings, workers } = useAppContext();
  const client = useQueryClient();
  const key = ['worker-notes', user?.id, id];
  const query = useQuery({
    queryKey: key,
    queryFn: ({ signal }) => fetchSubmissionDetail(id, signal),
  });
  const [draft, setDraft] = useState<Record<string, { previous: string; value: string }>>({});
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState('');
  const form = query.data;
  if (query.isError) return <p role="alert">Unable to load the Work Order. <button onClick={() => void query.refetch()}>Retry</button></p>;
  if (!form) return <p>Loading…</p>;
  const config = settings.workOrderPdfBuilder;
  const mapped = !config?.templateId || config.templateId === form.templateId
    ? config?.fields?.notes?.trim() : undefined;
  const fields = mapped ? [mapped] : [
    ...['extra_work_details', 'extraWorkDetails'].filter((field) => form.data[field] != null),
    'notes',
  ];
  const worker = workers.find((person) => person.id === form.workerId);
  const editable = !locked && form.pdfUrl && user?.permissions?.includes('form-submissions.write');
  const changes = Object.entries(draft).filter(([, entry]) => entry.previous !== entry.value)
    .map(([field, entry]) => ({ field, ...entry }));
  const save = async () => {
    if (saving || !changes.length) return;
    setSaving(true);
    setMessage('');
    try {
      const updated = await dbSaveWorkerNotes(id, changes);
      client.setQueryData(key, updated);
      setDraft({});
      onSaved?.(updated);
      void client.invalidateQueries({ queryKey: appDataKey(user!.id, 'formSubmissions') });
      void client.invalidateQueries({ queryKey: ['shift-work-order-pdf', user!.id, id] });
      setMessage(updated.pdfDirtyToken
        ? 'Notes saved. PDF update failed. Regenerate the PDF before emailing.'
        : 'Notes saved and PDF updated. No email was sent.');
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Could not save notes.');
    } finally {
      setSaving(false);
    }
  };
  return (
    <section className="my-3 space-y-3 rounded-lg border p-4 text-sm">
      <h3 className="font-semibold">Work Order {form.workOrderNumber} {worker && ' · ' + worker.firstName + ' ' + worker.lastName}</h3>
      {fields.map((field) => {
        const previous = form.data[field] ?? '';
        if (typeof previous !== 'string') return <p key={field}>This field is not a text note.</p>;
        return <label key={field} className="block">
          {mapped || field === 'notes' ? 'WO Notes' : 'Extra Work Details'}
          <textarea rows={4} maxLength={4000} className="mt-1 w-full rounded-lg border p-2"
            readOnly={!editable || saving} value={draft[field]?.value ?? previous}
            onChange={(event) => {
              setMessage('');
              setDraft({ ...draft, [field]: { previous: draft[field]?.previous ?? previous, value: event.target.value } });
            }} />
        </label>;
      })}
      {editable && <button type="button" disabled={saving || !changes.length}
        onClick={() => void save()} className="rounded-lg bg-primary px-4 py-2 text-white disabled:opacity-50">
        {saving ? 'Updating PDF…' : 'Save notes and update PDF'}
      </button>}
      {message && <p role="status">{message}</p>}
    </section>
  );
}
