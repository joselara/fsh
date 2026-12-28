import { Hl7Message, validateResource } from '@medplum/core';
import type { Coverage } from '@medplum/fhirtypes';
import { expect, test } from 'vitest';
import { mapCoverages } from '../src/mappers/coverage';
import { demoClinic } from '../src/partners/demo-clinic';
import { a01, a08, setField } from './messages';

// Calls the insurance mapper directly, with no server.
// Any value that is not in the two samples is invented.

// Maps a message, and checks that each result is valid FHIR once it has a patient
function mapInsurance(message: string): Omit<Coverage, 'beneficiary'>[] {
  const coverages = mapCoverages(Hl7Message.parse(message), demoClinic);
  for (const coverage of coverages) {
    // The bot adds the real patient. validateResource throws if it is not valid FHIR.
    validateResource({ ...coverage, beneficiary: { reference: 'Patient/123' } });
  }
  return coverages;
}

test.each([
  ['admit', a01],
  ['update', a08],
])('the sample %s has every value from the IN1 line', (_name, message) => {
  expect(mapInsurance(message)).toEqual([
    {
      resourceType: 'Coverage',
      identifier: [{ system: 'https://example.org/fshdemo/policy-number', value: 'FSH-DEMO-POLICY-0001' }],
      status: 'active',
      payor: [
        {
          type: 'Organization',
          identifier: { system: 'https://example.org/fshdemo/payer-id', value: 'DEMO-PAYER-01' },
          display: 'Example Health Plan',
        },
      ],
      class: [
        {
          type: { coding: [{ system: 'http://terminology.hl7.org/CodeSystem/coverage-class', code: 'plan' }] },
          value: 'DEMO-PLAN-01',
        },
      ],
    },
  ]);
});

test('two insurance lines become two records, in the same order', () => {
  const secondLine = `IN1|2|PLAN-02|PAYER-02|Second Health Plan${'|'.repeat(32)}POLICY-0002`; // IN1-36 is the policy
  const [first, second] = mapInsurance(`${a01}\n${secondLine}`);

  expect(first.identifier?.[0].value).toBe('FSH-DEMO-POLICY-0001');
  expect(second.identifier?.[0].value).toBe('POLICY-0002');
  expect(second.payor[0]).toMatchObject({ identifier: { value: 'PAYER-02' }, display: 'Second Health Plan' });
  expect(second.class?.[0].value).toBe('PLAN-02');
});

test('a message with no insurance line gives an empty list', () => {
  const withoutInsurance = a01.replace(/\nIN1.*/, '');

  expect(mapInsurance(withoutInsurance)).toEqual([]);
});

test.each(['', '""'])('a blank plan ID or company name, "%s", is left out', (blank) => {
  const [withoutPlan] = mapInsurance(setField(a01, 'IN1', 2, blank));
  const [withoutName] = mapInsurance(setField(a01, 'IN1', 4, blank));

  expect(withoutPlan.class).toBeUndefined();
  expect(withoutName.payor[0].display).toBeUndefined();
  expect(withoutName.payor[0].identifier?.value).toBe('DEMO-PAYER-01'); // the ID is still there
});
