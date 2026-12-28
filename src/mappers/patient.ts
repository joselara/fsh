import type { Hl7Message, Hl7Segment } from '@medplum/core';
import type { Address, ContactPoint, HumanName, Identifier, Patient } from '@medplum/fhirtypes';
import { findPatientId, readField, removeBlanks, toFhirTime } from '../helpers';
import type { Gender, PartnerConfig } from '../partners/types';

// HL7's gender codes, for a clinic that has no list of its own.
// FHIR has no match for A (ambiguous) or N (not applicable). HL7's guide suggests "other" for both.
const defaultGenderCodes = new Map<string, Gender>([
  ['M', 'male'],
  ['F', 'female'],
  ['O', 'other'],
  ['A', 'other'],
  ['N', 'other'],
  ['U', 'unknown'],
]);

// Turns the PID line into a FHIR Patient. It saves nothing.
// It trusts the message, because MessageValidator has already checked it.
// A blank field becomes undefined, so an update can keep the saved value.
export function mapPatient(message: Hl7Message, partner: PartnerConfig): Patient {
  const pid = message.getSegment('PID') as Hl7Segment; // the validator rejects a message without one
  return {
    resourceType: 'Patient',
    identifier: [mapPatientId(pid, partner)],
    name: mapName(pid),
    birthDate: mapBirthDate(pid),
    gender: mapGender(pid, partner),
    address: mapAddress(pid),
    telecom: mapPhone(pid),
  };
}

// PID-3, patient ID: FSH-DEMO-PAT-0001^^^FSHDEMO^MR
function mapPatientId(pid: Hl7Segment, partner: PartnerConfig): Identifier {
  return {
    // Says what kind of ID this is: MR, a medical record number
    type: { coding: [{ system: 'http://terminology.hl7.org/CodeSystem/v2-0203', code: 'MR' }] },
    system: `${partner.idBaseUrl}/patient-id`,
    value: findPatientId(pid, partner),
  };
}

// PID-5, name: Sampleton^Alex^J
function mapName(pid: Hl7Segment): HumanName[] | undefined {
  const family = readField(pid, 5, 1); // "Sampleton"
  const given = removeBlanks([readField(pid, 5, 2), readField(pid, 5, 3)]); // "Alex" and "J"
  return family || given ? [{ family, given }] : undefined;
}

// PID-7, birth date: 19850520
function mapBirthDate(pid: Hl7Segment): string | undefined {
  // Only the first 8 digits, the date. With a time and a time zone, the change to UTC could move it to another day.
  const date = readField(pid, 7)?.slice(0, 8);
  return date ? toFhirTime(date) : undefined; // "1985-05-20"
}

// PID-8, gender: U
function mapGender(pid: Hl7Segment, partner: PartnerConfig): Gender | undefined {
  const code = readField(pid, 8)?.toUpperCase();
  if (!code) {
    return undefined;
  }
  const genderCodes = partner.genderCodes ?? defaultGenderCodes; // the clinic's list replaces ours
  return genderCodes.get(code) ?? 'unknown';
}

// PID-11, address: 100 Example Ave^^Testville^IL^60601^USA^H
function mapAddress(pid: Hl7Segment): Address[] | undefined {
  const line = removeBlanks([readField(pid, 11, 1), readField(pid, 11, 2)]); // "100 Example Ave"
  const city = readField(pid, 11, 3); // "Testville"
  const state = readField(pid, 11, 4); // "IL"
  const postalCode = readField(pid, 11, 5); // "60601"
  const country = readField(pid, 11, 6); // "USA"
  if (!line && !city && !state && !postalCode && !country) {
    return undefined;
  }
  const use = readField(pid, 11, 7) === 'H' ? 'home' : undefined;
  return [{ use, line, city, state, postalCode, country }];
}

// PID-13, phone: ^PRN^PH^^1^202^5550101
function mapPhone(pid: Hl7Segment): ContactPoint[] | undefined {
  const country = readField(pid, 13, 5); // "1"
  const area = readField(pid, 13, 6); // "202"
  const local = readField(pid, 13, 7); // "5550101"
  if (!local) {
    return undefined;
  }
  const value = removeBlanks([country && `+${country}`, area, local])?.join(' '); // "+1 202 5550101"
  const use = readField(pid, 13, 2) === 'PRN' ? 'home' : undefined; // PRN is primary residence number
  return [{ system: 'phone', value, use }];
}
