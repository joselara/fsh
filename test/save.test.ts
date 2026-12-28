import { Hl7Message } from '@medplum/core';
import type { Coverage, Encounter, Patient } from '@medplum/fhirtypes';
import { MockClient } from '@medplum/mock';
import { beforeEach, expect, test } from 'vitest';
import { mapCoverages } from '../src/mappers/coverage';
import { mapEncounter } from '../src/mappers/encounter';
import { mapPatient } from '../src/mappers/patient';
import { demoClinic } from '../src/partners/demo-clinic';
import { save } from '../src/save';
import type { SaveResult } from '../src/save';
import { a01, a08, setField } from './messages';

// Saves patients, visits, and insurance on Medplum's fake server. The IDs, such as AT-8, are in section 7 of SPEC.md.
// Any value that is not in the two samples is invented.

const patientIdSystem = 'https://example.org/fshdemo/patient-id';
const messageTimeUrl = 'https://example.org/fhir/StructureDefinition/message-time';

let medplum: MockClient;

beforeEach(() => {
  medplum = new MockClient({ seedDefaultData: false }); // starts empty
});

// Maps the patient in a message and saves it
function savePatient(text: string): Promise<SaveResult> {
  const message = Hl7Message.parse(text);
  return save(medplum, message, mapPatient(message, demoClinic));
}

// Maps the visit in a message, saves it, and returns every visit on the server
async function saveVisit(text: string): Promise<Encounter[]> {
  const message = Hl7Message.parse(text);
  await save(medplum, message, mapEncounter(message, demoClinic));
  return medplum.searchResources('Encounter');
}

// Maps the insurance in a message, saves it for one patient, and returns every insurance record on the server
async function saveInsurance(text: string, patient: string): Promise<Coverage[]> {
  const message = Hl7Message.parse(text);
  for (const coverage of mapCoverages(message, demoClinic)) {
    await save(medplum, message, { ...coverage, beneficiary: { reference: patient } });
  }
  return medplum.searchResources('Coverage');
}

// Returns every patient on the server
function savedPatients(): Promise<Patient[]> {
  return medplum.searchResources('Patient');
}

test('a new patient is created, and says which message it came from', async () => {
  const result = await savePatient(a01);

  const [patient] = await savedPatients();
  expect(result).toEqual({ reference: `Patient/${patient.id}`, skipped: false });
  expect(patient.name).toEqual([{ family: 'Sampleton', given: ['Alex', 'J'] }]);
  expect(patient.meta?.source).toBe('https://example.org/hl7v2/DEMOEHR/DEMOCLINIC/FSH-DEMO-MSG-0001');
  expect(patient.extension).toEqual([{ url: messageTimeUrl, valueDateTime: '2026-11-10T09:00:00.000Z' }]);
});

test('a replay leaves one patient, and is not skipped', async () => {
  const first = await savePatient(a01);
  const second = await savePatient(a01);

  expect(second).toEqual(first);
  expect(await savedPatients()).toHaveLength(1);
});

test('a newer message updates the same patient', async () => {
  await savePatient(a01);
  await savePatient(a08);

  const patients = await savedPatients();
  expect(patients).toHaveLength(1);
  expect(patients[0].address?.[0].line).toEqual(['200 Example Blvd']);
  // The source is replaced too, so it always names the last message
  expect(patients[0].meta?.source).toBe('https://example.org/hl7v2/DEMOEHR/DEMOCLINIC/FSH-DEMO-MSG-0002');
  expect(patients[0].extension).toEqual([{ url: messageTimeUrl, valueDateTime: '2026-11-11T10:00:00.000Z' }]);
});

test('a late message is skipped and changes nothing', async () => {
  const { reference } = await savePatient(a08);
  const before = await savedPatients();

  expect(await savePatient(a01)).toEqual({ reference, skipped: true });
  expect(await savedPatients()).toEqual(before);
});

