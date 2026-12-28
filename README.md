# HL7 v2 ADT to FHIR bot

A Medplum Bot that reads one HL7 v2 message, `ADT^A01` (admit) or `ADT^A08` (update), and saves it as a FHIR `Patient`, `Encounter`, and `Coverage`.

**Status:** in progress. The bot checks a message, saves the patient, the visit, and the insurance, and replies. Some acceptance tests, `DESIGN.md`, and the rest of this README are still to come. [spec.md](spec.md) has the mapping, the decisions, and the acceptance tests.

## Run it

Needs Node 22.18 or later in the 22.x line, or Node 24.2 or later.

```bash
npm ci
npm test
npm run typecheck
```

The tests use `MockClient`, Medplum's fake server, so you don't need a Medplum account.
