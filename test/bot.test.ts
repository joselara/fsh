import { Hl7Message, validateResource } from '@medplum/core';
import type { BotEvent } from '@medplum/core';
import type { Coverage, Encounter, Patient } from '@medplum/fhirtypes';
import { MockClient } from '@medplum/mock';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { handler } from '../src/bot';
import { a01, a08, setField } from './messages';

// Sends whole messages through the bot. The IDs, such as AT-20, are in section 7 of SPEC.md.
// Any value that is not in the two samples is invented.

// The insurance line in the A01 sample, for the tests that add a second one
const insuranceLine = a01.split('\n').find((line) => line.startsWith('IN1')) ?? '';

beforeEach(() => {
  // Keeps the bot's log out of the test output, and forgets the lines from the test before
  vi.spyOn(console, 'log').mockReset().mockReturnValue();
  vi.spyOn(console, 'error').mockReset().mockReturnValue(); // the bot should never use this one
});

// Returns a copy of the message without one of its lines
function removeLine(message: string, segment: string): string {
  const lines = message.split('\n').filter((line) => !line.startsWith(segment));
  return lines.join('\n');
}

// Sends a bad message to the bot. Checks that the reply is AE with exactly these problems, that the log says it was
// rejected, and that nothing is saved.
async function expectRejected(message: string, problems: string[]): Promise<void> {
  const medplum = new MockClient({ seedDefaultData: false }); // starts empty
  const requests = vi.spyOn(medplum.client, 'mockFetch'); // every request to the fake server goes through this

  const reply = await send(medplum, message);

  expect(reply.getSegment('MSA')?.getComponent(1, 1)).toBe('AE');
  expect(reply.getAllSegments('ERR').map((err) => err.getComponent(8, 1))).toEqual(problems);
  expect(console.log).toHaveBeenLastCalledWith(expect.stringContaining('"outcome":"rejected"'));
  // The bot sent no request at all, so the server is still empty
  expect(requests).not.toHaveBeenCalled();
}

// Sends a message to the bot, as text or already parsed, and returns its reply
async function send(medplum: MockClient, message: string | Hl7Message): Promise<Hl7Message> {
  return Hl7Message.parse(await handler(medplum, { input: message } as BotEvent<string | Hl7Message>));
}

// Checks that the server has exactly one patient, one visit, and one insurance record, and returns them
async function expectOneOfEach(medplum: MockClient): Promise<[Patient, Encounter, Coverage]> {
  const patients = await medplum.searchResources('Patient');
  const visits = await medplum.searchResources('Encounter');
  const coverages = await medplum.searchResources('Coverage');
  expect([patients.length, visits.length, coverages.length]).toEqual([1, 1, 1]);
  return [patients[0], visits[0], coverages[0]];
}

// "Patient/123" for each record, with Medplum's ID
function references(records: (Patient | Encounter | Coverage)[]): string[] {
  return records.map((record) => `${record.resourceType}/${record.id}`);
}

// The one line the bot should have logged. The message ID is the A01's, unless the test sends another message.
function logLine(outcome: string, saved: string[], skipped: string[], messageId = 'FSH-DEMO-MSG-0001'): string {
  return JSON.stringify({ outcome, messageId, saved, skipped });
}

