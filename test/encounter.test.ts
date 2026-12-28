import { Hl7Message, validateResource } from '@medplum/core';
import type { Encounter } from '@medplum/fhirtypes';
import { expect, test } from 'vitest';
import { mapEncounter } from '../src/mappers/encounter';
import { demoClinic } from '../src/partners/demo-clinic';
import { a01, a08, setField } from './messages';

// Calls the visit mapper directly, with no server. The IDs, such as AT-12, are in section 7 of SPEC.md.
// Any value that is not in the two samples is invented.

// Maps the A01 sample with one PV1 field changed
function mapWith(field: number, value: string): Encounter {
  return mapEncounter(Hl7Message.parse(setField(a01, 'PV1', field, value)), demoClinic);
}

test('the sample visit has every value from the PV1 line', () => {
  const visit = mapEncounter(Hl7Message.parse(a01), demoClinic);

  expect(visit).toEqual({
    resourceType: 'Encounter',
    identifier: [
      {
        type: { coding: [{ system: 'http://terminology.hl7.org/CodeSystem/v2-0203', code: 'VN' }] },
        system: 'https://example.org/fshdemo/visit-number',
        value: 'FSH-DEMO-VISIT-0001',
      },
    ],
    status: 'in-progress',
    class: {
      system: 'http://terminology.hl7.org/CodeSystem/v3-ActCode',
      code: 'IMP',
      display: 'inpatient encounter',
    },
    period: { start: '2026-11-10T09:00:00.000Z' },
    location: [{ location: { display: 'DEMOHOSP, NORTH, room 101, bed 1' }, status: 'active' }],
    participant: [
      {
        type: [
          {
            coding: [
              {
                system: 'http://terminology.hl7.org/CodeSystem/v3-ParticipationType',
                code: 'ATND',
                display: 'attender',
              },
            ],
          },
        ],
        individual: {
          type: 'Practitioner',
          identifier: { system: 'https://example.org/fshdemo/clinician-id', value: 'DEMO-CLINICIAN-01' },
          display: 'Morgan Example',
        },
      },
    ],
  });
  validateResource(visit); // throws if it is not valid FHIR
});

test('the sample update moves the visit to room 102', () => {
  const visit = mapEncounter(Hl7Message.parse(a08), demoClinic);

  expect(visit.location?.[0].location.display).toBe('DEMOHOSP, NORTH, room 102, bed 1');
});

test.each([
  ['20261112150000', '2026-11-12T15:00:00.000Z'],
  ['20261110', '2026-11-10'], // the admit date with no time stays a date
])('AT-12 a discharge at %s finishes the visit', (discharge, end) => {
  const visit = mapWith(45, discharge);

  expect(visit.status).toBe('finished');
  expect(visit.period).toEqual({ start: '2026-11-10T09:00:00.000Z', end });
  expect(visit.location?.[0].status).toBe('completed'); // the patient is no longer there
  validateResource(visit);
});

test.each([
  ['O', 'AMB', 'ambulatory'],
  ['E', 'EMER', 'emergency'],
  ['o', 'AMB', 'ambulatory'],
])('AT-14 the patient class "%s" becomes %s', (sent, code, display) => {
  expect(mapWith(2, sent).class).toMatchObject({ code, display });
});

test.each([
  'DEMO-CLINICIAN-01^Example^Morgan^^^^^^OTHER', // an issuer we don't know
  'DEMO-CLINICIAN-01^Example^Morgan', // no issuer
])('AT-19 the clinician is saved by name, without the ID: %s', (clinician) => {
  const individual = mapWith(7, clinician).participant?.[0].individual;

  expect(individual).toEqual({ type: 'Practitioner', display: 'Morgan Example' });
});

test('a clinician with an ID and no name is saved by ID', () => {
  const individual = mapWith(7, 'DEMO-CLINICIAN-01^^^^^^^^FSHDEMO').participant?.[0].individual;

  expect(individual).toEqual({
    type: 'Practitioner',
    identifier: { system: 'https://example.org/fshdemo/clinician-id', value: 'DEMO-CLINICIAN-01' },
  });
});

test.each(['', '""'])('a blank field, "%s", is left out', (blank) => {
  expect(mapWith(3, blank).location).toBeUndefined();
  expect(mapWith(7, blank).participant).toBeUndefined();
  expect(mapWith(44, blank).period).toBeUndefined();
  expect(mapWith(45, blank).status).toBe('in-progress');
});

test('a location with blank parts keeps the others', () => {
  expect(mapWith(3, 'NORTH').location?.[0].location.display).toBe('NORTH');
  expect(mapWith(3, '^101^^DEMOHOSP').location?.[0].location.display).toBe('DEMOHOSP, room 101');
});

test('a discharge with no admit time has only an end', () => {
  const noAdmitTime = setField(a01, 'PV1', 44, '');
  const visit = mapEncounter(Hl7Message.parse(setField(noAdmitTime, 'PV1', 45, '20261112150000')), demoClinic);

  expect(visit.period).toEqual({ end: '2026-11-12T15:00:00.000Z' });
});
