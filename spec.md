# Spec: HL7 v2 ADT messages to FHIR

Status: steps 1 to 4 of the build order are done, and step 5 needs only its acceptance tests and the insurance fields in AT-16. The bot rejects a bad message, and saves the patient, the visit, and the insurance from a good one. This file says what we will build and how we will know it works.

## 1. Goal

A partner clinic's EHR sends HL7 v2 messages when a patient is admitted or their details change. We write a Medplum Bot that reads one message and saves it as FHIR R4 resources: a `Patient`, an `Encounter` (the visit), and a `Coverage` (the insurance).

The mapping is the easy part. The bot also has to get these right:

1. The same message sent twice creates no duplicates.
2. An older message that arrives late does not overwrite newer data.
3. A bad message saves nothing.
4. No patient data reaches the logs.

## 2. Scope

**In scope**

- `ADT^A01` (admit) and `ADT^A08` (update patient information), one message at a time, as ER7 text.
- One partner, the demo clinic in the sample messages.
- Tests on `MockClient`, Medplum's fake server.
- `README.md` and `DESIGN.md`.

**Out of scope**

- Every other message type. The bot rejects them.
- Part 3 of the assignment (`Subscription`, `AuditEvent`, or `Provenance`).
- Deploying to a real Medplum server.
- Queues, retries, and alerts. `DESIGN.md` covers them as a proposal.
- Creating `Practitioner`, `Organization`, or `Location` records. We save a name, and an ID where we have one.

## 3. Requirements

| ID | Requirement | Acceptance tests |
|---|---|---|
| R1 | Accept `ADT^A01` and `ADT^A08`. Reject everything else with a clear error | AT-1, AT-5, AT-11, AT-20 |
| R2 | Map PID to `Patient`, PV1 to `Encounter`, and IN1 (optional) to `Coverage` | AT-1, AT-2, AT-3, AT-12 to AT-16, AT-19, AT-33 |
| R3 | Replaying a message creates no duplicates. Save with a conditional update on identifier (system and value) | AT-4, AT-9, AT-10, AT-18 |
| R4 | An A08 updates the existing records | AT-5, AT-8, AT-35 |
| R5 | Messages that arrive out of order are handled, and the rule is documented | AT-6, AT-7, AT-34 |
| R6 | Missing PID-3, an unsupported type, or malformed HL7 returns a clear error and saves nothing | AT-20 to AT-30 |
| R7 | Every record can be traced to its message (MSH-10, sending app, sending facility) | AT-17 |
| R8 | Logs hold message IDs and resource IDs only | AT-31, AT-32 |
| R9 | Tests use `MockClient` and cover the happy path, replay, update, and at least two failure cases | All |

## 4. How the bot works

1. **Read.** Medplum's `Hl7Message.parse` splits the text. We do not write a parser.
2. **Find the partner** by sending app and facility (MSH-3 and MSH-4).
3. **Validate the whole message.** `MessageValidator` returns a list of every problem. If the list is not empty, the bot stops here and saves nothing.
4. **Map.** One mapper per record. The mappers trust that the message is valid, and they save nothing.
5. **Save in order:** the patient, then the visit, then each insurance line. The visit and insurance point to the saved patient.
6. **Log one line and reply.**

The reply is an HL7 ACK, the standard acknowledgement message. The bot always replies and never throws.

| Reply | Meaning | What the clinic does |
|---|---|---|
| `AA` | Accepted | Nothing |
| `AE` | The message has one or more problems. There is one `ERR` line for each, with the text in `ERR-8` | Fix it and send it again |
| `AR` | We could not save it | Send the same message again |

An error names the field, such as `PID-3 (patient ID) is missing`. It never repeats the value.

### Files

| File | What it does |
|---|---|
| `src/bot.ts` | The function Medplum calls. Runs the steps, logs, and replies |
| `src/helpers.ts` | Reads one field, date, or time, and picks the patient ID. The validator and the mappers both use it, so they can't disagree. It also removes blanks from a list, for the mappers |
| `src/validator.ts` | The `MessageValidator` class. All validation is here |
| `src/partners/types.ts` | The `PartnerConfig` interface: what we agree with each clinic |
| `src/partners/demo-clinic.ts` | The demo clinic's values |
| `src/partners/index.ts` | Lists the partners and finds the one that sent the message |
| `src/mappers/patient.ts` | Turns PID into a `Patient` |
| `src/mappers/encounter.ts` | Turns PV1 into an `Encounter` |
| `src/mappers/coverage.ts` | Turns each IN1 line into a `Coverage` |
| `src/save.ts` | Checks for a late message, merges, and does the conditional update |
| `test/bot.test.ts` | Sends whole messages through the bot |
| `test/save.test.ts` | Tests `src/save.ts` on `MockClient` |
| `test/patient.test.ts`, `test/encounter.test.ts`, `test/coverage.test.ts` | One test file per mapper |
| `test/messages.ts` | Reads the two samples and changes one field at a time, for the tests |
| `test/smoke.test.ts` | Proves that the test setup can catch duplicates |
| `test/setup.ts` | Loads the FHIR definitions that `MockClient` needs to search by identifier |
| `test/fixtures/` | The two sample messages, unchanged |

