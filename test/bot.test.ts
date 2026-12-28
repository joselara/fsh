import { Hl7Message } from '@medplum/core';
import type { BotEvent } from '@medplum/core';
import { MockClient } from '@medplum/mock';
import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { handler } from '../src/bot';

// The acceptance tests from section 7 of spec.md. Each one sends a whole message through the bot.
// Any value that is not in the two samples is invented.

const a01 = readFileSync('test/fixtures/adt_a01.hl7', 'utf8').trim();
const a08 = readFileSync('test/fixtures/adt_a08.hl7', 'utf8').trim();

beforeEach(() => {
  vi.spyOn(console, 'log').mockImplementation(() => {}); // keeps the bot's log out of the test output
});

// Returns a copy of the message with one field changed. setField(a01, 'PID', 3, '') blanks PID-3.
function setField(message: string, segment: string, field: number, value: string): string {
  const lines = message.split('\n').map((line) => {
    const fields = line.split('|');
    if (fields[0] === segment) {
      // In MSH the first | is itself MSH-1, so every field is one place earlier
      fields[segment === 'MSH' ? field - 1 : field] = value;
    }
    return fields.join('|');
  });
  return lines.join('\n');
}

// Returns a copy of the message without one of its lines
function removeLine(message: string, segment: string): string {
  const lines = message.split('\n').filter((line) => !line.startsWith(segment));
  return lines.join('\n');
}

// Sends a bad message to the bot. Checks that the reply is AE with exactly these problems, and that nothing is saved.
async function expectRejected(message: string, problems: string[]): Promise<void> {
  const medplum = new MockClient({ seedDefaultData: false }); // starts empty
  const requests = vi.spyOn(medplum.client, 'mockFetch'); // every request to the fake server goes through this

  const reply = Hl7Message.parse(await handler(medplum, { input: message } as BotEvent<string>));

  expect(reply.getSegment('MSA')?.getComponent(1, 1)).toBe('AE');
  expect(reply.getAllSegments('ERR').map((err) => err.getComponent(8, 1))).toEqual(problems);
  // The bot sent no request at all, so the server is still empty
  expect(requests).not.toHaveBeenCalled();
}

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
