import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { MapPin } from 'lucide-react';
import { loadGoogleMapsPlaces } from '@/lib/loadGoogleMapsPlaces';
import {
  confirmed,
  intersectionQuery,
  isIntersectionMatch,
  navigationKey,
  type NavigationAddress,
  type NavigationPoint,
} from '@/lib/navigationPoint';

const MeetingPointMap = lazy(() => import('./MeetingPointMap'));

function GoogleCheck({ address }: { address: NavigationAddress }) {
  const host = useRef<HTMLDivElement>(null);
  const [message, setMessage] = useState('Checking intersection…');
  const query = intersectionQuery(address);
  useEffect(() => {
    let active = true;
    const key = import.meta.env.VITE_GOOGLE_MAPS_API_KEY?.trim();
    const unavailable = () => {
      if (active)
        setMessage(
          'Google verification unavailable. Verify the meeting point manually.',
        );
    };
    if (!key) {
      unavailable();
      return;
    }
    const timer = window.setTimeout(async () => {
      try {
        await loadGoogleMapsPlaces(key);
        if (!active) return;
        const { results } = await new google.maps.Geocoder().geocode({
          address: query,
        });
        if (!active || !host.current) return;
        if (!isIntersectionMatch(address, results)) {
          setMessage(
            'No exact intersection match. Check both streets or verify manually.',
          );
          return;
        }
        const center = results[0].geometry.location;
        host.current.hidden = false;
        const map = new google.maps.Map(host.current, {
          center,
          zoom: 17,
          disableDefaultUI: true,
          gestureHandling: 'none',
          keyboardShortcuts: false,
        });
        new google.maps.Marker({ map, position: center });
        setMessage(
          'Intersection found. This preview is for verification only.',
        );
      } catch {
        unavailable();
      }
    }, 850);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [query]);
  return (
    <>
      <p role="status" className="text-xs text-slate-600">
        {message}
      </p>
      <div
        ref={host}
        hidden
        className="h-56 rounded-lg"
        aria-label="Google Maps intersection preview"
      />
    </>
  );
}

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
  if (disabled && !point) return null;
  return (
    <section className="mt-3 space-y-2 rounded-xl border border-slate-200 bg-slate-50 p-3">
      <label className="block text-xs font-semibold text-slate-700">
        Cross street for navigation
        <input
          value={point?.crossStreet ?? ''}
          disabled={disabled}
          maxLength={180}
          placeholder="Optional, e.g. Contra Costa Blvd"
          className="mt-1 w-full rounded-lg border bg-white px-3 py-2 text-sm font-normal"
          onChange={(event) => {
            const crossStreet = event.target.value;
            setEditing('');
            onChange(crossStreet.trim() ? { crossStreet } : null);
          }}
        />
      </label>
      {point && (
        <>
          <p className="break-words text-sm text-slate-700">
            {query ||
              'Enter the primary street above to locate the intersection.'}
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
          {query && !disabled && (
            <>
              {!valid && !picking && (
                <GoogleCheck key={key} address={address} />
              )}
              <button
                type="button"
                className="inline-flex items-center gap-1.5 rounded-lg border bg-white px-3 py-2 text-sm font-semibold text-blue-800"
                onClick={() => setEditing(picking ? '' : key)}
              >
                <MapPin size={15} />
                {picking
                  ? 'Close picker'
                  : valid
                    ? 'Adjust pin'
                    : 'Set meeting point'}
              </button>
              {picking && (
                <Suspense fallback={<p>Loading map…</p>}>
                  <MeetingPointMap
                    key={key}
                    initial={valid ? point : undefined}
                    onConfirm={(latitude, longitude) => {
                      onChange({
                        crossStreet: point.crossStreet.trim(),
                        latitude,
                        longitude,
                        addressKey: key,
                        source: 'manual',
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