### The validator

`MessageValidator` takes the message and the sender's config. Its one public method, `validate()`, returns a list of problems. Inside, there is one check per part of the message:

| Check | Rejects |
|---|---|
| Header (MSH) | An unsupported type, an unknown sender, a missing message ID, or a message time we can't use |
| Patient (PID) | No PID line, no patient ID we can use, or a birth date that is not real |
| Visit (PV1) | No PV1 line, an unknown patient class, no visit number we can use, a time that is not real, or a discharge before the admit |
| Insurance (IN1) | No policy number or no insurance company ID. The error says which insurance line |

If the sender is unknown, only the header is checked, because the other checks need the sender's config. Text that is not HL7 never reaches the validator. The bot rejects it in step 1.

### The partner config

Each clinic has one file with these values. The mappers and the validator read them from there, so a new clinic does not change either one.

- The sending app and facility (MSH-3 and MSH-4).
- The clinic's name as the issuer of its IDs (PID-3.4, PV1-7.9, and PV1-19.4), `FSHDEMO` for the demo clinic.
- The start of every `identifier.system`, `https://example.org/fshdemo`. We add the kind of ID, such as `/patient-id`.
- The patient class codes (PV1-2) it sends, and what each one becomes in FHIR.
- Optional: its own gender codes (PID-8). Without them, the patient mapper uses HL7's codes (D12).

**Possible addition, after the first version works:** an optional time zone name, such as `America/Chicago`. HL7 v2.5 says a time with no zone is the sender's local time, so each clinic can need its own. Until we add it, we read those times as UTC (D9). A name is better than a fixed offset such as `-0600`, because an offset ignores daylight saving.

## 5. Mapping

The sample column is from `adt_a01.hl7`. The patient class codes and `identifier.system` values are the demo clinic's. A blank optional field is left out of the record. HL7's `""` (two quote marks) counts as blank.

### Header (MSH)

| Field | Sample | Use |
|---|---|---|
| MSH-3, MSH-4 | `DEMOEHR`, `DEMOCLINIC` | Finds the partner. Part of `meta.source` |
| MSH-7 | `20261110090000` | The message time. Decides which message is newer |
| MSH-9 | `ADT^A01` | The message type |
| MSH-10 | `FSH-DEMO-MSG-0001` | The message ID. Part of `meta.source`, and in the log |

### Patient (PID)

| Field | Sample | FHIR |
|---|---|---|
| PID-3 | `FSH-DEMO-PAT-0001^^^FSHDEMO^MR` | `identifier`, system `https://example.org/fshdemo/patient-id`, type `MR` |
| PID-5 | `Sampleton^Alex^J` | `name`, family `Sampleton`, given `Alex`, `J` |
| PID-7 | `19850520` | `birthDate`, `1985-05-20` |
| PID-8 | `U` | `gender`, `unknown` |
| PID-11 | `100 Example Ave^^Testville^IL^60601^USA^H` | `address`, use `home` |
| PID-13 | `^PRN^PH^^1^202^5550101` | `telecom`, `+1 202 5550101`, use `home` |

- PID-3 can hold several IDs. We use the one marked `MR` (medical record number) from the clinic's own issuer.
- Gender, by default: M is `male`, F is `female`, O, A, and N are `other`, and U is `unknown`. A clinic's own list replaces this one. A code that is not on the list is `unknown`.

### Encounter (PV1)

| Field | Sample | FHIR |
|---|---|---|
| PV1-2 | `I` | `class`, `IMP`. O is `AMB` and E is `EMER` |
| PV1-3 | `NORTH^101^1^DEMOHOSP` | `location`, `DEMOHOSP, NORTH, room 101, bed 1`. Its status is `active`, or `completed` after a discharge |
| PV1-7 | `DEMO-CLINICIAN-01^Example^Morgan^^^^^^FSHDEMO` | `participant`, the attending clinician, by name (`Morgan Example`) and ID, system `https://example.org/fshdemo/clinician-id` |
| PV1-19 | `FSH-DEMO-VISIT-0001^^^FSHDEMO^VN` | `identifier`, system `https://example.org/fshdemo/visit-number`, type `VN` |
| PV1-44 | `20261110090000` | `period.start` |
| PV1-45 | blank | `period.end`. If present, `status` is `finished`. If blank, `in-progress` |

