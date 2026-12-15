import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { GeocodeJobsDto } from './geocode-jobs.dto';

it('accepts dashboard locations without status and validates supplied values', async () => {
  const job = { id: 'a', name: 'Job', location: 'Market St', city: 'SF', clientName: 'Client' };
  const check = (locations: unknown[]) =>
    validate(plainToInstance(GeocodeJobsDto, { locations }));
  expect(await check(Array(11).fill(job))).toEqual([]);
  expect(await check([{ ...job, status: 'confirmed' }])).toEqual([]);
  expect(await check([{ ...job, status: 42 }])).toHaveLength(1);
  expect(await check([{ ...job, location: undefined }])).toHaveLength(1);
});
