import { Hl7Message } from '@medplum/core';
import type { BotEvent, MedplumClient } from '@medplum/core';
import { readField } from './helpers';
import { findPartner } from './partners/index';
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
  if (problems.length > 0) {
    log('rejected', message);
    return reply(message, 'AE', problems);
  }

  // Not built yet: the mappers and the save go here. Until then, a good message is not accepted.
  log('failed', message);
  return reply(message, 'AR', ['Saving is not built yet']);
}

// The only place that writes to the log. IDs only, never patient data or the text of an error.
function log(outcome: 'rejected' | 'failed', message: Hl7Message): void {
  console.log(JSON.stringify({ outcome, messageId: readField(message.header, 10) })); // MSH-10
}

// Builds HL7's standard reply, an ACK (acknowledgement). For example:
//   MSH|^~\&|FSH|FSH|DEMOEHR|DEMOCLINIC|...
//   MSA|AE|FSH-DEMO-MSG-0001|Application Error
//   ERR|||207|E||||PID-3 (patient ID) is missing
// AE: the message has a problem, so fix it. AR: we could not save it, so send the same message again.
function reply(message: Hl7Message, ackCode: 'AE' | 'AR', problems: string[]): string {
  // Medplum builds the first two lines. We add one ERR line for each problem.
  const ack = message.buildAck({ ackCode }).toString();
  // ERR-3 is the code (207 is HL7's general error), ERR-4 is the severity (E, error), and ERR-8 is the text
  const errorLines = problems.map((problem) => `ERR|||207|E||||${problem}`);
  return [ack, ...errorLines].join('\r'); // HL7 lines end with \r
}