We don't match on the clinician's ID. If we don't know who issued it, we save only the name.

### Coverage (IN1)

| Field | Sample | FHIR |
|---|---|---|
| IN1-2 | `DEMO-PLAN-01` | `class`, with type `plan` |
| IN1-3, IN1-4 | `DEMO-PAYER-01`, `Example Health Plan` | `payor`, by name and ID, system `https://example.org/fshdemo/payer-id` |
| IN1-36 | `FSH-DEMO-POLICY-0001` | `identifier`, system `https://example.org/fshdemo/policy-number` |

`status` is always `active`. `beneficiary` is the saved patient. A message can have several IN1 lines, and each one becomes a `Coverage`.

### On every record

- `meta.source`: `https://example.org/hl7v2/DEMOEHR/DEMOCLINIC/FSH-DEMO-MSG-0001`
- An extension with the message time, `https://example.org/fhir/StructureDefinition/message-time`

The `example.org` addresses are labels. They do not open.

## 6. Decisions

| # | Decision | Why | Cost |
|---|---|---|---|
| D1 | An A08 that arrives before its A01 creates the records. When the older A01 arrives, it is skipped. We compare MSH-7 with the time on each saved record. An equal time is saved, and so is a message for a record that has no message time, such as one that staff created | We keep the newest data, and replays still work | A late message can't fill in a field that the newer one left blank |
| D2 | Save in order, not in one FHIR transaction | [Medplum's docs](https://www.medplum.com/docs/fhir-datastore/fhir-batch-requests) say hosted Medplum does not support atomic transactions. In order, a visit is never saved without its patient | If the server fails partway, some records are saved until the message is sent again |
| D3 | Always reply, never throw. `AE` means fix it, and `AR` means send it again | Medplum's Agent, which connects a clinic's network to Medplum, sends the clinic nothing if a bot throws | Medplum counts a rejected message as a successful run, so alerts must watch our log |
| D4 | Reject a message when we can't identify the patient, visit, or policy | We match on those IDs. A guess could update the wrong patient or create duplicates | An A08 with no visit number is rejected, although HL7 allows it |
| D5 | Match insurance on policy number and patient | A family can share a policy, and a `Coverage` belongs to one patient | One patient with two insurers, or two plans, that use the same policy number gets one record |
| D6 | On an update, the clinic's fields go on top of the saved record. A blank field keeps the saved value | An update replaces the whole record in FHIR. HL7 says blank means "no change" | Lists such as `telecom` are replaced as a whole. The exceptions are `identifier` and `extension`. A visit's `period` keeps the saved admit time when the new one is blank |
| D7 | Reject a PV1-2 code we don't know | FHIR requires a class, and we would be guessing | The clinic has to wait until we add the code to its config |
| D8 | MSH-7 must have at least hours and minutes | A date alone would count as midnight, so a new message could look late and be skipped | A clinic that sends only a date is rejected |
| D9 | A time with no time zone is read as UTC for now. A time that has its own offset keeps it | The samples don't say where the clinic is | Times are wrong for a clinic in another zone that sends local time. The time zone setting in section 4 would fix it |
| D10 | One validator class checks the whole message before any mapping | All the rules are in one place, and the clinic sees every problem at once | The validator and the mappers read some of the same fields. They share the readers in `src/helpers.ts` so they agree |
| D11 | One config file per partner, in TypeScript | A new clinic is a new file, and it does not compile if a required setting is missing | Changing a setting needs a code change and a deploy. The config has only the settings we need today, so a partner that differs in a new way needs a new setting |
| D12 | Gender codes are optional in a partner's config. Without them, we use HL7's codes. Patient class codes stay required | Most clinics should not have to repeat a standard list. An unknown class rejects the message, so we agree on that list with each clinic | A clinic that uses a standard code in its own way is mapped wrong until someone notices, so we ask during setup |
| D13 | Each mapper and `src/save.ts` have their own test file. The validator is tested through the bot | A failure points to one file, and small cases are easier to read than whole messages | A test of one file doesn't show that the bot uses it correctly, so AT-1 to AT-7 still send whole messages |

## 7. Acceptance tests

"A01" and "A08" are the two sample messages. Any other value is invented for the test.

Most tests send a message through the whole bot, then check the reply and what is on the server. They are in `test/bot.test.ts`. Two groups test one file directly (D13):

- AT-8, AT-10, AT-18, AT-34, and AT-35 call `save`, and are in `test/save.test.ts`.
- AT-12 to AT-15, AT-19, and AT-33 call one mapper, and are in that mapper's test file.

A test file can also have smaller tests with no ID.

### Saving

| ID | Given | When | Then |
|---|---|---|---|
| AT-1 | An empty server | A01 arrives | `AA`. One `Patient`, one `Encounter`, one `Coverage`, with the values in section 5. Each one passes `validateResource` |
| AT-2 | An empty server | A01 without its IN1 line arrives | `AA`. One patient, one visit, no insurance |
| AT-3 | An empty server | A01 with a second IN1 line and another policy number arrives | `AA`. Two `Coverage` records |
| AT-4 | A01 is saved | A01 arrives again | `AA`. Still one of each, and nothing is skipped |
| AT-5 | A01 is saved | A08 arrives | `AA`. Still one of each. The address is `200 Example Blvd`, the phone is `+1 202 5550102`, and the room is 102 |
| AT-6 | An empty server | A08 arrives, then the older A01 | Both `AA`. A08 creates the records. A01 changes nothing, and the log lists all three as skipped |
| AT-7 | A08 is saved | The older A01 arrives with another visit number | `AA`. The new visit is saved. The patient still has the A08 address |
| AT-8 | A01 is saved, and staff add a language and another ID to the patient | A08 arrives with a blank address | The saved address, the language, and the other ID are still there |
| AT-9 | A01 is saved | Another patient arrives on the same policy number, and both messages are replayed | Two patients, two visits, two insurance records |
| AT-10 | A patient has the same number from another issuer | A01 arrives | The other patient is unchanged, and a new one is created |
| AT-11 | An empty server | A01 arrives with `\r` line endings, already parsed by Medplum | `AA`. One of each |
| AT-34 | Staff created the patient, so it has no message time | A01 arrives | The same patient is updated |
| AT-35 | A01 is saved | A08 arrives with a discharge time and a blank admit time | The visit is `finished`, and still has its admit time |

### Mapping details

| ID | Input | Expected |
|---|---|---|
| AT-12 | PV1-45 is `20261112150000`, or only the admit date, `20261110` | The visit is `finished`. `period.end` is `2026-11-12T15:00:00.000Z`, or `2026-11-10` |
| AT-13 | PID-8 is `F`, `A`, `ZZ`, or blank | `female`, `other`, `unknown`, or left out |
| AT-14 | PV1-2 is `O`, `E`, or a lowercase `o` | `AMB`, `EMER`, or `AMB` |
| AT-15 | PID-3 holds several IDs | The patient has only the known `MR` number |
| AT-16 | Every optional field is blank | `AA`. The records have no empty fields |
| AT-17 | Any saved message | Every record has `meta.source` with the app, facility, and message ID, and the message time |
| AT-18 | Patient `1` is saved, then PID-3 is `1,2` | Two patients. In a FHIR search a comma means "or", so we escape it |
| AT-19 | The clinician's ID is from an unknown issuer | The name is saved without the ID |
| AT-33 | The clinic has its own gender list, where `1` is `male`. PID-8 is `1`, then `M` | `male`, then `unknown`, because the clinic's list replaces the default |

### Rejected messages

| ID | Input |
|---|---|
| AT-20 | A type other than A01 or A08, such as `ADT^A03` |
| AT-21 | Text that is not HL7: `Hello`, `MSHello`, or empty |
| AT-22 | PID-3 is blank, `""`, or spaces |
| AT-23 | PID-3 has no `MR` number from an issuer we know |
| AT-24 | The sender is unknown |
| AT-25 | MSH-10 is missing, or MSH-7 is missing, not a real date, or has no hours and minutes |
| AT-26 | The PID or PV1 line is missing |
| AT-27 | PV1-2 is missing or an unknown code, or PV1-19 is missing or from an unknown issuer |
| AT-28 | PID-7, PV1-44, or PV1-45 is not a real date, or PV1-45 is before PV1-44 |
| AT-29 | IN1-3 or IN1-36 is missing on the second insurance line. The error says line 2 |
| AT-30 | PID-3 is blank and PV1-2 is an unknown code. The reply lists both problems |

For each one, the reply is `AE` with an error that names the field or says the text is not HL7. No save is attempted, and the server stays empty.

### Logs and server failures

| ID | Given | When | Then |
|---|---|---|---|
| AT-31 | An empty server | One good message and one bad one arrive | The log has one line for each, with only the outcome, the message ID, and Medplum's resource IDs |
| AT-32 | The server fails on the patient, the visit, or the insurance, with an error that repeats the patient's name | A01 arrives, then again once the server works | First `AR`, with no patient data in the reply or the log. Then `AA`, with one of each |

## 8. Known limits

We collect these here while we build. In step 7 the list moves to the README, with what we would do about each one, and this section becomes a link to it. That way there is only one list.

- Two messages for a new patient at the same moment can create two patients. After that, every newer message for that patient gets `AR`, because the server can't tell which one to update, until someone merges them. A queue that handles each patient's messages in order would prevent it.
- We read the saved record, then update it. A change made between those two steps, by staff or by another message, is overwritten. A version check on the update (`If-Match`) would catch it.
- An A08 with a blank discharge time reopens a finished visit.
- If the admit and discharge times come in different messages, a visit can end before it starts. We compare the two only when they are in the same message.
- HL7 uses `""` to mean "remove this value". We keep the saved value.
- A time with no time zone is read as UTC, even if the clinic is somewhere else. A time zone in the partner config would fix it.
- The check that a discharge is not before the admit ignores time zones. If the two times are sent with different zones, it can be wrong.
- If a patient has two insurers or two plans with the same policy number, the last one saved replaces the other, even when both are in one message. Making the insurer and plan IDs part of the identifier we match on would keep them apart. An exact repeat of a line is harmless.
- Insurance that a clinic stops sending stays `active`. A message lists the insurance it has, and we don't treat a missing line as an ended policy.
- A late message can add an old policy as `active`, if we never saved that policy. There is no saved record to compare its time with.
- An update with a blank insurance company name (IN1-4) removes the saved name. The ID and the name are in one list, `payor`, and we replace a list as a whole (D6).
- We don't save who holds the policy (IN1-16 and IN1-17) or the plan dates (IN1-12 and IN1-13). All four are blank in both samples.
- Each clinic has one ID issuer and marks its patient ID with `MR`. A clinic that differs needs a new setting in the partner config.
- We save only the first name, address, and phone in PID-5, PID-11, and PID-13, and the first clinician in PV1-7. A phone number written as one piece of text in part 1 of PID-13 is not saved, because we read parts 5 to 7.
- HL7 can split a part into smaller ones with `&`, and can write a special character as a code, such as `\T\` for `&`. We save both as they are, so a street can read `100 Main St&Main St&100` (invented).
- A date needs a year, month, and day. HL7 also allows only a year, or a year and month. We reject those.
- When a save fails, our log says which message failed but not why, because Medplum's error text can repeat patient data.
- `MockClient` does not behave like a real server in every way, and we have not run the bot on one.

## 9. Build order

Each step ends with `npm test` and `npm run typecheck` passing.

| Step | What we build | Done when |
|---|---|---|
| 1 | Project setup, `test/setup.ts`, the two samples | A test saves the same patient twice and finds one |
| 2 | `src/helpers.ts`, `src/partners/`, `src/validator.ts`, and `src/bot.ts` with the reply and the log line | AT-20 to AT-30 |
| 3 | `src/save.ts` and `src/mappers/patient.ts`, connected in `src/bot.ts` | AT-8, AT-10, AT-13, AT-15, AT-18, AT-33, AT-34 |
| 4 | `src/mappers/encounter.ts`, connected in `src/bot.ts` | AT-2, AT-7, AT-12, AT-14, AT-16, AT-19, AT-35 |
| 5 | `src/mappers/coverage.ts`, connected in `src/bot.ts` | AT-1, AT-3, AT-4, AT-5, AT-6, AT-9, AT-11, AT-17 |
| 6 | Server failures and the log tests | AT-31, AT-32 |
| 7 | Finish `README.md`, which starts with only the run steps, and move the known limits from section 8 into it | Someone can run the project by following it, and it has everything section 10 lists |
| 8 | `DESIGN.md` | It covers every point below in two pages or less |

**`DESIGN.md` covers:** architecture, mapping strategy for more partners, security, delivery plan with the top 3 risks, one decision record (D2), and the disagreement about storing raw messages.

## 10. Ready to submit

- [ ] Every acceptance test exists and passes, with its ID in the test name.
- [ ] The project installs and runs from a clean copy, following only the README.
- [ ] The README has run steps, assumptions, known limits, what we would do with more time, and how AI was used.
- [ ] `DESIGN.md` is two pages or less.
- [ ] The README, `DESIGN.md`, `CLAUDE.md`, this spec, and the comments agree with the code.
- [ ] Only synthetic data is in the repo.