test('AT-8 an update keeps what staff added, and a blank field keeps the saved value', async () => {
  await savePatient(a01);
  const [patient] = await savedPatients();
  const staffId = { system: 'https://example.org/staff', value: 'STAFF-1' };
  const staffExtension = { url: 'https://example.org/staff-note', valueString: 'note' };
  const staffTag = { system: 'https://example.org/tags', code: 'reviewed' };
  await medplum.updateResource<Patient>({
    ...patient,
    language: 'es',
    identifier: [...(patient.identifier ?? []), staffId],
    extension: [...(patient.extension ?? []), staffExtension],
    meta: { ...patient.meta, tag: [staffTag] },
  });

  await savePatient(setField(a08, 'PID', 11, '')); // no address

  const [updated] = await savedPatients();
  expect(updated.telecom?.[0].value).toBe('+1 202 5550102'); // the A08 was saved
  expect(updated.address?.[0].line).toEqual(['100 Example Ave']); // still the A01 address
  expect(updated.language).toBe('es');
  expect(updated.identifier).toContainEqual(staffId);
  expect(updated.extension).toContainEqual(staffExtension);
  expect(updated.meta?.tag).toEqual([staffTag]);
});

test('AT-10 the same number from another issuer is another patient', async () => {
  const other = await medplum.createResource<Patient>({
    resourceType: 'Patient',
    identifier: [{ system: 'https://example.org/other-clinic', value: 'FSH-DEMO-PAT-0001' }],
  });

  await savePatient(a01);

  expect(await savedPatients()).toHaveLength(2);
  expect(await medplum.readResource('Patient', other.id)).toEqual(other);
});

test('AT-18 a comma in a patient ID does not match another patient', async () => {
  await savePatient(setField(a01, 'PID', 3, '1^^^FSHDEMO^MR'));
  await savePatient(setField(a01, 'PID', 3, '1,2^^^FSHDEMO^MR'));

  const ids = (await savedPatients()).map((patient) => patient.identifier?.[0].value);
  expect(ids.sort()).toEqual(['1', '1,2']);
});

test('AT-34 a patient that staff created, with no message time, is updated', async () => {
  await medplum.createResource<Patient>({
    resourceType: 'Patient',
    identifier: [{ system: patientIdSystem, value: 'FSH-DEMO-PAT-0001' }],
    language: 'es',
  });

  expect((await savePatient(a01)).skipped).toBe(false);

  const patients = await savedPatients();
  expect(patients).toHaveLength(1);
  expect(patients[0].birthDate).toBe('1985-05-20');
  expect(patients[0].language).toBe('es');
});

test('a slash or a space in the message ID does not break the source URL', async () => {
  await savePatient(setField(a01, 'MSH', 10, 'MSG/1 A'));

  const [patient] = await savedPatients();
  expect(patient.meta?.source).toBe('https://example.org/hl7v2/DEMOEHR/DEMOCLINIC/MSG%2F1%20A');
});

test('AT-35 a discharge with a blank admit time keeps the saved admit time', async () => {
  await saveVisit(a01);
  const noAdmitTime = setField(a08, 'PV1', 44, '');

  const visits = await saveVisit(setField(noAdmitTime, 'PV1', 45, '20261112150000'));

  expect(visits).toHaveLength(1);
  expect(visits[0].status).toBe('finished');
  expect(visits[0].period).toEqual({ start: '2026-11-10T09:00:00.000Z', end: '2026-11-12T15:00:00.000Z' });
});

// The A08 sample has a blank discharge time and a new room, 102
test.each(['20261110090000', ''])('AT-37 a finished visit stays finished, with admit time "%s"', async (admitTime) => {
  await saveVisit(setField(a01, 'PV1', 45, '20261110150000'));

  const visits = await saveVisit(setField(a08, 'PV1', 44, admitTime));

  expect(visits).toHaveLength(1);
  expect(visits[0].status).toBe('finished');
  expect(visits[0].period).toEqual({ start: '2026-11-10T09:00:00.000Z', end: '2026-11-10T15:00:00.000Z' });
  expect(visits[0].location).toEqual([
    { location: { display: 'DEMOHOSP, NORTH, room 102, bed 1' }, status: 'completed' },
  ]);
});

