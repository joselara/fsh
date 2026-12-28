import type { PartnerConfig } from './types';

// The clinic that sends the two sample messages in test/fixtures.
// It uses HL7's gender codes, so it has no list of its own.
export const demoClinic: PartnerConfig = {
  sendingApp: 'DEMOEHR',
  sendingFacility: 'DEMOCLINIC',
  idIssuer: 'FSHDEMO',
  idBaseUrl: 'https://example.org/fshdemo',
  visitClasses: new Map([
    ['I', 'IMP'], // inpatient
    ['O', 'AMB'], // outpatient, which FHIR calls ambulatory
    ['E', 'EMER'], // emergency
  ]),
};