describe('accepted messages', () => {
  let medplum: MockClient;

  beforeEach(() => {
    medplum = new MockClient({ seedDefaultData: false }); // starts empty
  });

  // The mapper tests check every value. This one checks that the main ones reach the server.
  test('AT-1 an admit saves one patient, one visit, and one insurance record', async () => {
    const reply = await send(medplum, a01);

    expect(reply.getSegment('MSA')?.getComponent(1, 1)).toBe('AA');
    const records = await expectOneOfEach(medplum);
    const [patient, visit, coverage] = records;
    expect(patient).toMatchObject({
      identifier: [{ system: 'https://example.org/fshdemo/patient-id', value: 'FSH-DEMO-PAT-0001' }],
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
      telecom: [{ use: 'home', value: '+1 202 5550101' }],
    });
    expect(visit).toMatchObject({
      identifier: [{ system: 'https://example.org/fshdemo/visit-number', value: 'FSH-DEMO-VISIT-0001' }],
      status: 'in-progress',
      class: { code: 'IMP' },
      subject: { reference: `Patient/${patient.id}` }, // the saved patient
      period: { start: '2026-11-10T09:00:00.000Z' },
      location: [{ location: { display: 'DEMOHOSP, NORTH, room 101, bed 1' }, status: 'active' }],
      participant: [{ individual: { display: 'Morgan Example', identifier: { value: 'DEMO-CLINICIAN-01' } } }],
    });
    expect(coverage).toMatchObject({
      identifier: [{ system: 'https://example.org/fshdemo/policy-number', value: 'FSH-DEMO-POLICY-0001' }],
      status: 'active',
      beneficiary: { reference: `Patient/${patient.id}` }, // the saved patient
      payor: [{ display: 'Example Health Plan', identifier: { value: 'DEMO-PAYER-01' } }],
      class: [{ value: 'DEMO-PLAN-01' }],
    });
    for (const record of records) {
      validateResource(record); // throws if it is not valid FHIR
    }
    expect(console.log).toHaveBeenLastCalledWith(logLine('processed', references(records), []));
  });

  test('AT-2 a message with no insurance saves the patient and the visit', async () => {
    const reply = await send(medplum, removeLine(a01, 'IN1'));

    const [patients, visits] = [await medplum.searchResources('Patient'), await medplum.searchResources('Encounter')];
    expect(patients).toHaveLength(1);
    expect(visits).toHaveLength(1);
    expect(await medplum.searchResources('Coverage')).toHaveLength(0);
    expect(visits[0].subject).toEqual({ reference: `Patient/${patients[0].id}` });
    expect(reply.getSegment('MSA')?.toString()).toBe('MSA|AA|FSH-DEMO-MSG-0001|OK');
    expect(reply.getAllSegments('ERR')).toEqual([]);
    const saved = [`Patient/${patients[0].id}`, `Encounter/${visits[0].id}`];
    expect(console.log).toHaveBeenLastCalledWith(logLine('processed', saved, []));
  });

  test('AT-3 two insurance lines save two insurance records for the same patient', async () => {
    const secondLine = setField(insuranceLine, 'IN1', 36, 'POLICY-0002');

    const reply = await send(medplum, `${a01}\n${secondLine}`);

    expect(reply.getSegment('MSA')?.getComponent(1, 1)).toBe('AA');
    const [patient] = await medplum.searchResources('Patient');
    const [visit] = await medplum.searchResources('Encounter');
    const coverages = await medplum.searchResources('Coverage');
    const policyNumbers = coverages.map((coverage) => coverage.identifier?.[0].value);
    expect(policyNumbers).toEqual(['FSH-DEMO-POLICY-0001', 'POLICY-0002']);
    const patients = coverages.map((coverage) => coverage.beneficiary.reference);
    expect(patients).toEqual([`Patient/${patient.id}`, `Patient/${patient.id}`]);
    const saved = references([patient, visit, ...coverages]);
    expect(console.log).toHaveBeenLastCalledWith(logLine('processed', saved, []));
  });

  test('AT-4 a replay saves the same three records again', async () => {
    await send(medplum, a01);
    const before = await expectOneOfEach(medplum);

    const reply = await send(medplum, a01);

    expect(reply.getSegment('MSA')?.getComponent(1, 1)).toBe('AA');
    await expectOneOfEach(medplum);
    // The same IDs as before, and nothing is skipped
    expect(console.log).toHaveBeenLastCalledWith(logLine('processed', references(before), []));
  });

  test('AT-5 an update changes the same three records', async () => {
    await send(medplum, a01);
    const before = await expectOneOfEach(medplum);

    const reply = await send(medplum, a08);

    expect(reply.getSegment('MSA')?.getComponent(1, 1)).toBe('AA');
    const after = await expectOneOfEach(medplum);
    expect(references(after)).toEqual(references(before));
    const [patient, visit] = after;
    expect(patient.address?.[0].line).toEqual(['200 Example Blvd']);
    expect(patient.telecom?.[0].value).toBe('+1 202 5550102');
    expect(visit.location?.[0].location.display).toBe('DEMOHOSP, NORTH, room 102, bed 1');
  });

  test('AT-6 an update that arrives first creates the records, and the late admit changes nothing', async () => {
    const updateReply = await send(medplum, a08);
    const before = await expectOneOfEach(medplum);

    const admitReply = await send(medplum, a01);

    expect(updateReply.getSegment('MSA')?.getComponent(1, 1)).toBe('AA');
    expect(admitReply.getSegment('MSA')?.getComponent(1, 1)).toBe('AA');
    expect(before[0].address?.[0].line).toEqual(['200 Example Blvd']);
    expect(await expectOneOfEach(medplum)).toEqual(before); // every field, not only the count
    expect(console.log).toHaveBeenLastCalledWith(logLine('processed', [], references(before)));
  });

  test('AT-7 a late message about another visit saves the visit and skips the rest', async () => {
    await send(medplum, a08);

    const reply = await send(medplum, setField(a01, 'PV1', 19, 'FSH-DEMO-VISIT-0002^^^FSHDEMO^VN'));

    expect(reply.getSegment('MSA')?.getComponent(1, 1)).toBe('AA');
    const [patient] = await medplum.searchResources('Patient');
    expect(patient.address?.[0].line).toEqual(['200 Example Blvd']); // still the A08 address
    const visits = await medplum.searchResources('Encounter');
    expect(visits).toHaveLength(2);
    const newVisit = visits.find((visit) => visit.identifier?.[0].value === 'FSH-DEMO-VISIT-0002');
    expect(newVisit?.subject).toEqual({ reference: `Patient/${patient.id}` });
    const [coverage] = await medplum.searchResources('Coverage');
    const skipped = [`Patient/${patient.id}`, `Coverage/${coverage.id}`];
    expect(console.log).toHaveBeenLastCalledWith(logLine('processed', [`Encounter/${newVisit?.id}`], skipped));
  });

  test('AT-9 two patients on one policy each keep their own visit and insurance, even after a replay', async () => {
    const otherPatient = setField(a01, 'PID', 3, 'FSH-DEMO-PAT-0002^^^FSHDEMO^MR');
    const otherMessage = setField(otherPatient, 'PV1', 19, 'FSH-DEMO-VISIT-0002^^^FSHDEMO^VN');

    for (const message of [a01, otherMessage, a01, otherMessage]) {
      const reply = await send(medplum, message);
      expect(reply.getSegment('MSA')?.getComponent(1, 1)).toBe('AA');
    }

    const patients = await medplum.searchResources('Patient');
    const visits = await medplum.searchResources('Encounter');
    const coverages = await medplum.searchResources('Coverage');
    const patientIds = patients.map((patient) => patient.identifier?.[0].value);
    expect(patientIds).toEqual(['FSH-DEMO-PAT-0001', 'FSH-DEMO-PAT-0002']);
    const visitNumbers = visits.map((visit) => visit.identifier?.[0].value);
    expect(visitNumbers).toEqual(['FSH-DEMO-VISIT-0001', 'FSH-DEMO-VISIT-0002']);
    // The first visit and insurance point to the first patient, and the second ones to the second patient
    const patientReferences = references(patients);
    expect(visits.map((visit) => visit.subject?.reference)).toEqual(patientReferences);
    expect(coverages.map((coverage) => coverage.beneficiary.reference)).toEqual(patientReferences);
  });

  test('AT-11 a message that Medplum already parsed, with \\r line endings, is saved', async () => {
    const parsed = Hl7Message.parse(a01.replaceAll('\n', '\r'));

    const reply = await send(medplum, parsed);

    expect(reply.getSegment('MSA')?.getComponent(1, 1)).toBe('AA');
    await expectOneOfEach(medplum);
  });

  test('AT-16 blank optional fields are left out of the saved records', async () => {
    let message = a01;
    for (const field of [5, 7, 8, 11, 13]) {
      message = setField(message, 'PID', field, ''); // name, birth date, gender, address, phone
    }
    for (const field of [3, 7, 44]) {
      message = setField(message, 'PV1', field, ''); // location, clinician, admit time
    }
    for (const field of [2, 4]) {
      message = setField(message, 'IN1', field, ''); // plan ID, insurance company name
    }

    const reply = await send(medplum, message);

    expect(reply.getSegment('MSA')?.getComponent(1, 1)).toBe('AA');
    const [patient, visit, coverage] = await expectOneOfEach(medplum);
    const always = ['extension', 'id', 'identifier', 'meta', 'resourceType'];
    expect(Object.keys(patient).sort()).toEqual(always);
    expect(Object.keys(visit).sort()).toEqual(['class', ...always, 'status', 'subject']);
    expect(Object.keys(coverage).sort()).toEqual(['beneficiary', ...always, 'payor', 'status'].sort()); // no class
    expect(Object.keys(coverage.payor[0]).sort()).toEqual(['identifier', 'type']); // no display
  });

  test('AT-17 every record says which message it came from, and when it was sent', async () => {
    await send(medplum, a01);

    for (const record of await expectOneOfEach(medplum)) {
      expect(record.meta?.source).toBe('https://example.org/hl7v2/DEMOEHR/DEMOCLINIC/FSH-DEMO-MSG-0001');
      expect(record.extension).toEqual([
        {
          url: 'https://example.org/fhir/StructureDefinition/message-time',
          valueDateTime: '2026-11-10T09:00:00.000Z',
        },
      ]);
    }
  });
});