test('AT-37 a discharge with a blank location completes the saved room', async () => {
  await saveVisit(a01);
  const noLocation = setField(a08, 'PV1', 3, '');

  const visits = await saveVisit(setField(noLocation, 'PV1', 45, '20261112150000'));

  expect(visits[0].status).toBe('finished');
  expect(visits[0].location).toEqual([
    { location: { display: 'DEMOHOSP, NORTH, room 101, bed 1' }, status: 'completed' },
  ]);
});

test('a discharge with no location, sent or saved, adds no location', async () => {
  await saveVisit(setField(a01, 'PV1', 3, ''));
  const noLocation = setField(a08, 'PV1', 3, '');

  const visits = await saveVisit(setField(noLocation, 'PV1', 45, '20261112150000'));

  expect(visits[0].status).toBe('finished');
  expect(visits[0]).not.toHaveProperty('location');
});

test('corrected admit and discharge times replace the saved ones on a finished visit', async () => {
  await saveVisit(setField(a01, 'PV1', 45, '20261110150000'));

  const newAdmitTime = setField(a08, 'PV1', 44, '20261110083000');

  const visits = await saveVisit(setField(newAdmitTime, 'PV1', 45, '20261110160000'));

  expect(visits[0].period).toEqual({ start: '2026-11-10T08:30:00.000Z', end: '2026-11-10T16:00:00.000Z' });
});

test('a corrected admit time replaces the saved one', async () => {
  await saveVisit(a01);

  const visits = await saveVisit(setField(a08, 'PV1', 44, '20261110083000'));

  expect(visits[0].status).toBe('in-progress');
  expect(visits[0].period).toEqual({ start: '2026-11-10T08:30:00.000Z' });
});

test('a visit that never had an admit time can be updated and discharged', async () => {
  await saveVisit(setField(a01, 'PV1', 44, ''));
  const noAdmitTime = setField(a08, 'PV1', 44, '');

  const [updated] = await saveVisit(noAdmitTime);
  expect(updated.period).toBeUndefined();

  const [discharged] = await saveVisit(setField(noAdmitTime, 'PV1', 45, '20261112150000'));
  expect(discharged.period).toEqual({ end: '2026-11-12T15:00:00.000Z' });
});

test('a replay and an update leave one insurance record', async () => {
  const [first] = await saveInsurance(a01, 'Patient/1');
  await saveInsurance(a01, 'Patient/1');
  const coverages = await saveInsurance(setField(a08, 'IN1', 4, 'New Name Health Plan'), 'Patient/1');

  expect(coverages).toHaveLength(1);
  expect(coverages[0].id).toBe(first.id);
  expect(coverages[0].beneficiary).toEqual({ reference: 'Patient/1' });
  expect(coverages[0].payor[0].display).toBe('New Name Health Plan');
});

test('two patients on one policy number get one insurance record each, even after a replay', async () => {
  await saveInsurance(a01, 'Patient/1');
  await saveInsurance(a01, 'Patient/2');
  await saveInsurance(a01, 'Patient/1');
  const coverages = await saveInsurance(a01, 'Patient/2');

  const patients = coverages.map((coverage) => coverage.beneficiary.reference);
  expect(patients.sort()).toEqual(['Patient/1', 'Patient/2']);
});

test('one patient with two policy numbers has two insurance records', async () => {
  await saveInsurance(a01, 'Patient/1');
  const coverages = await saveInsurance(setField(a01, 'IN1', 36, 'POLICY-0002'), 'Patient/1');

  const policyNumbers = coverages.map((coverage) => coverage.identifier?.[0].value);
  expect(policyNumbers.sort()).toEqual(['FSH-DEMO-POLICY-0001', 'POLICY-0002']);
});
