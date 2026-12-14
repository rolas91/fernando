import {
  confirmedPoint,
  mobileDestination,
  prepareShiftPoints,
  shiftPoint,
} from './navigation-point';
import { WorkOrderShiftsWriteService } from '../services/work-order-shifts-write.service';

const point = {
  latitude: 37.9462,
  longitude: -122.0651,
  source: 'manual',
  crossStreet: 'Contra Costa Blvd',
  addressKey: JSON.stringify([
    'putnam blvd',
    'contra costa blvd',
    'pleasant hill',
    'ca',
    '94523',
    'usa',
  ]),
};
const assignment = {
  assignmentAddress: 'Putnam Blvd',
  assignmentCity: 'Pleasant Hill',
  assignmentState: 'CA',
  assignmentZipCode: '94523',
  navigationPoint: point,
  latitude: 1,
  longitude: 2,
};
const shift = {
  id: 'shift',
  date: '2026-12-11',
  address: 'Putnam Blvd',
  addressCity: 'Pleasant Hill',
  addressState: 'CA',
  addressZipCode: '94523',
  navigationPoint: point,
};
const intersection = 'Putnam Blvd & Contra Costa Blvd, Pleasant Hill, CA, 94523';
const coords = { latitude: point.latitude, longitude: point.longitude };

describe('cross street navigation', () => {
  it('routes a confirmed Google intersection to Google Maps', () => {
    const navigationPoint = { ...point, source: 'google' };
    expect(mobileDestination({ ...shift, navigationPoint }, assignment))
      .toMatchObject({ ...coords, googleMapsOnly: true });
    expect(() => shiftPoint({ ...shift, navigationPoint, address: 'Changed' })).toThrow();
  });

  it('uses the confirmed shift even when the assignment and ordinary geocode differ', () => {
    const job = {
      ...assignment,
      navigationPoint: { ...point, latitude: 37.7 },
    };
    expect(
      mobileDestination(
        { ...shift, addressLatitude: 5, addressLongitude: 6 },
        job,
      ),
    ).toEqual({ ...coords, address: intersection, crossStreetLocationDetail: '' });
    expect(
      mobileDestination({ crossStreetLocationDetail: 'North gate' }, job),
    ).toEqual({
      latitude: 37.7,
      longitude: point.longitude,
      address: intersection,
      crossStreetLocationDetail: 'North gate',
    });
  });
  it('does not override a separate location or change legacy fallbacks', () => {
    expect(
      mobileDestination(
        { addressLatitude: 3, addressLongitude: 4 },
        assignment,
      ),
    ).toEqual({ latitude: 3, longitude: 4 });
    expect(mobileDestination({ address: 'Other street' }, assignment)).toEqual({
      latitude: 1,
      longitude: 2,
    });
    expect(
      mobileDestination(
        { crossStreetLocationDetail: 'North gate' },
        {},
        coords,
      ),
    ).toEqual(coords);
    expect(mobileDestination({}, {})).toEqual({
      latitude: undefined,
      longitude: undefined,
    });
  });
  it.each([
    'assignmentAddress',
    'assignmentCity',
    'assignmentState',
    'assignmentZipCode',
    'assignmentCountry',
  ])('rejects stale %s', (field) => {
    expect(() =>
      confirmedPoint({ ...assignment, [field]: 'different' }),
    ).toThrow('Confirm');
  });
  it.each([
    { latitude: 91 },
    { longitude: 181 },
    { latitude: 0, longitude: 0 },
    { latitude: null },
    { latitude: '37' },
    { source: 'unknown' },
    { crossStreet: 'Other St' },
    { addressKey: '' },
  ])('rejects unconfirmed or invalid point %j', (change) => {
    expect(() =>
      shiftPoint({ ...shift, navigationPoint: { ...point, ...change } }),
    ).toThrow('Confirm');
  });
  it('keeps a point omitted by an older editor and honors explicit removal', () => {
    const next = { ...shift, navigationPoint: undefined };
    prepareShiftPoints([next], [shift]);
    expect(next.navigationPoint).toEqual(point);
    const cleared = { ...shift, navigationPoint: null };
    prepareShiftPoints([cleared], [shift]);
    expect(cleared.navigationPoint).toBeNull();
    expect(() =>
      prepareShiftPoints([{ ...next, address: 'New location' }], [shift]),
    ).toThrow('Confirm');
  });
  it('retains a confirmed pin when converting shift data to relational rows', () => {
    const rows = WorkOrderShiftsWriteService.fromJson('wo', [
      { ...shift, startTime: '08:00', endTime: '17:00', roles: [] },
    ]);
    expect(rows[0].navigationPoint).toEqual(point);
  });
});
