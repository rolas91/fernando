import { lazy, Suspense, useState } from 'react';
import { MapPin } from 'lucide-react';

import {
  confirmed,
  intersectionQuery,
  navigationKey,
  type NavigationAddress,
  type NavigationPoint,
} from '@/lib/navigationPoint';

const MeetingPointMap = lazy(() => import('./MeetingPointMap'));

export function CrossStreetNavigation({
  address,
  onChange,
  disabled,
}: {
  address: NavigationAddress;
  onChange: (value: NavigationPoint | null) => void;
  disabled?: boolean;
}) {
  const point = address.navigationPoint;
  const key = navigationKey(address);
  const [editing, setEditing] = useState('');
  const query = intersectionQuery(address);
  const valid = confirmed(address);
  const picking = editing === key && !!query && !disabled;
  const ready =
    !!query &&
    !!address.assignmentCity?.trim() &&
    !!address.assignmentState?.trim();
  return (
    <section className="mt-3 space-y-2 rounded-xl border border-slate-200 bg-slate-50 p-3">
      {point && (
        <>
          <p className="break-words text-sm text-slate-700">
            {query ||
              'Enter both streets, city and state. No street number is needed.'}
          </p>
          <p
            role="status"
            className={
              valid
                ? 'text-xs font-semibold text-emerald-800'
                : 'text-xs font-semibold text-amber-800'
            }
          >
            {valid
              ? 'Confirmed · ' +
                point.latitude?.toFixed(6) +
                ', ' +
                point.longitude?.toFixed(6)
              : 'Pending verification · Confirm a meeting point before saving.'}
          </p>
          {!disabled && (
            <>
              {!picking || valid ? (
                <button
                  type="button"
                  className="inline-flex items-center gap-2 rounded-lg border bg-white px-3 py-2 text-sm disabled:opacity-50"
                  disabled={!valid && !ready}
                  onClick={() => setEditing(picking ? '' : key)}
                >
                  <MapPin size={15} />
                  {picking
                    ? 'Cancel adjustment'
                    : valid
                      ? 'Adjust Pin'
                      : 'Find Location'}
                </button>
              ) : null}
              {picking && (
                <Suspense fallback={<p>Loading map…</p>}>
                  <MeetingPointMap
                    key={key}
                    address={address}
                    onConfirm={(latitude, longitude, source) => {
                      onChange({
                        crossStreet: point.crossStreet.trim(),
                        latitude,
                        longitude,
                        addressKey: key,
                        source,
                      });
                      setEditing('');
                    }}
                  />
                </Suspense>
              )}
            </>
          )}
        </>
      )}
    </section>
  );
}
