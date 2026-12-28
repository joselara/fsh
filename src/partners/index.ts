import { demoClinic } from './demo-clinic';
import type { PartnerConfig } from './types';

// To add a clinic, write its config file and add it to this list.
const partners: PartnerConfig[] = [demoClinic];

// Finds the clinic that sent the message, or returns undefined if we don't know the sender.
export function findPartner(app: string | undefined, facility: string | undefined): PartnerConfig | undefined {
  return partners.find((partner) => partner.sendingApp === app && partner.sendingFacility === facility);
}
