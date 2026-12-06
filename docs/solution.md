# Solution

ParikshaHub takes one recruitment exam from application to a published result. The brief is a set of facts and disagreements, so the decisions below are part of the system.

## What had to be true

- An applicant pays the ₹500 fee once, or not at all if the fee is waived. Waiver eligibility is a flag on the application. The brief does not define the rule, so the board sets the flag.
- The gateway confirms by callback and by status query. Those two can disagree. A repeated success, including one that arrives an hour late, does not create a second charge. If they disagree before any capture, the payment is `needs_review` and nothing is charged. A capture that already happened is not reversed by a later conflicting query.
- An objection is ₹100 a question. Upholding it writes one refund. A second decision does not write another.
- Allocation uses district preference, then earlier application time, then application id. Ground-floor seats are reserved for candidates who need them. A scribe uses a scribe slot and does not take another candidate's seat. A scribe also needs a ground-floor seat, because the controller described the scribe as an extra need on top of the disability seat.
- The same stored input produces the same seats. A centre cancellation is a new run over only the people who were sitting there. Everyone else's seat number stays.
- A hub can stop halfway and continue. The same candidate and shift are one sheet, whichever hub uploads them. A corrupt or unreadable image is quarantined and alerted. Machine scoring does not wait. Publication does wait until every sheet for the exam is scored. That is when human review blocks the pipeline, and not before.
- Marks are quarter-points so +1 and −0.25 stay exact. A dropped question awards +1 to every sheet. Any listed correct option scores. Normalisation uses population standard deviation. A shift with zero spread contributes z = 0, so those candidates receive the overall mean. The published mark is rounded half-up to 2 decimal places. With one candidate in a shift the standard deviation is zero; the demo and scenario 10 keep at least two different raw scores in a shift.
- Provisional scores are labeled and tied to a key version. The official result is a separate publication. A candidate can see which questions moved and which normalisation version was applied.
- Nobody sees a result before `publishAt`. The rows are written early and the read API hides them until the injectable clock reaches that minute, so every candidate flips together.
- A replaced admit card, including its QR, is invalid. The check returns the candidate name, roll number, centre, shift, seat, and validity. It does not return phone, date of birth, photo, or another candidate's sheet.
- SMS is tried once. A silent drop falls back to WhatsApp. The same notification is not sent twice on the same channel. SMS at 100 a second cannot finish 9 lakh messages in 30 minutes; WhatsApp has to carry the rest. See `docs/operations.md`.

## Shape

Four services own their own Postgres databases and do not read each other's tables.

- **payments** owns applicants, fees, objections, and refunds.
- **allocation** owns centres, seats, and admit cards. It learns who is eligible from `application.eligible`.
- **scoring** owns sheet images' metadata, answer keys, scores, normalisation versions, and publications.
- **notifications** owns delivery rows and department notices.
- **read-api** owns no database. It serves Redis snapshots written at publication and when a card is issued.

RabbitMQ is the broker. Redis is only the clock, the relay lock, and the read model. MinIO-compatible object storage holds PDFs and sheet images. Answer keys and normalisation versions are rows, not code.

```mermaid
flowchart LR
  Web[React portal]
  Pay[payments]
  Alloc[allocation]
  Score[scoring]
  Note[notifications]
  Read[read-api]
  Broker[RabbitMQ]
  Pg[(Postgres per service)]
  Redis[(Redis)]
  S3[Object storage]
  Sims[Gateway SMS WhatsApp hub department]

  Web --> Pay
  Web --> Alloc
  Web --> Score
  Web --> Read
  Pay --> Broker
  Alloc --> Broker
  Score --> Broker
  Note --> Broker
  Broker --> Pay
  Broker --> Alloc
  Broker --> Score
  Broker --> Note
  Pay --> Pg
  Alloc --> Pg
  Score --> Pg
  Note --> Pg
  Read --> Redis
  Alloc --> S3
  Score --> S3
  Pay --> Sims
  Score --> Sims
  Note --> Sims
```

## Decision records