describe('a visit number that belongs to another patient', () => {
  let medplum: MockClient;

  beforeEach(() => {
    medplum = new MockClient({ seedDefaultData: false }); // starts empty
  });

  // Returns a copy of the message that names patient 2. Both samples name patient 1, and the same visit.
  function forPatient2(message: string): string {
    return setField(message, 'PID', 3, 'FSH-DEMO-PAT-0002^^^FSHDEMO^MR');
  }

  // Sends a message to a server that has one of each record. Checks that it is rejected and that nothing changes.
  async function expectRejectedWithoutChanges(message: string, messageId: string): Promise<void> {
    const before = await expectOneOfEach(medplum);
    const requests = vi.spyOn(medplum.client, 'mockFetch');

    const reply = await send(medplum, message);

    expect(reply.getSegment('MSA')?.getComponent(1, 1)).toBe('AE');
    expect(reply.getAllSegments('ERR').map((err) => err.getComponent(8, 1))).toEqual([
      'PV1-19 (visit number) belongs to another patient',
    ]);
    // Two reads, the visit and its patient, and no save
    expect(requests.mock.calls.map(([, options]) => options.method)).toEqual(['GET', 'GET']);
    expect(await expectOneOfEach(medplum)).toEqual(before); // every field, not only the count
    expect(console.log).toHaveBeenLastCalledWith(logLine('rejected', [], [], messageId));
  }

  test('AT-38 an update that names another patient is rejected', async () => {
    await send(medplum, a01);
    await expectRejectedWithoutChanges(forPatient2(a08), 'FSH-DEMO-MSG-0002');
  });

  test('AT-38 a late message that names another patient is rejected, not skipped', async () => {
    await send(medplum, a08);
    await expectRejectedWithoutChanges(forPatient2(a01), 'FSH-DEMO-MSG-0001');
  });

  test('AT-38 the same patient number from another issuer does not count', async () => {
    await send(medplum, a01);
    const [patient] = await expectOneOfEach(medplum);
    const otherId = { system: 'https://example.org/other', value: 'FSH-DEMO-PAT-0002' };
    await medplum.updateResource({ ...patient, identifier: [...(patient.identifier ?? []), otherId] });

    await expectRejectedWithoutChanges(forPatient2(a08), 'FSH-DEMO-MSG-0002');
  });

  test('AT-38 a patient that staff merged is found by either ID', async () => {
    await send(medplum, a01);
    const before = await expectOneOfEach(medplum);
    const [patient] = before;
    const secondId = { system: 'https://example.org/fshdemo/patient-id', value: 'FSH-DEMO-PAT-0002' };
    await medplum.updateResource({ ...patient, identifier: [...(patient.identifier ?? []), secondId] });

    for (const message of [a08, forPatient2(a08)]) {
      const reply = await send(medplum, message);
      expect(reply.getSegment('MSA')?.getComponent(1, 1)).toBe('AA');
      expect(references(await expectOneOfEach(medplum))).toEqual(references(before));
    }
  });

  test('AT-38 a visit that staff saved without a patient is updated', async () => {
    const identifier = [{ system: 'https://example.org/fshdemo/visit-number', value: 'FSH-DEMO-VISIT-0001' }];
    await medplum.createResource<Encounter>({
      resourceType: 'Encounter',
      identifier,
      status: 'planned',
      class: { code: 'IMP' },
    });

    const reply = await send(medplum, a01);

    expect(reply.getSegment('MSA')?.getComponent(1, 1)).toBe('AA');
    const [patient, visit] = await expectOneOfEach(medplum);
    expect(visit.subject).toEqual({ reference: `Patient/${patient.id}` });
  });

  test('AT-38 a comma in a visit number does not find another visit', async () => {
    await send(medplum, setField(a01, 'PV1', 19, '1^^^FSHDEMO^VN'));

    // In a FHIR search a comma means "or", so without escaping this would find visit 1
    const reply = await send(medplum, setField(forPatient2(a01), 'PV1', 19, '1,2^^^FSHDEMO^VN'));

    expect(reply.getSegment('MSA')?.getComponent(1, 1)).toBe('AA');
    expect(await medplum.searchResources('Encounter')).toHaveLength(2);
  });

  test('AT-38 the server fails while the bot looks up the visit', async () => {
    await send(medplum, a01);
    const before = await expectOneOfEach(medplum);
    // Repeats the patient's name on purpose. Medplum's errors can do that.
    vi.spyOn(medplum, 'searchOne').mockRejectedValueOnce(new Error('Could not read Alex Sampleton'));

    const reply = await send(medplum, a08);

    expect(reply.getSegment('MSA')?.getComponent(1, 1)).toBe('AR');
    expect(reply.toString()).not.toContain('Sampleton');
    expect(await expectOneOfEach(medplum)).toEqual(before);
    expect(console.log).toHaveBeenLastCalledWith(logLine('failed', [], [], 'FSH-DEMO-MSG-0002'));
  });
});

