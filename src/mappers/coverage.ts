import type { Hl7Message, Hl7Segment } from '@medplum/core';
import type { Coverage, CoverageClass, Organization, Reference } from '@medplum/fhirtypes';
import { readField } from '../helpers';
import type { PartnerConfig } from '../partners/types';

// Turns each IN1 line into a FHIR Coverage, which says that one patient has this insurance. It saves nothing.
// It trusts the message, because MessageValidator has already checked it.
// FHIR requires a beneficiary, the patient. The type leaves it out because the bot adds it after it saves the patient.
export function mapCoverages(message: Hl7Message, partner: PartnerConfig): Omit<Coverage, 'beneficiary'>[] {
  // A message can have no IN1 line, one, or several. getSegment would return only the first.
  return message.getAllSegments('IN1').map((in1) => ({
    resourceType: 'Coverage',
    // IN1-36, policy number: FSH-DEMO-POLICY-0001
    identifier: [{ system: `${partner.idBaseUrl}/policy-number`, value: readField(in1, 36) }],
    status: 'active',
    payor: [mapInsurer(in1, partner)],
    class: mapPlan(in1),
  }));
}

// IN1-3, insurance company ID: DEMO-PAYER-01, and IN1-4, its name: Example Health Plan
// We save the name and ID here, and don't create an Organization record.
function mapInsurer(in1: Hl7Segment, partner: PartnerConfig): Reference<Organization> {
  return {
    type: 'Organization',
    identifier: { system: `${partner.idBaseUrl}/payer-id`, value: readField(in1, 3) },
    display: readField(in1, 4),
  };
}

// IN1-2, plan ID: DEMO-PLAN-01
function mapPlan(in1: Hl7Segment): CoverageClass[] | undefined {
  const planId = readField(in1, 2);
  // FHIR keeps the plan in a list called class. The type says which kind of entry this one is.
  const type = { coding: [{ system: 'http://terminology.hl7.org/CodeSystem/coverage-class', code: 'plan' }] };
  return planId ? [{ type, value: planId }] : undefined;
}
