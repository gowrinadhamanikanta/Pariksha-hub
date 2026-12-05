# Operations

There is no public URL in this submission. Reviewers run the platform with Docker Compose. The numbers below are capacity arithmetic from the brief, not a production benchmark. The load test prints the lookup numbers for the machine it runs on.

## What is deployed locally

`docker compose up --build -d` starts Postgres (one database per service), Redis, RabbitMQ, MinIO, four APIs, four workers, the read API, and the simulators. A one-shot seed loads the demo exam. The web UI is on port 8080.

Demo passwords and the JWT secret, gateway secret, MinIO password, and database password are in `docker-compose.yml`. They are demo values, not production secrets.

## Admit card release

About 9 lakh PDFs in the 48 hours after release, with a photo update able to pass the bulk queue.

- Generation is one queue message per card. Workers can be scaled independently: `docker compose up -d --scale allocation-worker=3`. Only the worker holding the Redis relay lock publishes the outbox, so extra workers compete for jobs and do not double-publish.
- A card is idempotent on `jobId`. Killing a worker returns the unacked message. The same object key is overwritten and the unique job id prevents a second current card.
- Urgent regeneration uses queue priority 10.
- The PDF and the sheet image live in MinIO. Postgres stores the key and the QR token.
- At a rough 5 PDFs a second per worker, one worker needs about 50 hours for 9 lakh cards. Twenty workers bring that near 2.5 hours, before object-storage and database write limits. The first thing that breaks is object-storage PUT rate and the single Postgres allocation database, not the React app.
- Downloads during generation read card status. A missing card returns `pending` and does not call the generator.

## Result day

About 20 lakh lookups in the first hour (about 560 requests a second if spread evenly, higher at the announced minute) and about 9 lakh notifications in 30 minutes.

- Lookups read Redis. The scoring services can stop and the read API still answers. Nothing is computed on the request path.
- Every result row carries the same `publishAt`. Before that minute the read API returns 403 for every candidate. Moving the injectable clock across that minute reveals them together.
- The SMS vendor accepts 100 messages a second and drops about 2 percent. 9 lakh messages at 100 a second take 150 minutes, so SMS alone misses the 30 minute target (500 a second). The notifier uses SMS first and, on a drop or an explicit vendor rejection, sends WhatsApp once. WhatsApp has to carry the overflow if the board wants 30 minutes. The SMS simulator returns 429 when the token bucket is empty; the queue waits instead of flooding the vendor.
- A delivery row is unique per candidate, channel, template, and entity. The vendor simulator honours `Idempotency-Key`, so a retried send is not a second message.
- Department notices are signed and retried while the endpoint is down. A day-long outage needs the retry budget raised; the current queue stops after 5 attempts. That limit is recorded in the scenario table as not meeting scenario 14.

## Money and marks

- The exam fee ledger has one row per application. A repeated or late callback updates nothing once that row exists.
- Callback and status query are both inputs. If they disagree before capture, the payment stays `needs_review` and no ledger row is written.
- An upheld objection has one refund row. The unique key makes the second refund a no-op.
- A score row is unique per sheet and answer-key version. Normalisation is a stored version, recomputed from raw quarter-points, not from rounded marks.
- Publication is refused while any sheet is queued, in review, or corrupt.

## Queues

Bulk jobs sit in RabbitMQ until a worker acks them. The outbox sits in Postgres until the relay publishes. Stopping a worker pauses that kind of work. Stopping the API pauses new requests; already queued work continues. Dead-letter queues are `<name>.dlq`.

## Monitoring worth adding before a real result day

The services log JSON with `traceId`. This submission does not ship a metrics scraper. The alerts that matter are: outbox age, dead-letter depth, payment `needs_review` count, sheets in `review` or `corrupt`, and SMS 429 rate. The read API and Redis are the result-day dependency. Scoring workers are not.

## Rough monthly cost at the brief's scale

This is a planning sketch for one exam cycle, not an invoice.

- Managed Postgres, four small databases: about $80–150.
- Redis for the result read model (a few GB of JSON): about $30–60.
- RabbitMQ or an equivalent managed broker: about $40–80.
- Object storage for 9 lakh PDFs plus sheet images (tens of GB, plus download egress): storage is cheap; egress on result weekend can be $50–200.
- App workers: admit-card generation wants a burst of 10–20 small containers for a day, then near zero. Scoring wants a similar burst. Steady state is a handful of API containers. About $100–250 in a burst month.
- SMS at 9 lakh messages dominates the bill and still cannot meet a 30 minute send on a 100-per-second cap. WhatsApp for the overflow costs more per message and is the practical way to finish on time.

Run the lookup load test with:

```bash
docker compose --profile tools run --rm load-test
```

It prints requests per second, p95, and the concurrency where errors exceed 1 percent or p95 exceeds 500ms. On this machine, against one published result, the read API did not cross that line:

| Concurrency | Requests/second | p95 |
| --- | --- | --- |
| 5 | 170 | 60ms |
| 20 | 315 | 124ms |
| 50 | 353 | 224ms |
| 100 | 434 | 341ms |

Zero errors at each level. This is one result row on one laptop, not 20 lakh visitors. The first limit at real scale is Redis and the read-API process count, not scoring.