describe('logs and server failures', () => {
  let medplum: MockClient;

  beforeEach(() => {
    medplum = new MockClient({ seedDefaultData: false }); // starts empty
  });

  test('AT-31 a good and a bad message log one line each, with only IDs', async () => {
    const badBirthDate = setField(a08, 'PID', 7, '19850230'); // February 30

    await send(medplum, a01);
    await send(medplum, badBirthDate);

    const saved = references(await expectOneOfEach(medplum));
    // Every call to the log, in full, so nothing else can be in it
    expect(vi.mocked(console.log).mock.calls).toEqual([
      [logLine('processed', saved, [])],
      [logLine('rejected', [], [], 'FSH-DEMO-MSG-0002')],
    ]);
    expect(console.error).not.toHaveBeenCalled();
  });

  // The second list is what was saved before the failure
  test.each([
    ['Patient', []],
    ['Encounter', ['Patient']],
    ['Coverage', ['Patient', 'Encounter']],
  ])('AT-32 the server fails on the %s, then the same message is sent again', async (failingType, savedBefore) => {
    const upsert = medplum.upsertResource.bind(medplum);
    const failingServer = vi.spyOn(medplum, 'upsertResource').mockImplementation(async (record, search) => {
      if (record.resourceType === failingType) {
        // Repeats the patient's name on purpose. Medplum's errors can do that.
        throw new Error('Could not save Alex Sampleton');
      }
      return upsert(record, search);
    });

    const failedReply = await send(medplum, a01);

    // AR with our own text, and one log line with only IDs, so the server's error is in neither
    expect(failedReply.getSegment('MSA')?.getComponent(1, 1)).toBe('AR');
    expect(failedReply.getAllSegments('ERR').map((err) => err.getComponent(8, 1))).toEqual([
      'The whole message could not be saved. Send it again',
    ]);
    expect(failedReply.toString()).not.toContain('Sampleton');
    const saved = [
      ...(await medplum.searchResources('Patient')),
      ...(await medplum.searchResources('Encounter')),
      ...(await medplum.searchResources('Coverage')),
    ];
    expect(saved.map((record) => record.resourceType)).toEqual(savedBefore);
    expect(vi.mocked(console.log).mock.calls).toEqual([[logLine('failed', references(saved), [])]]);
    expect(console.error).not.toHaveBeenCalled();

    failingServer.mockRestore(); // the server works again
    const secondReply = await send(medplum, a01);

    expect(secondReply.getSegment('MSA')?.getComponent(1, 1)).toBe('AA');
    const records = await expectOneOfEach(medplum);
    expect(references(records)).toEqual(expect.arrayContaining(references(saved))); // the same records, not new ones
    const [patient, visit, coverage] = records;
    expect(visit.subject).toEqual({ reference: `Patient/${patient.id}` });
    expect(coverage.beneficiary).toEqual({ reference: `Patient/${patient.id}` });
  });
});

