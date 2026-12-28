import type { Hl7Message } from '@medplum/core';
import { findPatientId, readField, toFhirTime } from './helpers';
import type { PartnerConfig } from './partners/types';

// Checks the whole message before we save anything.
// A problem names the field and never its value, because the value can be patient data.
export class MessageValidator {
  private readonly message: Hl7Message;
  private readonly partner: PartnerConfig | undefined;

  // `partner` is the sender's config, from findPartner. It is undefined if we don't know the sender.
  constructor(message: Hl7Message, partner: PartnerConfig | undefined) {
    this.message = message;
    this.partner = partner;
  }

  // Returns every problem, so the clinic can fix them all at once. An empty list means the message can be saved.
  validate(): string[] {
    // The other checks need the sender's config
    if (!this.partner) {
      return this.checkHeader();
    }
    return [
      ...this.checkHeader(),
      ...this.checkPatient(this.partner),
      ...this.checkVisit(this.partner),
      ...this.checkInsurance(),
    ];
  }

  // MSH, the header line
  private checkHeader(): string[] {
    const problems: string[] = [];
    const msh = this.message.header;

    // Two messages sent as one could save the second patient's insurance under the first patient
    if (this.message.getAllSegments('MSH').length > 1) {
      problems.push('MSH (header line) appears more than once. Send one message at a time');
    }

    const kind = readField(msh, 9, 1); // MSH-9.1, "ADT"
    const event = readField(msh, 9, 2); // MSH-9.2, "A01"
    if (kind !== 'ADT' || (event !== 'A01' && event !== 'A08')) {
      // No ^ in this text. The reply is HL7 too, so a ^ would split it.
      problems.push('MSH-9 (message type) must be ADT A01 or ADT A08');
    }
    if (!this.partner) {
      problems.push('MSH-3 and MSH-4 (sending app and facility) are not a sender we know');
    }
    if (!readField(msh, 10)) {
      problems.push('MSH-10 (message ID) is missing');
    }

    const messageTime = readField(msh, 7); // MSH-7, "20261110090000"
    // 12 digits is year to minute. A date alone would count as midnight, so a new message could look late.
    if (!messageTime || !toFhirTime(messageTime) || !/^\d{12}/.test(messageTime)) {
      problems.push('MSH-7 (message time) must be a real date with hours and minutes');
    }
    return problems;
  }

  // PID, the patient line
  private checkPatient(partner: PartnerConfig): string[] {
    const pid = this.message.getSegment('PID');
    if (!pid) {
      return ['PID (patient line) is missing'];
    }

    const problems: string[] = [];
    if (this.message.getAllSegments('PID').length > 1) {
      problems.push('PID (patient line) appears more than once');
    }
    if (!readField(pid, 3)) {
      problems.push('PID-3 (patient ID) is missing');
    } else if (!findPatientId(pid, partner)) {
      problems.push('PID-3 (patient ID) has no MR number from an issuer we know');
    }

    const birthDate = readField(pid, 7); // PID-7, "19850520"
    if (birthDate && !toFhirTime(birthDate)) {
      problems.push('PID-7 (birth date) is not a real date');
    }
    return problems;
  }

  // PV1, the visit line
  private checkVisit(partner: PartnerConfig): string[] {
    const pv1 = this.message.getSegment('PV1');
    if (!pv1) {
      return ['PV1 (visit line) is missing'];
    }

    const problems: string[] = [];
    if (this.message.getAllSegments('PV1').length > 1) {
      problems.push('PV1 (visit line) appears more than once');
    }
    const visitClass = readField(pv1, 2)?.toUpperCase(); // PV1-2, "I"
    if (!visitClass || !partner.visitClasses.has(visitClass)) {
      problems.push('PV1-2 (patient class) is missing or not a code we know');
    }

    if (!readField(pv1, 19)) {
      problems.push('PV1-19 (visit number) is missing');
    } else if (readField(pv1, 19, 4) !== partner.idIssuer) {
      problems.push('PV1-19.4 (who issued the visit number) is not an issuer we know');
    }

    const admitTime = readField(pv1, 44); // PV1-44, "20261110090000"
    const dischargeTime = readField(pv1, 45); // PV1-45, blank in both samples
    if (admitTime && !toFhirTime(admitTime)) {
      problems.push('PV1-44 (admit time) is not a real date');
    }
    if (dischargeTime && !toFhirTime(dischargeTime)) {
      problems.push('PV1-45 (discharge time) is not a real date');
    } else if (admitTime && dischargeTime && isBefore(dischargeTime, admitTime)) {
      problems.push('PV1-45 (discharge time) is before PV1-44 (admit time)');
    }
    return problems;
  }

  // IN1, the insurance lines. There can be none, one, or several.
  private checkInsurance(): string[] {
    const problems: string[] = [];
    // getSegment would return only the first line
    for (const [i, in1] of this.message.getAllSegments('IN1').entries()) {
      if (!readField(in1, 3)) {
        problems.push(`IN1-3 (insurance company ID) is missing on insurance line ${i + 1}`);
      }
      if (!readField(in1, 36)) {
        problems.push(`IN1-36 (policy number) is missing on insurance line ${i + 1}`);
      }
    }
    return problems;
  }
}

// Compares only the digits both times have, so a discharge on 20261110 is not before an admit at 20261110090000.
// Known limit: it ignores time zones, so two times sent with different zones can compare wrong.
function isBefore(first: string, second: string): boolean {
  const firstDigits = first.replace(/\D.*/, ''); // "20261110090000-0600" becomes "20261110090000"
  const secondDigits = second.replace(/\D.*/, '');
  const length = Math.min(firstDigits.length, secondDigits.length);
  return firstDigits.slice(0, length) < secondDigits.slice(0, length);
}
