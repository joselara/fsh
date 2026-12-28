import { escapeSearchValue } from '@medplum/core';
import type { Hl7Message, MedplumClient } from '@medplum/core';
import type { Coverage, Encounter, Patient } from '@medplum/fhirtypes';
import { readField, toFhirTime } from './helpers';

// FHIR has no field for the message time, so we store it in an extension, FHIR's way to add one.
// The URL is only a label.
const MESSAGE_TIME_URL = 'https://example.org/fhir/StructureDefinition/message-time';

export interface SaveResult {
  reference: string; // "Patient/123", with Medplum's ID
  skipped: boolean; // true if the saved record came from a newer message, so we changed nothing
}

// Saves one record from the message. Updates the record that has the same identifier, or creates it if there is none.
export async function save(
  medplum: MedplumClient,
  message: Hl7Message,
  record: Patient | Encounter | Coverage
): Promise<SaveResult> {
  // The mappers always set one identifier: the ID, and a system that says who issued it
  const { system, value } = record.identifier?.[0] ?? {};
  // In a FHIR search a comma means "or", so without escaping "1,2" would find patient 1
  const search = new URLSearchParams({ identifier: escapeSearchValue(`${system}|${value}`) });
  if (record.resourceType === 'Coverage') {
    // A family can share a policy number, and a Coverage belongs to one patient. So we match on the patient too.
    search.set('beneficiary', record.beneficiary.reference as string); // "Patient/123", set by the caller
  }
  const saved = await medplum.searchOne(record.resourceType, search);

  const messageTime = toFhirTime(readField(message.header, 7) ?? ''); // MSH-7, "2026-11-10T09:00:00.000Z"
  const savedTime = saved?.extension?.find((extension) => extension.url === MESSAGE_TIME_URL)?.valueDateTime;
  // Skip a late message, so old data never replaces newer data. An equal time is not late, so a replay still works.
  // toFhirTime always returns UTC in the same format, so comparing the text compares the times.
  if (saved && savedTime && messageTime && messageTime < savedTime) {
    return { reference: `${saved.resourceType}/${saved.id}`, skipped: true };
  }

  const isSavedVisit = record.resourceType === 'Encounter' && saved?.resourceType === 'Encounter';
  const sent = isSavedVisit ? mergeVisit(saved, record) : record;
  // An update replaces the whole record. So we start from the saved one and put the clinic's fields on top.
  // A blank field is undefined, and in HL7 blank means "no change", so we take it out first.
  const sentFields = Object.fromEntries(Object.entries(sent).filter(([, field]) => field !== undefined));
  const otherExtensions = saved?.extension?.filter((extension) => extension.url !== MESSAGE_TIME_URL) ?? [];
  const merged = {
    ...saved,
    ...sentFields,
    identifier: saved?.identifier ?? record.identifier, // the saved list has our ID, and maybe others from staff
    meta: { ...saved?.meta, source: sourceUrl(message) },
    extension: [...otherExtensions, { url: MESSAGE_TIME_URL, valueDateTime: messageTime }],
  } as Patient | Encounter | Coverage;

  // A conditional update: the server looks for the identifier again, then updates or creates in the same request
  const result = await medplum.upsertResource(merged, search);
  return { reference: `${result.resourceType}/${result.id}`, skipped: false };
}

// A visit's admit and discharge times share one field, so a blank one needs its own check to keep the saved one.
// Once a visit has a discharge time, it stays finished. HL7 cancels a discharge with another message, A13,
// which we don't support yet.
function mergeVisit(saved: Encounter, sent: Encounter): Encounter {
  const start = sent.period?.start ?? saved.period?.start;
  const end = sent.period?.end ?? saved.period?.end;
  if (!end) {
    return sent; // not discharged, so there is nothing more to keep
  }
  // The patient has left, so no room is "active", even one that this message didn't send
  const location = (sent.location ?? saved.location)?.map((place) => ({ ...place, status: 'completed' as const }));
  return { ...sent, status: 'finished', period: { start, end }, location };
}

// Says which message a record came from: https://example.org/hl7v2/DEMOEHR/DEMOCLINIC/FSH-DEMO-MSG-0001
// Two clinics can both send a message 1, so the sender is part of it.
function sourceUrl(message: Hl7Message): string {
  const parts = [3, 4, 10].map((field) => readField(message.header, field) ?? ''); // MSH-3, MSH-4, and MSH-10
  // Encoding keeps a space or a slash in a value from breaking the URL
  return ['https://example.org/hl7v2', ...parts.map(encodeURIComponent)].join('/');
}