describe('rejected messages', () => {
  test.each(['ADT^A03', 'ORU^A01', ''])('AT-20 the type is "%s"', async (type) => {
    await expectRejected(setField(a01, 'MSH', 9, type), ['MSH-9 (message type) must be ADT A01 or ADT A08']);
  });

  test.each(['Hello', 'MSHello', ''])('AT-21 the text is "%s", not HL7', async (text) => {
    await expectRejected(text, ['The message does not start with a standard HL7 header (MSH)']);
  });

  test.each(['', '""', '   '])('AT-22 the patient ID is blank: "%s"', async (patientId) => {
    await expectRejected(setField(a01, 'PID', 3, patientId), ['PID-3 (patient ID) is missing']);
  });

  test.each([
    'FSH-DEMO-PAT-0001^^^FSHDEMO^SS', // a Social Security number
    'FSH-DEMO-PAT-0001^^^FSHDEMO', // no type
    'FSH-DEMO-PAT-0001^^^OTHER^MR', // another issuer
    'FSH-DEMO-PAT-0001^^^FSHDEMO^SS~FSH-DEMO-PAT-0001^^^OTHER^MR', // two IDs, and neither has both parts right
  ])('AT-23 no MR number from an issuer we know: %s', async (patientId) => {
    const problem = 'PID-3 (patient ID) has no MR number from an issuer we know';
    await expectRejected(setField(a01, 'PID', 3, patientId), [problem]);
  });

  test('AT-24 the sender is unknown', async () => {
    const problem = 'MSH-3 and MSH-4 (sending app and facility) are not a sender we know';
    await expectRejected(setField(a01, 'MSH', 3, 'OTHER'), [problem]);
    await expectRejected(setField(a01, 'MSH', 4, 'OTHER'), [problem]);
  });

  test('AT-25 the message ID is missing', async () => {
    await expectRejected(setField(a01, 'MSH', 10, ''), ['MSH-10 (message ID) is missing']);
  });

  test.each([
    '',
    '20260230090000', // February 30
    '20261110', // no hours and minutes
    '2026111009', // no minutes
  ])('AT-25 the message time is "%s"', async (time) => {
    const problem = 'MSH-7 (message time) must be a real date with hours and minutes';
    await expectRejected(setField(a01, 'MSH', 7, time), [problem]);
  });

  test('AT-26 the PID or PV1 line is missing', async () => {
    await expectRejected(removeLine(a01, 'PID'), ['PID (patient line) is missing']);
    await expectRejected(removeLine(a01, 'PV1'), ['PV1 (visit line) is missing']);
  });

  test.each(['', 'ZZ'])('AT-27 the patient class is "%s"', async (visitClass) => {
    const problem = 'PV1-2 (patient class) is missing or not a code we know';
    await expectRejected(setField(a01, 'PV1', 2, visitClass), [problem]);
  });

  test('AT-27 the visit number is missing, on an admit or an update', async () => {
    await expectRejected(setField(a01, 'PV1', 19, ''), ['PV1-19 (visit number) is missing']);
    await expectRejected(setField(a08, 'PV1', 19, ''), ['PV1-19 (visit number) is missing']);
  });

  test('AT-27 the visit number is from an unknown issuer', async () => {
    const problem = 'PV1-19.4 (who issued the visit number) is not an issuer we know';
    await expectRejected(setField(a01, 'PV1', 19, 'FSH-DEMO-VISIT-0001^^^OTHER^VN'), [problem]);
  });

  test('AT-28 a date is not real', async () => {
    const february30 = '20260230';
    await expectRejected(setField(a01, 'PID', 7, february30), ['PID-7 (birth date) is not a real date']);
    await expectRejected(setField(a01, 'PV1', 44, february30), ['PV1-44 (admit time) is not a real date']);
    await expectRejected(setField(a01, 'PV1', 45, february30), ['PV1-45 (discharge time) is not a real date']);
  });

  // The admit time in the sample is 20261110090000
  test.each(['20261110085959', '20261109'])('AT-28 the discharge, %s, is before the admit', async (discharge) => {
    const problem = 'PV1-45 (discharge time) is before PV1-44 (admit time)';
    await expectRejected(setField(a01, 'PV1', 45, discharge), [problem]);
  });

  test('AT-29 the second insurance line has no company ID or no policy number', async () => {
    const noCompany = `${a01}\n${setField(insuranceLine, 'IN1', 3, '')}`;
    const noPolicyNumber = `${a01}\n${setField(insuranceLine, 'IN1', 36, '')}`;
    await expectRejected(noCompany, ['IN1-3 (insurance company ID) is missing on insurance line 2']);
    await expectRejected(noPolicyNumber, ['IN1-36 (policy number) is missing on insurance line 2']);
  });

  test('AT-30 the reply lists every problem', async () => {
    const noPatientId = setField(a01, 'PID', 3, '');
    await expectRejected(setField(noPatientId, 'PV1', 2, 'ZZ'), [
      'PID-3 (patient ID) is missing',
      'PV1-2 (patient class) is missing or not a code we know',
    ]);
  });
});
