import type { Hl7Message, Hl7Segment } from '@medplum/core';
import type { Coding, Encounter, EncounterLocation, EncounterParticipant, Identifier, Period } from '@medplum/fhirtypes';
import { readField, removeBlanks, toFhirTime } from '../helpers';
import type { PartnerConfig, VisitClass } from '../partners/types';

// FHIR's name for each kind of visit
const visitClassNames: Record<VisitClass, string> = {
  IMP: 'inpatient encounter',
  AMB: 'ambulatory',
  EMER: 'emergency',
};

// Turns the PV1 line into a FHIR Encounter, which is a visit. It saves nothing.
// It trusts the message, because MessageValidator has already checked it.
// It has no patient yet. The bot adds one after it saves the patient, because only then do we know Medplum's ID.
export function mapEncounter(message: Hl7Message, partner: PartnerConfig): Encounter {
  const pv1 = message.getSegment('PV1') as Hl7Segment; // the validator rejects a message without one
  const discharged = readField(pv1, 45) !== undefined; // PV1-45, discharge time, blank in both samples
  return {
    resourceType: 'Encounter',
    identifier: [mapVisitNumber(pv1, partner)],
    status: discharged ? 'finished' : 'in-progress',
    class: mapVisitClass(pv1, partner),
    period: mapPeriod(pv1),
    location: mapLocation(pv1, discharged),
    participant: mapClinician(pv1, partner),
  };
}

// PV1-19, visit number: FSH-DEMO-VISIT-0001^^^FSHDEMO^VN
function mapVisitNumber(pv1: Hl7Segment, partner: PartnerConfig): Identifier {
  return {
    // Says what kind of ID this is: VN, a visit number
    type: { coding: [{ system: 'http://terminology.hl7.org/CodeSystem/v2-0203', code: 'VN' }] },
    system: `${partner.idBaseUrl}/visit-number`,
    value: readField(pv1, 19),
  };
}

// PV1-2, patient class, which is the kind of visit: I
function mapVisitClass(pv1: Hl7Segment, partner: PartnerConfig): Coding {
  const sentCode = readField(pv1, 2)?.toUpperCase() ?? '';
  const code = partner.visitClasses.get(sentCode) as VisitClass; // the validator rejects a code not on the list
  return { system: 'http://terminology.hl7.org/CodeSystem/v3-ActCode', code, display: visitClassNames[code] };
}

// PV1-44, admit time, and PV1-45, discharge time: 20261110090000
function mapPeriod(pv1: Hl7Segment): Period | undefined {
  const start = toFhirTime(readField(pv1, 44) ?? ''); // "2026-11-10T09:00:00.000Z"
  const end = toFhirTime(readField(pv1, 45) ?? '');
  return start || end ? { start, end } : undefined;
}

// PV1-3, location: NORTH^101^1^DEMOHOSP becomes "DEMOHOSP, NORTH, room 101, bed 1"
// It is only text, because we don't create Location records.
function mapLocation(pv1: Hl7Segment, discharged: boolean): EncounterLocation[] | undefined {
  const ward = readField(pv1, 3, 1); // "NORTH"
  const room = readField(pv1, 3, 2); // "101"
  const bed = readField(pv1, 3, 3); // "1"
  const facility = readField(pv1, 3, 4); // "DEMOHOSP"
  const display = removeBlanks([facility, ward, room && `room ${room}`, bed && `bed ${bed}`])?.join(', ');
  // In FHIR, "active" means the patient is there now
  return display ? [{ location: { display }, status: discharged ? 'completed' : 'active' }] : undefined;
}

// PV1-7, attending clinician: DEMO-CLINICIAN-01^Example^Morgan^^^^^^FSHDEMO
// We save the name and ID here, and don't create a Practitioner record.
function mapClinician(pv1: Hl7Segment, partner: PartnerConfig): EncounterParticipant[] | undefined {
  const display = removeBlanks([readField(pv1, 7, 3), readField(pv1, 7, 2)])?.join(' '); // "Morgan Example"
  // An ID means nothing if we don't know who issued it. We don't match on this one, so we leave it out.
  const id = readField(pv1, 7, 9) === partner.idIssuer ? readField(pv1, 7, 1) : undefined; // "DEMO-CLINICIAN-01"
  if (!display && !id) {
    return undefined;
  }
  const attender = {
    system: 'http://terminology.hl7.org/CodeSystem/v3-ParticipationType',
    code: 'ATND',
    display: 'attender',
  };
  const identifier = id ? { system: `${partner.idBaseUrl}/clinician-id`, value: id } : undefined;
  return [{ type: [{ coding: [attender] }], individual: { type: 'Practitioner', identifier, display } }];
}