- **Broker.** RabbitMQ. Redis is already the cache and the clock, so it is not also the queue. Kafka would be another cluster to explain for the same job. Topic exchange `pariksha.events` carries domain events. Work queues have prefetch 1, a delay retry, and a dead-letter queue.
- **Database.** One Postgres database per service, Prisma migrations, integer paise for money and quarter-points for marks. No service queries another service's database.
- **Waiver.** The brief never defines who is eligible. Eligibility is a flag the board sets. A waived application emits `application.eligible` and never calls the gateway.
- **Gateway disagreement.** If the callback and the status query disagree before a capture, the payment stays `needs_review` and the ledger stays empty. A later success does not create a second row. A capture that already happened is not undone by a conflicting query.
- **Cancellation versus a full rerun.** A full rerun is identical only when the input is unchanged. A cancelled centre is a new allocation over the people who were sitting there. Other seat numbers stay.
- **Publication.** Marks are written to the read model before the announced minute and hidden until the injectable clock reaches it. The request path does not compute scores. Scoring can be down and lookups still answer.
- **Human review.** Unreadable sheets do not stop machine scoring. They do stop publication, because a result is published only when every sheet is scored against the final key.
- **Object storage.** The Compose file uses Silo, an S3-compatible server, because the `minio/minio` image is no longer on Docker Hub. The application speaks the S3 API either way.

The relay publishes the outbox. State and the event commit together. If the process dies between commit and publish, the row is still unpublished and the next relay sends it. Consumers dedupe.

Time is a Redis key. `POST /admin/clock` sets it. An empty value returns to the wall clock. Scenario runs and the publication minute use it.

## What was built first

Scenarios 1, 2, 4, 7, and 10, plus the one-command stack, the simulators, and the documents. A plain UI covers candidate, admin, helpdesk, reviewer, department, hub, and a public QR check.

## Scenario table

| Scenario | Status |
| --- | --- |
| 1 Duplicate late payment callback | Passes, including an automated run against the live system |
| 2 Deterministic accessible allocation | Passes for 150 applicants through the event pipeline. The pure allocator is also checked on 40 random action sequences |
| 3 Centre cancellation | Implemented and covered by the domain tests. Not in the scenario runner |
| 4 Admit cards survive a killed worker | Passes when the worker container is restarted by Compose |
| 5 Photo update jumps the queue | Endpoint and priority 10 are implemented. Not in the scenario runner |
| 6 Downloads during generation | Status stays `pending` until the card exists. Not load-tested on its own |
| 7 Resumable upload and duplicate batch | Passes |
| 8 Human review | Unreadable sheets are queued as `review` and do not block other scoring. Publication waits for them. Not in the scenario runner |
| 9 Objection refund once | Endpoint and the unique refund row exist. Not in the scenario runner |
| 10 Revised key, rescore, normalisation, explanation | Passes, and the published read model stays hidden until the clock reaches `publishAt` |

Scenarios 1, 2, 4, 7, and 10 were run together against the Compose stack on 5 December 2026. All five passed. The result-lookup load test, on one published row, reached 434 requests/second at concurrency 100 with no errors and a p95 of 341ms.
| 11 Scoring worker crash | The score job is idempotent on sheet + key version. Not driven by the runner |
| 12 Lookups with scoring stopped | Lookups use Redis via read-api. The runner does not kill the scoring container |
| 13 SMS drop and fallback | SMS then WhatsApp with idempotency keys is implemented. The 2 percent drop is a simulator switch. Not in the runner |
| 14 Correction revision and a department that is down all day | A signed notice is retried 5 times, not for a full day |
| 15 Late attendance | Not built |
| 16 Corrupt sheet | A bad checksum or a non-image is quarantined, alerted, and acked. Not in the runner |
| 17 Two event shapes at once | Messages carry `version: 1`. A second shape is not implemented |
| 18 Rebuild the merit list from history | Scores and key versions are kept. There is no rebuild command yet |

## Known limits

- The live allocation scenario uses 150 applicants, not 9 lakh. The algorithm is a pure function of its input and does not page. At 9 lakh the snapshot JSON and a single transaction of seat rows would need to be chunked.
- Demo and scenario papers are short. The scorer takes whatever question list it is given, including 150.
- Department delivery stops after five retries.
- The read model is not rebuilt from history if Redis is wiped. Scores in Postgres can rebuild it; that command is not written.
- Relay leadership expires after two seconds. A crash can publish a duplicate event. Consumers and unique keys absorb that.
- There is no public deployment and no walkthrough video in the repository. Links belong in the submission form.

## AI

Cursor's coding agent wrote most of this repository from the assessment brief. The allocation, scoring, normalisation, and payment rules were checked with unit tests whose expected numbers were calculated by hand (the normalisation fixture is 12.71 / 42.29). The scenario runner is the check that the services, queues, and simulators actually do what those functions say.
