const assert = require('node:assert/strict');
const { load } = require('./pagination-harness.cjs');
const nav = load('lib/navigationPoint.ts');
const { jobLocation, missingLocations, mergeLocations } = load('lib/jobLocations.ts', {
  './navigationPoint': nav,
});
const project = { location: 'Main St', city: 'Oakland', latitude: 37, longitude: -122 };
const order = { assignmentAddress: 'Mission St', assignmentCity: 'San Francisco' };
assert.equal(jobLocation({}, project).lat, 37);
assert.equal(jobLocation(order, project).lat, null);
const pin = { crossStreet: '16th St', source: 'manual', latitude: 37.76, longitude: -122.42 };
pin.addressKey = nav.navigationKey({ ...order, navigationPoint: pin });
const saved = { ...order, latitude: 38, longitude: -121 };
const intersection = jobLocation({ ...saved, navigationPoint: pin }, project);
assert.equal(intersection.location, 'Mission St & 16th St');
assert.equal(intersection.lat, pin.latitude);
assert.equal(missingLocations([intersection, jobLocation(saved)]).length, 0);
const jobs = Array.from({ length: 11 }, (_, i) => ({
  id: String(i), name: 'Job ' + i, ...jobLocation(order),
  location: i % 2 ? ' mission  st ' : 'Mission St',
}));
const missing = missingLocations(jobs);
assert.equal(missing.length, 1);
const results = mergeLocations(jobs, [{ ...missing[0], lat: 37.7, lng: -122.4 }]);
assert.deepEqual(results.map(job => job.id), jobs.map(job => job.id));
assert.ok(results.every(job => job.lat === 37.7 && job.lng === -122.4));
assert.equal(missingLocations([...jobs, { ...jobs[0], city: 'Other' }]).length, 2);
assert.equal(missingLocations([{ ...jobs[0], lat: 0, lng: 0 }]).length, 1);
