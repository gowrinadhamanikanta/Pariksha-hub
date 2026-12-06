# ParikshaHub

Exam platform for the fictional Saptagiri State Recruitment Board: fees, centre allocation, admit cards, scanned answer sheets, scoring, answer-key revisions, and result publication.

A reviewer only needs a container runtime.

```bash
docker compose up --build -d
```

The UI is at [http://localhost:8080](http://localhost:8080) after the seed container exits. Demo password for every account is `demo123`.

| Email                 | Role                  |
| --------------------- | --------------------- |
| candidate@demo.local  | candidate             |
| admin@demo.local      | board admin           |
| helpdesk@demo.local   | helpdesk              |
| hub@demo.local        | scanning hub          |
| reviewer@demo.local   | sheet reviewer        |
| department@demo.local | recruiting department |

The database password, MinIO password, JWT secret, and gateway secret in `docker-compose.yml` are demo values.

## Tests, scenarios, and load

```bash
docker compose --profile tools run --rm scenario-runner
docker compose --profile tools run --rm scenario-runner 1
docker compose --profile tools run --rm load-test
```

`scenario-runner` with no argument runs scenarios 1, 2, 4, 7, and 10 against the running platform and then checks the invariant endpoints. Scenario 4 kills the admit-card worker; Compose restarts it.

Unit tests for allocation, scoring, normalisation, and payments do not need Docker:

```bash
npm test
```

Scale the admit-card worker:

```bash
docker compose up -d --scale allocation-worker=2
```

Only one worker holds the outbox relay lock. The others compete for jobs.

## Documents

- [docs/solution.md](docs/solution.md) — requirements, conflicts, decisions, scenario table, limits
- [docs/openapi.yaml](docs/openapi.yaml) — HTTP API
- [docs/events.md](docs/events.md) — events, queues, retries, department signatures
- [docs/operations.md](docs/operations.md) — admit-card release, result day, cost sketch

Live URL: not deployed. Video: not recorded. Add both to this file before submitting the form.

## Layout

- `services/payments` — fees, waivers, objections
- `services/allocation` — seats and admit cards
- `services/scoring` — sheets, keys, marks, publication
- `services/notifications` — SMS, WhatsApp, department notices
- `services/read-api` — result and QR reads from Redis
- `simulators` — gateway, SMS, WhatsApp, scanning hub, department endpoint
- `apps/web` — React UI
