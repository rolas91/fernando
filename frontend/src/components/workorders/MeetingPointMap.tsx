import { useEffect, useRef, useState } from 'react';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { validCoordinates, type NavigationPoint } from '@/lib/navigationPoint';

type Coordinates = [number, number];

export default function MeetingPointMap({
  initial,
  onConfirm,
}: {
  initial?: NavigationPoint;
  onConfirm: (lat: number, lng: number) => void;
}) {
  const host = useRef<HTMLDivElement>(null);
  const mapRef = useRef<L.Map | null>(null);
  const [error, setError] = useState(false);
  const [pin, setPin] = useState<Coordinates | null>(() =>
    initial && validCoordinates(initial.latitude, initial.longitude)
      ? [initial.latitude!, initial.longitude!]
      : null,
  );
  const [lat, setLat] = useState(String(pin?.[0] ?? ''));
  const [lng, setLng] = useState(String(pin?.[1] ?? ''));
  const start = useRef(pin);
  useEffect(() => {
    if (!host.current) return;
    // The independent picker never receives Google's search result or viewport.
    const map = L.map(host.current, { scrollWheelZoom: false }).setView(
      start.current ?? [37.78, -122.22],
      start.current ? 18 : 10,
    );
    mapRef.current = map;
    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 19,
      attribution:
        '&copy; <a target="_blank" rel="noopener" href="https://www.openstreetmap.org/copyright">OpenStreetMap contributors</a>',
    })
      .on('tileerror', () => setError(true))
      .on('tileload', () => setError(false))
      .addTo(map);
    map.on('click', ({ latlng }) => {
      if (map.getZoom() < 16) {
        map.setView(latlng, Math.min(map.getZoom() + 3, 18));
        return;
      }
      const next: Coordinates = [
        +latlng.lat.toFixed(6),
        +latlng.wrap().lng.toFixed(6),
      ];
      setPin(next);
      setLat(String(next[0]));
      setLng(String(next[1]));
    });
    const resize = new ResizeObserver(() => map.invalidateSize());
    resize.observe(host.current);
    return () => {
      resize.disconnect();
      map.remove();
      mapRef.current = null;
    };
  }, []);
  useEffect(() => {
    if (!pin || !mapRef.current) return;
    const marker = L.circleMarker(pin, {
      radius: 9,
      color: '#fff',
      weight: 3,
      fillColor: '#be123c',
      fillOpacity: 1,
    }).addTo(mapRef.current);
    return () => {
      marker.remove();
    };
  }, [pin]);
  const usable =
    !!lat.trim() && !!lng.trim() && validCoordinates(Number(lat), Number(lng));
  return (
    <div className="space-y-2">
      <p className="text-xs text-slate-600">
        Click to zoom, then click at street level to place the meeting point.
        You can also enter your own GPS coordinates.
      </p>
      <div
        ref={host}
        aria-label="Meeting point map"
        className="relative z-0 h-72 rounded-lg border"
      />
      {error && (
        <p role="alert" className="text-xs text-amber-800">
          Map tiles unavailable. Enter verified GPS coordinates or retry later.
        </p>
      )}
      <div className="flex flex-wrap items-end gap-2">
        {(['Latitude', 'Longitude'] as const).map((label, i) => (
          <label key={label} className="min-w-24 flex-1 text-xs">
            {label}
            <input
              className="mt-1 w-full rounded border px-2 py-2 text-sm"
              type="number"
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
            const next: Coordinates = [Number(lat), Number(lng)];
            mapRef.current?.setView(next, 18);
            setPin(next);
          }}
        >
          Show pin
        </button>
      </div>
      <button
        type="button"
        disabled={!pin || !usable}
        onClick={() => pin && onConfirm(...pin)}
        className="rounded-lg bg-blue-700 px-4 py-2 text-sm font-semibold text-white disabled:opacity-40"
      >
        Confirm meeting point
      </button>
    </div>
  );
}
