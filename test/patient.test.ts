import { Hl7Message, validateResource } from '@medplum/core';
import type { Patient } from '@medplum/fhirtypes';
import { expect, test } from 'vitest';
import { mapPatient } from '../src/mappers/patient';
import { demoClinic } from '../src/partners/demo-clinic';
import type { PartnerConfig } from '../src/partners/types';
import { a01, setField } from './messages';

// Calls the patient mapper directly, with no server. The IDs, such as AT-13, are in section 7 of SPEC.md.
// Any value that is not in the sample is invented.

// Maps the A01 sample with one PID field changed
function mapWith(field: number, value: string, partner: PartnerConfig = demoClinic): Patient {
  return mapPatient(Hl7Message.parse(setField(a01, 'PID', field, value)), partner);
}

test('the sample patient has every value from the PID line', () => {
  const patient = mapPatient(Hl7Message.parse(a01), demoClinic);

  expect(patient).toEqual({
    resourceType: 'Patient',
    identifier: [
      {
        type: { coding: [{ system: 'http://terminology.hl7.org/CodeSystem/v2-0203', code: 'MR' }] },
        system: 'https://example.org/fshdemo/patient-id',
        value: 'FSH-DEMO-PAT-0001',
      },
    ],
    name: [{ family: 'Sampleton', given: ['Alex', 'J'] }],
    birthDate: '1985-05-20',
    gender: 'unknown',
    address: [
      {
        use: 'home',
        line: ['100 Example Ave'],
        city: 'Testville',
        state: 'IL',
        postalCode: '60601',
        country: 'USA',
      },
    ],
    telecom: [{ system: 'phone', value: '+1 202 5550101', use: 'home' }],
  });
  validateResource(patient); // throws if it is not valid FHIR
});

test.each([
  ['M', 'male'],
  ['F', 'female'],
  ['f', 'female'],
  ['O', 'other'],
  ['A', 'other'], // ambiguous
  ['N', 'other'], // not applicable
  ['U', 'unknown'],
  ['ZZ', 'unknown'], // not on the list
  ['', undefined],
])('AT-13 the gender code "%s" becomes %s', (code, gender) => {
  expect(mapWith(8, code).gender).toBe(gender);
});

test("AT-33 a clinic's own gender list replaces the default", () => {
  const clinic: PartnerConfig = { ...demoClinic, genderCodes: new Map([['1', 'male']]) };

  expect(mapWith(8, '1', clinic).gender).toBe('male');
  expect(mapWith(8, 'M', clinic).gender).toBe('unknown');
});

test('AT-15 only the known MR number is used when there are several IDs', () => {
  const ids = ['111^^^FSHDEMO^SS', '222^^^OTHER^MR', '333^^^FSHDEMO^MR'];

  const patient = mapWith(3, ids.join('~')); // ~ separates several values in one field

  expect(patient.identifier?.map((identifier) => identifier.value)).toEqual(['333']);
});

test('a birth date with a time zone stays on the same day', () => {
  // In UTC this is already May 21
  expect(mapWith(7, '198505202330-0600').birthDate).toBe('1985-05-20');
});

test.each(['', '""'])('a blank field, "%s", is left out', (blank) => {
  expect(mapWith(5, blank).name).toBeUndefined();
  expect(mapWith(7, blank).birthDate).toBeUndefined();
  expect(mapWith(11, blank).address).toBeUndefined();
  expect(mapWith(13, blank).telecom).toBeUndefined();
});

test('an address or phone with only its kind is left out', () => {
  expect(mapWith(11, '^^^^^^H').address).toBeUndefined();
  expect(mapWith(13, '^PRN^PH').telecom).toBeUndefined();
});

test('a field with blank parts keeps the others', () => {
  expect(mapWith(5, 'Sampleton').name).toEqual([{ family: 'Sampleton' }]);
  expect(mapWith(5, '^Alex').name).toEqual([{ given: ['Alex'] }]);
  expect(mapWith(11, '^Apt 2^^IL').address).toEqual([{ line: ['Apt 2'], state: 'IL' }]);
  expect(mapWith(13, '^WPN^PH^^^^5550101').telecom).toEqual([{ system: 'phone', value: '5550101' }]); // a work phone
});

test.each([
  ['100 Example Ave', { line: ['100 Example Ave'] }],
  ['^^Testville', { city: 'Testville' }],
  ['^^^IL', { state: 'IL' }],
  ['^^^^60601', { postalCode: '60601' }],
  ['^^^^^USA', { country: 'USA' }],
])('an address with only one part, "%s", is saved', (value, address) => {
  expect(mapWith(11, value).address).toEqual([address]);
});
