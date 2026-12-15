import { confirmed, validCoordinates } from './navigationPoint';
import type { WorkOrder, Project } from './types';

export type JobLocation = {
  id: string;
  name: string;
  location: string;
  city: string;
  clientName: string;
  lat: number | null;
  lng: number | null;
};

export function jobLocation(wo: WorkOrder, project?: Project) {
  const pin = confirmed(wo) ? wo.navigationPoint : null;
  const street = wo.assignmentAddress?.trim();
  const coords = pin ?? (validCoordinates(wo.latitude, wo.longitude)
    ? wo
    : !street && !wo.assignmentCity?.trim() ? project : undefined);
  return {
    location: pin ? street + ' & ' + pin.crossStreet : street || project?.location || '',
    city: wo.assignmentCity || project?.city || '',
    lat: coords?.latitude ?? null,
    lng: coords?.longitude ?? null,
  };
}

export const located = (job: JobLocation) => validCoordinates(job.lat, job.lng);

export function addressKey(job: JobLocation) {
  return JSON.stringify([job.location, job.city].map(
    part => part.trim().toLowerCase().replace(/\s+/g, ' '),
  ));
}

export function missingLocations(jobs: JobLocation[]) {
  const unique = new Map<string, JobLocation>();
  for (const job of jobs) {
    if (!located(job) && (job.location || job.city)) unique.set(addressKey(job), job);
  }
  return [...unique.values()];
}

export function mergeLocations(jobs: JobLocation[], resolved: JobLocation[]) {
  const byAddress = new Map(resolved.filter(located).map(job => [addressKey(job), job]));
  return jobs.map(job => {
    if (located(job)) return job;
    const found = byAddress.get(addressKey(job));
    return found ? { ...job, lat: found.lat, lng: found.lng } : job;
  });
}
