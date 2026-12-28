import { readFileSync } from 'node:fs';

// The two sample messages, and a way to change one field in a copy of them

export const a01 = readFileSync('test/fixtures/adt_a01.hl7', 'utf8').trim(); // admit, sent November 10
export const a08 = readFileSync('test/fixtures/adt_a08.hl7', 'utf8').trim(); // update, sent November 11

// Returns a copy of the message with one field changed. setField(a01, 'PID', 3, '') blanks PID-3.
export function setField(message: string, segment: string, field: number, value: string): string {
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
