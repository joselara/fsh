import type { Patient } from '@medplum/fhirtypes';

// The FHIR genders: male, female, other, and unknown
export type Gender = NonNullable<Patient['gender']>;

// The kinds of visit we save, as FHIR codes: inpatient, outpatient, and emergency
export type VisitClass = 'IMP' | 'AMB' | 'EMER';

// What we agree with one clinic before it sends messages. Each clinic has its own file with these values.
export interface PartnerConfig {
  // Who sends the messages. Both have to match, because two clinics can use the same app.
  sendingApp: string; // MSH-3, "DEMOEHR"
  sendingFacility: string; // MSH-4, "DEMOCLINIC"

  // The clinic's name for itself as the issuer of its IDs: PID-3.4, PV1-7.9, and PV1-19.4
  idIssuer: string; // "FSHDEMO"
  // The start of every identifier.system for this clinic, so its patient 123 is never another clinic's patient 123.
  // It is only a label. It does not have to open.
  idBaseUrl: string; // "https://example.org/fshdemo"

  // PV1-2, patient class. The codes this clinic sends, in capitals, and what each one becomes in FHIR.
  visitClasses: Map<string, VisitClass>; // "I" becomes "IMP"

  // PID-8, gender. Leave this out if the clinic uses HL7's codes. A list here replaces the default list.
  genderCodes?: Map<string, Gender>; // "U" becomes "unknown"
}
