const fields = [
  ['requesterName', 'Requester Name', 'text', 180],
  ['contactPhoneNumber', 'Requester Phone', 'tel', 64],
  ['contactEmail', 'Requester Email', 'email', 255],
] as const;

type Requester = Record<(typeof fields)[number][0], string>;

export function RequesterFields({
  value,
  onChange,
}: {
  value: Requester;
  onChange: (change: Partial<Requester>) => void;
}) {
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      {fields.map(([key, label, type, maxLength]) => (
        <label key={key} className="block text-xs font-semibold text-gray-600 first:col-span-full">
          {label}
          <input
            type={type}
            maxLength={maxLength}
            value={value[key]}
            onChange={(event) => onChange({ [key]: event.target.value })}
            className="mt-1.5 w-full rounded-xl border border-gray-200 px-3 py-2 text-sm font-normal"
          />
        </label>
      ))}
    </div>
  );
}
