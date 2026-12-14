import { BadRequestException } from '@nestjs/common';

export interface NavigationPoint {
  crossStreet: string;
  addressKey: string;
  latitude: number;
  longitude: number;
  source: 'manual' | 'google';
}

type Location = {
  assignmentAddress?: unknown;
  assignmentCity?: unknown;
  assignmentState?: unknown;
  assignmentZipCode?: unknown;
  assignmentCountry?: unknown;
  navigationPoint?: unknown;
};
const clean = (value: unknown) =>
  typeof value === 'string' ? value.trim().toLowerCase() : '';

export function confirmedPoint(location: Location): NavigationPoint | null {
  const value = location.navigationPoint;
  if (value == null) return null;
  const { crossStreet, latitude, longitude, addressKey, source } =
    value as NavigationPoint;
  const fields = [
    location.assignmentAddress,
    crossStreet,
    location.assignmentCity,
    location.assignmentState,
    location.assignmentZipCode,
    clean(location.assignmentCountry) || 'usa',
  ].map(clean);
  if (
    (source !== 'manual' && source !== 'google') ||
    !fields[0] ||
    !fields[1] ||
    fields[1].length > 180 ||
    JSON.stringify(fields) !== addressKey ||
    typeof latitude !== 'number' ||
    !Number.isFinite(latitude) ||
    Math.abs(latitude) > 90 ||
    typeof longitude !== 'number' ||
    !Number.isFinite(longitude) ||
    Math.abs(longitude) > 180 ||
    (latitude === 0 && longitude === 0)
  ) {
    throw new BadRequestException(
      'Confirm the navigation pin for the current street and cross street before saving.',
    );
  }
  return {
    crossStreet: crossStreet.trim(),
    addressKey,
    latitude,
    longitude,
    source,
  };
}

export function shiftPoint(row: Record<string, unknown>) {
  return confirmedPoint({
    assignmentAddress: row.address,
    assignmentCity: row.addressCity,
    assignmentState: row.addressState,
    assignmentZipCode: row.addressZipCode,
    assignmentCountry: row.addressCountry,
    navigationPoint: row.navigationPoint,
  });
}

export function prepareShiftPoints(
  rows: Record<string, unknown>[],
  previous: Record<string, unknown>[] = [],
) {
  const byId = new Map(previous.map((row) => [row.id, row.navigationPoint]));
  for (const row of rows) {
    // Older clients omit the field. Only an explicit null clears a saved point.
    if (row.navigationPoint === undefined && byId.get(row.id))
      row.navigationPoint = byId.get(row.id);
    if (row.navigationPoint != null) row.navigationPoint = shiftPoint(row);
  }
}

export function mobileDestination(
  shift: Record<string, unknown>,
  assignment: Location & {
    latitude?: number | null;
    longitude?: number | null;
  },
  project?: { latitude?: number | null; longitude?: number | null } | null,
) {
  const ownPoint = shiftPoint(shift);
  const point =
    ownPoint ??
    (!clean(shift.address) &&
    shift.addressLatitude == null &&
    shift.addressLongitude == null
      ? confirmedPoint(assignment)
      : null);
  if (point) {
    const [street, city, state, zip] = (ownPoint
      ? [shift.address, shift.addressCity, shift.addressState, shift.addressZipCode]
      : [assignment.assignmentAddress, assignment.assignmentCity, assignment.assignmentState, assignment.assignmentZipCode]
    ).map(value => typeof value === 'string' ? value.trim() : '');
    return {
      address: [street + ' & ' + point.crossStreet, city, state, zip]
        .filter(Boolean)
        .join(', '),
      ...(point.source === 'google' ? { googleMapsOnly: true } : {}),
      latitude: point.latitude,
      longitude: point.longitude,
      crossStreetLocationDetail: typeof shift.crossStreetLocationDetail === 'string'
        ? shift.crossStreetLocationDetail.trim()
        : '',
    };
  }
  return {
    latitude:
      typeof shift.addressLatitude === 'number'
        ? shift.addressLatitude
        : (assignment.latitude ?? project?.latitude ?? undefined),
    longitude:
      typeof shift.addressLongitude === 'number'
        ? shift.addressLongitude
        : (assignment.longitude ?? project?.longitude ?? undefined),
  };
}
