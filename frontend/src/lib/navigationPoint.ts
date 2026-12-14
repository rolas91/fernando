export interface NavigationPoint {
  crossStreet: string;
  source?: 'manual' | 'google';
  latitude?: number;
  longitude?: number;
  addressKey?: string;
}

export interface NavigationAddress {
  assignmentAddress?: string;
  assignmentCity?: string;
  assignmentState?: string;
  assignmentZipCode?: string;
  assignmentCountry?: string;
  navigationPoint?: NavigationPoint | null;
}

export function navigationKey(address: NavigationAddress) {
  return JSON.stringify(
    [
      address.assignmentAddress,
      address.navigationPoint?.crossStreet,
      address.assignmentCity,
      address.assignmentState,
      address.assignmentZipCode,
      address.assignmentCountry?.trim() || 'USA',
    ].map((part) => part?.trim().toLowerCase() || ''),
  );
}

// Places may populate the first field with a complete formatted address.
function streetName(address: NavigationAddress) {
  return address.assignmentAddress
    ?.split(',')[0]
    .trim()
    .replace(/^\d+[a-z]?\s+/i, '');
}

export function intersectionQuery(address: NavigationAddress) {
  const street = streetName(address);
  const cross = address.navigationPoint?.crossStreet.trim();
  if (!street || !cross) return '';
  return [
    street + ' & ' + cross,
    address.assignmentCity?.trim() ||
      address.assignmentAddress?.split(',').slice(1).join(',').trim(),
    [address.assignmentState?.trim(), address.assignmentZipCode?.trim()]
      .filter(Boolean)
      .join(' '),
    address.assignmentCountry?.trim() || 'USA',
  ]
    .filter(Boolean)
    .join(', ');
}

export function validCoordinates(lat: unknown, lng: unknown) {
  return (
    typeof lat === 'number' &&
    typeof lng === 'number' &&
    Number.isFinite(lat) &&
    Number.isFinite(lng) &&
    Math.abs(lat) <= 90 &&
    Math.abs(lng) <= 180 &&
    (lat !== 0 || lng !== 0)
  );
}

export function confirmed(address: NavigationAddress) {
  const point = address.navigationPoint;
  return (
    !!intersectionQuery(address) &&
    (point?.source === 'manual' || point?.source === 'google') &&
    point.addressKey === navigationKey(address) &&
    validCoordinates(point.latitude, point.longitude)
  );
}

export function shiftNavigationAddress(shift: {
  address?: string;
  addressCity?: string;
  addressState?: string;
  addressZipCode?: string;
  addressCountry?: string;
  navigationPoint?: NavigationPoint | null;
}): NavigationAddress {
  return {
    assignmentAddress: shift.address,
    assignmentCity: shift.addressCity,
    assignmentState: shift.addressState,
    assignmentZipCode: shift.addressZipCode,
    assignmentCountry: shift.addressCountry,
    navigationPoint: shift.navigationPoint,
  };
}

export function checkNavigation(address: NavigationAddress) {
  if (address.navigationPoint && !confirmed(address))
    throw new Error(
      'Confirm the navigation pin for the current street and cross street before saving.',
    );
}

export function isIntersectionMatch(
  address: NavigationAddress,
  results: google.maps.GeocoderResult[],
) {
  if (results.length !== 1) return false;
  const result = results[0];
  if (result.partial_match || !result.types.includes('intersection'))
    return false;
  const normalize = (text: string) =>
    text.toLowerCase().replace(/[.,]/g, '').trim();
  const matches = (type: string, expected?: string) =>
    !expected?.trim() ||
    result.address_components.some(
      (c) =>
        c.types.includes(type) &&
        [c.short_name, c.long_name].some(
          (name) => normalize(name) === normalize(expected),
        ),
    );
  const normalizeStreet = (name: string) =>
    normalize(name)
      .replace(/\bstreet$/, 'st')
      .replace(/\bboulevard$/, 'blvd')
      .replace(/\bavenue$/, 'ave')
      .replace(/\broad$/, 'rd');
  const streets = result.address_components
    .filter(
      (c) => c.types.includes('intersection') || c.types.includes('route'),
    )
    .flatMap((c) => [c.long_name, c.short_name])
    .flatMap((name) => name.split(/\s+&\s+/))
    .map(normalizeStreet);
  return (
    [streetName(address), address.navigationPoint?.crossStreet].every(
      (name) => !!name && streets.includes(normalizeStreet(name)),
    ) &&
    matches('locality', address.assignmentCity) &&
    matches('administrative_area_level_1', address.assignmentState) &&
    matches('postal_code', address.assignmentZipCode?.split('-')[0])
  );
}

export function notificationLocation(
  shift: Parameters<typeof shiftNavigationAddress>[0] & {
    addressLatitude?: number | null;
    addressLongitude?: number | null;
    crossStreetLocationDetail?: string;
  },
  assignment: NavigationAddress,
) {
  const own = shift.navigationPoint || shift.address?.trim() ||
    shift.addressLatitude != null || shift.addressLongitude != null;
  const location = own ? shiftNavigationAddress(shift) : assignment;
  const street = location.assignmentAddress?.trim();
  const cross = location.navigationPoint?.crossStreet.trim();
  if (!street || !cross) return street || '';
  const intersection = [
    street + ' & ' + cross,
    location.assignmentCity?.trim(),
    location.assignmentState?.trim(),
    location.assignmentZipCode?.trim(),
  ].filter(Boolean).join(', ');
  return [intersection, shift.crossStreetLocationDetail?.trim()].filter(Boolean).join(' · ');
}
