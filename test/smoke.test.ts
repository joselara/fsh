import type { Patient } from '@medplum/fhirtypes';
import { MockClient } from '@medplum/mock';
import { expect, test } from 'vitest';

test('saving the same patient twice leaves one patient', async () => {
  const medplum = new MockClient();
  const patient: Patient = {
    resourceType: 'Patient',
    identifier: [{ system: 'https://example.org/patient-id', value: 'SMOKE-TEST-1' }],
  };
  const sameIdentifier = 'identifier=https://example.org/patient-id|SMOKE-TEST-1';

  // Awaiting each save covers a replay, where the second message arrives after the first is saved.
  // It does not cover a race: two saves at the same moment can both find no patient and both create one.
  await medplum.upsertResource(patient, sameIdentifier);
  await medplum.upsertResource(patient, sameIdentifier);

  const saved = await medplum.searchResources('Patient', sameIdentifier);
  expect(saved).toHaveLength(1);
});
