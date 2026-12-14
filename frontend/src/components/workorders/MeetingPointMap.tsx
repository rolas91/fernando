import { useEffect, useRef, useState } from 'react';
import { loadGoogleMapsPlaces } from '@/lib/loadGoogleMapsPlaces';
import {
  confirmed,
  intersectionQuery,
  isIntersectionMatch,
  validCoordinates,
  type NavigationAddress,
} from '@/lib/navigationPoint';

type Pin = google.maps.LatLngLiteral & { source: 'manual' | 'google' };

export default function MeetingPointMap({
  address,
  onConfirm,
}: {
  address: NavigationAddress;
  onConfirm: (lat: number, lng: number, source: Pin['source']) => void;
}) {
  // The parent remounts this picker when either street or locality changes.
  const original = useRef(address).current;
  const host = useRef<HTMLDivElement>(null);
  const mapRef = useRef<google.maps.Map | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [message, setMessage] = useState('Loading Google Maps…');
  const [busy, setBusy] = useState(true);
  const [pin, setPin] = useState<Pin | null>(null);
  const [lat, setLat] = useState('');
  const [lng, setLng] = useState('');

  useEffect(() => {
    let active = true;
    const listeners: google.maps.MapsEventListener[] = [];
    const show = (next: Pin) => {
      setPin(next);
      setLat(String(next.lat));
      setLng(String(next.lng));
      setMessage('Drag the pin or click the map to adjust the location.');
    };
    async function load() {
      const key = import.meta.env.VITE_GOOGLE_MAPS_API_KEY?.trim();
      if (!key) throw new Error('Missing Maps key');
      await loadGoogleMapsPlaces(key);
      if (!active || !host.current) return;
      const saved = original.navigationPoint;
      let candidate: Pin | null = null;
      if (saved && confirmed(original)) {
        candidate = {
          lat: saved.latitude!,
          lng: saved.longitude!,
          source: saved.source!,
        };
      } else {
        setMessage('Finding intersection…');
        try {
          const { results } = await new google.maps.Geocoder().geocode({
            address: intersectionQuery(original),
          });
          if (!active) return;
          if (isIntersectionMatch(original, results)) {
            candidate = {
              ...results[0].geometry.location.toJSON(),
              source: 'google',
            };
          } else {
            setMessage(
              'No unique match. Check the address or place a pin manually.',
            );
          }
        } catch (error) {
          if (!active) return;
          setMessage(
            String(error).includes('ZERO_RESULTS')
              ? 'No intersection found. Check the address or place a pin manually.'
              : 'Search unavailable. Retry or place a pin manually.',
          );
        }
      }
      const map = new google.maps.Map(host.current, {
        center: candidate ?? { lat: 39.5, lng: -98.35 },
        zoom: candidate ? 18 : 4,
        streetViewControl: false,
        mapTypeControl: false,
      });
      mapRef.current = map;
      if (candidate) show(candidate);
      listeners.push(
        map.addListener('click', (event: google.maps.MapMouseEvent) => {
          if (!event.latLng) return;
          const zoom = map.getZoom() ?? 4;
          if (zoom < 16) {
            map.setCenter(event.latLng);
            map.setZoom(Math.min(18, zoom + 4));
            setMessage('Zoom to street level and click to place the pin.');
            return;
          }
          show({ ...event.latLng.toJSON(), source: 'manual' });
        }),
      );
    }
    const timer = window.setTimeout(() => {
      load()
        .catch(() => {
          if (active)
            setMessage(
              'Google Maps unavailable. Retry or enter verified GPS coordinates.',
            );
        })
        .finally(() => {
          if (active) setBusy(false);
        });
    }, 0);
    return () => {
      active = false;
      window.clearTimeout(timer);
      listeners.forEach((listener) => listener.remove());
      mapRef.current = null;
    };
  }, [original, attempt]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !pin) return;
    const marker = new google.maps.Marker({
      map,
      position: pin,
      draggable: true,
    });
    const drag = marker.addListener('dragend', () => {
      const position = marker.getPosition()?.toJSON();
      if (!position) return;
      setLat(String(position.lat));
      setLng(String(position.lng));
      setPin({ ...position, source: 'manual' });
    });
    return () => {
      drag.remove();
      marker.setMap(null);
    };
  }, [pin]);

  const usable =
    !busy &&
    !!lat.trim() &&
    !!lng.trim() &&
    validCoordinates(Number(lat), Number(lng));
  return (
    <div className="space-y-2">
      <p role="status" className="text-xs text-slate-600">
        {message}
      </p>
      <div
        key={attempt}
        ref={host}
        aria-label="Google Maps meeting point"
        className="relative z-0 h-72 rounded-lg border"
      />
      {!busy && !pin && (
        <button
          type="button"
          className="text-sm text-blue-800"
          onClick={() => {
            setBusy(true);
            setMessage('Loading Google Maps…');
            setAttempt((value) => value + 1);
          }}
        >
          Retry search
        </button>
      )}
      <div className="flex flex-wrap items-end gap-2">
        {(['Latitude', 'Longitude'] as const).map((label, i) => (
          <label key={label} className="min-w-24 flex-1 text-xs">
            {label}
            <input
              className="mt-1 w-full rounded border px-2 py-2 text-sm"
              type="number"
              disabled={busy}
              step="any"
              value={i ? lng : lat}
              onChange={(e) => {
                setPin(null);
                (i ? setLng : setLat)(e.target.value);
              }}
            />
          </label>
        ))}
        <button
          type="button"
          className="rounded border bg-white px-3 py-2 text-xs disabled:opacity-50"
          disabled={!usable}
          onClick={() => {
            const next = { lat: Number(lat), lng: Number(lng) };
            mapRef.current?.setCenter(next);
            mapRef.current?.setZoom(18);
            if (!pin) setPin({ ...next, source: 'manual' });
          }}
        >
          Show pin
        </button>
      </div>
      {pin && (
        <button
          type="button"
          className="mr-2 rounded-lg border bg-white px-4 py-2 text-sm"
          onClick={() => {
            mapRef.current?.setCenter(pin);
            mapRef.current?.setZoom(20);
            setMessage(
              'Drag the pin or click the exact corner, then confirm the location.',
            );
          }}
        >
          Adjust Pin
        </button>
      )}
      <button
        type="button"
        disabled={!pin || !usable}
        onClick={() => pin && onConfirm(pin.lat, pin.lng, pin.source)}
        className="rounded-lg bg-blue-700 px-4 py-2 text-sm font-semibold text-white disabled:opacity-40"
      >
        Confirm Location
      </button>
    </div>
  );
}
