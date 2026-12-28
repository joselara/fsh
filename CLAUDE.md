# HL7 v2 ADT to FHIR bot

A Medplum Bot that reads one HL7 v2 message (`ADT^A01` or `ADT^A08`) and saves it as FHIR R4 resources.

Read the spec first: @SPEC.md. It has the mapping, the decisions, the acceptance tests, and the build order.

## Commands

Needs Node 22.18 or later in the 22.x line, or Node 24.2 or later.

```bash
npm ci
npm test
npm run typecheck
```

## Rules

- Never log patient data or put it in an error. Log message IDs and resource IDs only. An error names the field, not its value.
- Validate the whole message before the first save. A bad message saves nothing.
- Save with a conditional update on identifier (system and value), never a plain create.
- Keep all validation in `src/validator.ts`. The one exception is `belongsToAnotherPatient` in `src/save.ts`, because it has to ask the server. Mappers only build records.
- Put partner differences in that partner's file in `src/partners/`, not in the mappers or the validator.
- Use only synthetic data. Don't edit the two samples in `test/fixtures/`.
- Name the HL7 field next to where the code reads it, such as `// PID-5, name`.

## Before you finish

- Add or update a test for any change in behavior, with its ID from the spec.
- Run `npm test` and `npm run typecheck`.
- If the behavior changed, update `SPEC.md` in the same change.
