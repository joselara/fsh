# HL7 v2 ADT to FHIR bot

A Medplum Bot that reads one HL7 v2 message, `ADT^A01` (admit) or `ADT^A08` (update), and saves it as a FHIR `Patient`, `Encounter` (the visit), and `Coverage` (the insurance).

**Status:** the bot and its tests are done. [SPEC.md](SPEC.md) has the field mapping, the decisions, and the acceptance tests. [DESIGN.md](DESIGN.md) has the plan for adding more clinics.

## Run it

Needs Node 22.18 or later in the 22.x line, or Node 24.2 or later.

```bash
npm ci
npm test
npm run typecheck
```

The tests use `MockClient`, Medplum's fake server, so you don't need a Medplum account.

## How it works

1. **Check the whole message** (`src/validator.ts`). If anything is wrong, the bot saves nothing and the reply lists every problem.
2. **Build the records** (`src/mappers/`). There is one mapper each for the patient, the visit, and the insurance.
3. **Save the patient, then the visit, then the insurance** (`src/save.ts`). A replay updates the same records, and an older message never overwrites newer data.
4. **Log one line and reply** (`src/bot.ts`). The log has only the outcome, the message ID, and Medplum's resource IDs.

| Reply | Meaning | What the clinic does |
|---|---|---|
| `AA` | Accepted | Nothing |
| `AE` | The message has a problem | Fix it and send it again |
| `AR` | We could not save it | Send the same message again |

What each clinic does differently is in its own file in `src/partners/`.

## Assumptions

- **Node 22 is fine.** The assignment says "Node 20+", and Medplum 5.3.1 needs at least 22.18.
- **"Do not partially write resources" is about bad messages.** If the server fails partway, some records can stay saved until the message is sent again.
- **The patient's ID is the one marked `MR`** (medical record number) that the clinic issued.
- **A time with no time zone is UTC.** The samples don't say where the clinic is.
- **A discharge time on an A01 or A08 means the visit is finished.**
- **The clinic sends `I`, `O`, or `E` as the patient class** (PV1-2). We reject any other code, because FHIR requires a class and we would be guessing.
- **The plan ID (IN1-2) goes in `Coverage.class`.** Many patients share a plan, so it can't identify one patient's insurance.
- **Message IDs hold no patient data,** because we log them.

## Known bugs

I confirmed these after the build, by sending more messages through the bot. In each one, the bot saves something wrong or skips an update, and still replies `AA` (accepted).

I opened a separate pull request for each fix, with tests. I left them unmerged on purpose, so the code on `main` stays as I submitted it:

