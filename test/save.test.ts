import { Hl7Message } from '@medplum/core';
import type { Patient } from '@medplum/fhirtypes';
import { MockClient } from '@medplum/mock';
import { beforeEach, expect, test } from 'vitest';
import { mapPatient } from '../src/mappers/patient';
import { demoClinic } from '../src/partners/demo-clinic';
import { save } from '../src/save';
import type { SaveResult } from '../src/save';
import { a01, a08, setField } from './messages';

// Saves patients on Medplum's fake server. The IDs, such as AT-8, are in section 7 of spec.md.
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
