import { Hl7Message } from '@medplum/core';
import type { BotEvent } from '@medplum/core';
import { MockClient } from '@medplum/mock';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { handler } from '../src/bot';
import { a01, a08, setField } from './messages';

// Sends whole messages through the bot. The IDs, such as AT-20, are in section 7 of spec.md.
// Any value that is not in the two samples is invented.

beforeEach(() => {
  // Keeps the bot's log out of the test output, and forgets the lines from the test before
  vi.spyOn(console, 'log').mockReset();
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

  const reply = Hl7Message.parse(await handler(medplum, { input: message } as BotEvent<string>));

  expect(reply.getSegment('MSA')?.getComponent(1, 1)).toBe('AE');
  expect(reply.getAllSegments('ERR').map((err) => err.getComponent(8, 1))).toEqual(problems);
  expect(console.log).toHaveBeenLastCalledWith(expect.stringContaining('"outcome":"rejected"'));
  // The bot sent no request at all, so the server is still empty
  expect(requests).not.toHaveBeenCalled();
}

// The visit and the insurance are not built yet, so these check only the patient
describe('accepted messages', () => {
  test('a good message saves the patient, logs its ID, and replies AA', async () => {
    const medplum = new MockClient({ seedDefaultData: false }); // starts empty

    const reply = Hl7Message.parse(await handler(medplum, { input: a01 } as BotEvent<string>));

    const patients = await medplum.searchResources('Patient');
    expect(patients).toHaveLength(1);
    expect(patients[0].name?.[0].family).toBe('Sampleton');
    expect(reply.getSegment('MSA')?.toString()).toBe('MSA|AA|FSH-DEMO-MSG-0001|OK');
    expect(reply.getAllSegments('ERR')).toEqual([]);
    expect(console.log).toHaveBeenLastCalledWith(
      `{"outcome":"processed","messageId":"FSH-DEMO-MSG-0001","saved":["Patient/${patients[0].id}"],"skipped":[]}`
    );
  });

  test('a late message is accepted, and the log says the patient was skipped', async () => {
    const medplum = new MockClient({ seedDefaultData: false });
    await handler(medplum, { input: a08 } as BotEvent<string>);

    const reply = Hl7Message.parse(await handler(medplum, { input: a01 } as BotEvent<string>));

    const patients = await medplum.searchResources('Patient');
    expect(patients[0].address?.[0].line).toEqual(['200 Example Blvd']); // still the A08 address
    expect(reply.getSegment('MSA')?.getComponent(1, 1)).toBe('AA');
    expect(console.log).toHaveBeenLastCalledWith(
      `{"outcome":"processed","messageId":"FSH-DEMO-MSG-0001","saved":[],"skipped":["Patient/${patients[0].id}"]}`
    );
  });
});

describe('server failures', () => {
  test('the reply is AR, and the error text is not in the reply or the log', async () => {
    const medplum = new MockClient({ seedDefaultData: false });
    vi.spyOn(medplum, 'upsertResource').mockRejectedValue(new Error('Could not save Alex Sampleton'));

    const reply = Hl7Message.parse(await handler(medplum, { input: a01 } as BotEvent<string>));

    expect(reply.getSegment('MSA')?.getComponent(1, 1)).toBe('AR');
    expect(reply.getAllSegments('ERR').map((err) => err.getComponent(8, 1))).toEqual([
      'The message could not be saved. Send it again',
    ]);
    expect(reply.toString()).not.toContain('Sampleton');
    expect(console.log).toHaveBeenCalledTimes(1); // no second line with the error in it
    expect(console.log).toHaveBeenLastCalledWith(
      '{"outcome":"failed","messageId":"FSH-DEMO-MSG-0001","saved":[],"skipped":[]}'
    );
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
    const goodLine = a01.split('\n').find((line) => line.startsWith('IN1')) ?? '';
    const noCompany = `${a01}\n${setField(goodLine, 'IN1', 3, '')}`;
    const noPolicyNumber = `${a01}\n${setField(goodLine, 'IN1', 36, '')}`;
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