- Bug 1: [Reject a visit number that belongs to another patient](https://github.com/joselara/fsh/pull/4)
- Bug 2: [Reject a message with more than one header, patient, or visit](https://github.com/joselara/fsh/pull/1)
- Bugs 3 and 4: [Keep a finished visit finished when the discharge time is blank](https://github.com/joselara/fsh/pull/3)
- Bug 5: [Reject a time zone offset that cannot exist](https://github.com/joselara/fsh/pull/2)
- Bug 6 has no fix yet.

| # | What is wrong | Why |
|---|---|---|
| 1 | A visit can move from one patient to another | We match a visit on its number only, and never check that the saved visit belongs to the same patient |
| 2 | Two messages sent as one are accepted, and the second patient's insurance can be saved under the first patient | We read the first patient line but every insurance line, and never check that there is only one patient |
| 3 | An update with a blank discharge time reopens a finished visit | We treat a blank discharge time as "not discharged", but in HL7 blank means "no change" |
| 4 | A discharge with a blank location leaves the saved room `active` | The room's status is only set when the message has a location |
| 5 | A time zone that can't exist, such as `+9999`, is accepted, so a message time can be days off and the next real update is skipped | We check that the time zone has four digits, not that it is real |
| 6 | A message time far in the future makes the bot skip every later update for those records | We trust the clinic's clock, and never compare the message time with today |

We would fix 1 and 2 first, because they can put one person's data in another person's record.

## Known limits

These are things we chose or left out, with what we could do about each one.

**Messages at the same moment**

- Two messages for a new patient at the same moment can create two patients. After that, every newer message for that patient gets `AR` until someone merges them. A queue that handles each patient's messages in order would prevent it.
- We read the saved record, then update it. A change made between those two steps is overwritten. A version check on the update (`If-Match`) would catch it.

**Updates and visits**

- An A08 with no visit number is rejected, although HL7 allows it. We could save the patient and skip the visit.
- If the admit and discharge times come in different messages, a visit can end before it starts. We could compare the new time with the saved one.
- HL7 uses `""` to mean "remove this value". We keep the saved value. The mappers would have to tell `""` from a blank field.
- A list, such as phones, is replaced as a whole, so an email that staff added is lost when the clinic sends a phone. We could merge the lists. We already keep other IDs and extensions.

**Dates and times**

- A time with no time zone is read as UTC, even if the clinic is somewhere else. A time zone in the partner config would fix it.
- The check that a discharge is not before the admit ignores time zones, so it can be wrong if the two times have different ones. Comparing them in UTC would fix it.
- A date needs a year, month, and day. HL7 also allows only a year, or a year and month, and we reject those. FHIR allows them too, so we could save them.

**Insurance**

- If a patient has two insurers or two plans with the same policy number, the last one saved replaces the other. Matching on the insurer and plan IDs too would keep them apart.
- Insurance that a clinic stops sending stays `active`. We would need to agree with each clinic on what a missing line means.
- A late message can add an old policy as `active`, if we never saved that policy. Comparing with the patient's message time would catch it.
- An update with a blank insurance company name removes the saved name. We could keep the saved name when the company ID is the same.
- We don't save who holds the policy (IN1-16 and IN1-17) or the plan dates (IN1-12 and IN1-13). All four are blank in both samples.

**Fields and partners**

- Each clinic has one ID issuer and marks its patient ID with `MR`. A clinic that differs needs a new setting in the partner config.
- The bot trusts the sender named in the message (MSH-3 and MSH-4). It doesn't check that this clinic's login sent it. We could compare the two, because Medplum tells the bot which login called it.
- We save only the first name, address, phone, and clinician. We don't save a phone number written as one piece of text in PID-13.1. The mappers could read the rest.
- We save HL7's `&` sub-parts and special codes, such as `\T\` for `&`, as they are. The field reader could decode them.

**Running it**

- When a save fails, our log says which message failed but not why, because Medplum's error text can repeat patient data. We could log a safe error code.
- Medplum counts a rejected message as a successful run, because the bot replied. Alerts have to watch the `outcome` in our log.
- `MockClient` does not behave like a real server in every way, and we have not run the bot on one.

## With more time

1. Run the bot on a real Medplum server.
2. Add a queue that retries failed messages and handles each patient's messages in order.
3. Add a time zone setting for each clinic.

[DESIGN.md](DESIGN.md) has the full plan.

## How I used AI

I used Claude Code. It wrote almost all of the code, tests, and docs. I directed the work, questioned it, and approved each step. This was my first time working with HL7 and FHIR, so I also used it to learn them.

- **How we worked.** We wrote the spec first. Then we built one file at a time, and I approved each one before the next.
- **What I changed.** I asked for simpler names, one file per mapper, all validation in one class, and a separate test file for each mapper. I also questioned whether the partner config was too much. It was, so we cut it down.
- **How I checked it.** I walked through every file line by line, ran the tests as we went, and looked up fields in [Caristix's HL7 definitions](https://hl7-definition.caristix.com/v2/HL7v2.5). I also had the AI break the code on purpose, to see if a test would fail.
- **Where I trusted it least.** I was most careful where code can look right and still mix up patients or lose data. For example, a parent and a child can share one insurance policy, and an address change can arrive before the admit. I also kept asking whether a rule came from HL7 or was our own.
