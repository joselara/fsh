# Design: adding partner clinics

We plan to add 5 more clinics over the next two quarters. **Only the bot in the [README](README.md) is built,** and it is tested only on Medplum's fake server. Everything else here is a proposal.

## 1. Architecture

**Use the bot, plus the queue in Medplum's Agent. Don't build our own integration service yet.** The Agent is Medplum's program that runs in a clinic's network and passes its HL7 messages to our bot. It has [a queue](https://www.medplum.com/docs/agent/high-throughput-hl7), which is off by default.

- **Retries:** in the Agent's queue. It resends a failed message and keeps each patient's messages in order.
- **Dead-lettering** (setting aside a message we can't process): on our side. The bot first saves a raw copy of every message, so the rejected ones are in one list. Few people can open them, and compliance decides when we delete them.
- **Alerts:** on our log, because Medplum counts a rejected message as a success. We wake someone up when a clinic goes silent or saves keep failing. We check a jump in rejected messages the same day.

**Why:** two engineers who are adding five clinics should not also run a new service full of patient data. The cost is one queue per clinic, on a machine we don't own. We would build our own if a clinic can't run the Agent, or if watching six queues takes too much time.

**Before we turn the queue on:** by default it retries `AE` forever and never retries `AR`, the opposite of what our bot means. We swap the codes and test that on a real Agent, because we have only read Medplum's code. Text that is not HL7 stops at the Agent, so we also watch its errors.

## 2. Mapping strategy

**One shared bot, and one small config file per clinic.** The validator and the mappers never check which clinic sent the message. They read what differs from that clinic's file: who sends the messages, who issues the IDs, and what its codes mean. This part is built.

- **A clinic differs in a new way:** we add a setting with a default, so the other clinics don't change. The first will be a time zone.
- **A setting is not enough:** that clinic's file gets one small function that tidies the message before the shared code reads it.
- **Proof that nothing broke:** every change runs made-up sample messages from every clinic through the whole bot.

## 3. Security

- **Who is calling:** each clinic gets its own `ClientApplication`, an ID and secret that its Agent trades for a short-lived token (OAuth 2.0 client credentials). No person signs in.
- **What it can touch:** the bot runs [with that clinic's access](https://www.medplum.com/docs/agent/access-policy), so the `AccessPolicy` is the real boundary. It allows search, read, create, and update on `Patient`, `Encounter`, and `Coverage`, for that clinic's records only. It can add raw copies but not read them. If a secret is stolen, the other clinics' records stay out of reach.

**A SMART on FHIR app launch** is for a person, not a system. A clinician opens our app from a patient's chart and signs in through the EHR (the authorization code flow). Access would depend on the person and the open patient. We would add a web app. The bot stays the same.

## 4. Delivery plan

In week 1 we ask all five clinics for contracts, network access, and test messages, because those waits are the longest. The weeks are estimates. Each step has about a week of buffer for things we don't control, and weeks 21 to 26 are for clinics that were not ready.

| Weeks | Milestone | Me | Second engineer |
|---|---|---|---|
| 1-4 | Real server and Agent | Bot and queue | Access, deploys |
| 5-8 | First clinic live | Raw copies, launch | Alerts, on-call guide |
| 9-12 | The most different clinic | Time zone, review | Leads, writes steps |
| 13-20 | Four more, two at a time | Two clinics | Two clinics |

**Top 3 risks, and how we find out early**

1. **A clinic's messages are not what we expect.** The worst case is a wrong record with no error. We run test messages early and count the rejected ones. Before going live, the clinic checks a set of saved records.
2. **The queue or the bot fails on a real server.** So we test that first. We stop the server in the middle of a save and send messages out of order.
3. **We wait on other people.** Each clinic has a checklist with a name and date for every item, reviewed every week. If one falls behind, another moves ahead.

## 5. Decision record: save in order, not in one transaction

- **Context:** the visit and the insurance point to the patient, and the server can fail partway.
- **Options:** (1) one FHIR transaction, where everything is saved or nothing is, (2) save in order, or (3) save, and undo our changes after a failure.
- **Decision:** option 2. [Medplum's docs](https://www.medplum.com/docs/fhir-datastore/fhir-batch-requests) say its hosted server does not support transactions, and it gives no warning. With option 3, the undo can fail too.
- **Consequences:** a visit is never saved without its patient. After a failure, some records can stay until the same message is sent again, which completes them without duplicates. The queue would send it. Running our own server with transactions would reopen this.

## 6. Disagreement: store raw messages and map later?

I prefer mapping on arrival, as the bot does today. Staff can use the data right away, and the clinic hears about a bad message. My teammate has a point too: if our mapping has a bug, we need the original.

I would get their view first, then work through the scenarios as a team before we build. A message we didn't keep is gone, so we decide that part up front: map on arrival, and also keep a raw copy for a short time. Rerunning old messages isn't critical on day one, so it can be a follow-up. If we still disagree, I make the final call, because I own the project. I write down their view, and we come back to it if it is worth considering.
