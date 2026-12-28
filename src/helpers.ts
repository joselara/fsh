import { parseHl7DateTime } from '@medplum/core';
import type { Hl7Segment } from '@medplum/core';
import type { PartnerConfig } from './partners/types';

// The validator and the mappers both read the message with these functions, so they always agree.

// Reads one part of a field. readField(pid, 5, 2) reads PID-5.2, the first name. Returns undefined if it is blank.
// A field can hold several values, separated by ~. `repeat` picks one, starting at 0.
export function readField(segment: Hl7Segment, field: number, part = 1, repeat = 0): string | undefined {
  const value = segment.getComponent(field, part, undefined, repeat).trim();
  // Senders write "" (two quote marks) for a field that is empty on purpose
  return value === '' || value === '""' ? undefined : value;
}

// Turns an HL7 time into a FHIR one. Returns undefined if the date or the time zone is not real.
//   "20261110090000" becomes "2026-11-10T09:00:00.000Z". A time with no time zone is read as UTC.
//   "20261110" becomes "2026-11-10". It stays a date, because midnight would be a guess.
export function toFhirTime(value: string): string | undefined {
  // A date, then optional hours, minutes, and seconds, then an optional fraction and time zone.
  // The time zone is + or -, hours from 00 to 14, and minutes from 00 to 59. Medplum would accept +9999.
  const digits = /^(\d{8}(?:\d\d){0,3})(\.\d{1,4})?([+-](?:0\d|1[0-4])[0-5]\d)?$/.exec(value)?.[1];
  // Medplum doesn't reject a bad date. It turns February 30 into March 2. So we check that the same digits come back.
  if (!digits || !parseHl7DateTime(digits)?.replace(/\D/g, '').startsWith(digits)) {
    return undefined;
  }
  return digits.length === 8 ? parseHl7DateTime(digits)?.slice(0, 10) : parseHl7DateTime(value);
}

// PID-3, patient ID: FSH-DEMO-PAT-0001^^^FSHDEMO^MR
// A patient can have several IDs. We use the medical record number (MR) that this clinic issued.
// Returns undefined if there is none. We never guess, because the wrong ID could update the wrong patient.
export function findPatientId(pid: Hl7Segment, partner: PartnerConfig): string | undefined {
  const count = pid.getField(3)?.components.length ?? 0;
  for (let i = 0; i < count; i++) {
    const id = readField(pid, 3, 1, i); // PID-3.1, "FSH-DEMO-PAT-0001"
    const issuer = readField(pid, 3, 4, i); // PID-3.4, "FSHDEMO"
    const type = readField(pid, 3, 5, i); // PID-3.5, "MR"
    if (id && issuer === partner.idIssuer && type === 'MR') {
      return id;
    }
  }
  return undefined;
}

// Removes the blank values from a list. Only the mappers use it.
// Returns undefined if nothing is left, because FHIR does not allow an empty list.
export function removeBlanks(values: (string | undefined)[]): string[] | undefined {
  const kept = values.filter((value) => value !== undefined);
  return kept.length > 0 ? kept : undefined;
}
