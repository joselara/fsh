import { Hl7Message } from '@medplum/core';
import type { BotEvent, MedplumClient } from '@medplum/core';
import { readField } from './helpers';
import { mapCoverages } from './mappers/coverage';
import { mapEncounter } from './mappers/encounter';
import { mapPatient } from './mappers/patient';
import { findPartner } from './partners/index';
import { belongsToAnotherPatient, save } from './save';
import type { SaveResult } from './save';
import { MessageValidator } from './validator';

// The function Medplum calls for each message. It always replies and never throws, because Medplum's Agent, which
// connects a clinic's network to Medplum, sends the clinic nothing when a bot throws.
export async function handler(medplum: MedplumClient, event: BotEvent<string | Hl7Message>): Promise<string> {
  // Medplum passes text or an already parsed message, depending on the request's content type
  const text = String(event.input);
  // Medplum would accept "MSHello" and use the letters as separators. We allow only the usual ones.
  if (!text.startsWith('MSH|^~\\&')) {
    const emptyMessage = Hl7Message.parse('MSH|^~\\&'); // we can't read who sent it, so there is no one to name
    log('rejected', emptyMessage);
    return reply(emptyMessage, 'AE', ['The message does not start with a standard HL7 header (MSH)']);
  }

  const message = Hl7Message.parse(text);
  const partner = findPartner(readField(message.header, 3), readField(message.header, 4)); // MSH-3 and MSH-4
  const problems = new MessageValidator(message, partner).validate();
  // An unknown partner is already one of the problems. Checking it here tells TypeScript that we have one below.
  if (!partner || problems.length > 0) {
    log('rejected', message);
    return reply(message, 'AE', problems);
  }

  const results: SaveResult[] = []; // outside the try, so a failure still logs what was saved before it
  try {
    // Map everything before the first save, so a mistake in a mapper saves nothing.
    const patient = mapPatient(message, partner);
    const visit = mapEncounter(message, partner);
    const coverages = mapCoverages(message, partner); // one for each insurance line, and there can be none

    // The validator can't check this, because only the server knows who has the visit
    if (await belongsToAnotherPatient(medplum, visit, patient)) {
      log('rejected', message);
      return reply(message, 'AE', ['PV1-19 (visit number) belongs to another patient']);
    }

    // The patient goes first, because the visit and the insurance point to it
    const savedPatient = await save(medplum, message, patient);
    results.push(savedPatient);
    results.push(await save(medplum, message, { ...visit, subject: { reference: savedPatient.reference } }));
    for (const coverage of coverages) {
      const beneficiary = { reference: savedPatient.reference }; // the patient this insurance covers
      results.push(await save(medplum, message, { ...coverage, beneficiary }));
    }

    log('processed', message, results);
    return reply(message, 'AA');
  } catch {
    // We don't log the error or send it to the clinic, because Medplum's errors can repeat patient data
    log('failed', message, results);
    return reply(message, 'AR', ['The whole message could not be saved. Send it again']);
  }
}

// The only place that writes to the log. IDs only, never patient data or the text of an error.
// For example:
//   {"outcome":"processed","messageId":"FSH-DEMO-MSG-0001","saved":["Patient/1","Encounter/2","Coverage/3"],"skipped":[]}
function log(outcome: 'processed' | 'rejected' | 'failed', message: Hl7Message, results: SaveResult[] = []): void {
  const messageId = readField(message.header, 10); // MSH-10
  const saved = results.filter((result) => !result.skipped).map((result) => result.reference);
  const skipped = results.filter((result) => result.skipped).map((result) => result.reference);
  console.log(JSON.stringify({ outcome, messageId, saved, skipped }));
}

// Builds HL7's standard reply, an ACK (acknowledgement). For example:
//   MSH|^~\&|FSH|FSH|DEMOEHR|DEMOCLINIC|...
//   MSA|AE|FSH-DEMO-MSG-0001|Application Error
//   ERR|||207|E||||PID-3 (patient ID) is missing
// AA: accepted, with no ERR lines. AE: the message has a problem, so fix it.
// AR: we could not save it, so send the same message again.
function reply(message: Hl7Message, ackCode: 'AA' | 'AE' | 'AR', problems: string[] = []): string {
  // Medplum builds the first two lines. We add one ERR line for each problem.
  const ack = message.buildAck({ ackCode }).toString();
  // ERR-3 is the code (207 is HL7's general error), ERR-4 is the severity (E, error), and ERR-8 is the text
  const errorLines = problems.map((problem) => `ERR|||207|E||||${problem}`);
  return [ack, ...errorLines].join('\r'); // HL7 lines end with \r
}
