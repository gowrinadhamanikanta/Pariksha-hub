# Events and queues

Exchange: `pariksha.events` (topic, durable). Every message is JSON:

```json
{
  "id": "outbox id",
  "type": "routing key or queue name",
  "version": 1,
  "traceId": "trace id",
  "payload": {}
}
```

`traceId` is also in the header `traceId`. Producers write the row in the same database transaction as the state change (outbox). One relay per service holds a Redis lock and publishes. Consumers tolerate duplicates, delay, and redelivery. A job that throws is retried with backoff (0.5s, 1s, 2s, 4s, 8s) and then goes to `<queue>.dlq`.

Work queues are asserted with a dead-letter queue. `admit.generate` and `allocation.cancel` are priority queues (`x-max-priority: 10`). A photo update and a centre cancellation enqueue admit cards at priority 10 so they jump a bulk run.

## Events

| Name | Version | Producer | Consumers | Payload |
| --- | --- | --- | --- | --- |
| `application.eligible` | 1 | payments, when the fee is captured or waived | allocation worker | applicationId, applicantId, examId, name, dob, phone, rollNumber, submittedAt, preferences, needsGroundFloor, needsScribe, photoKey |
| `payment.needs_review` | 1 | payments, when callback and status query disagree | none yet; row is visible on the payment | applicationId, chargeId, reason |
| `applicant.photo_updated` | 1 | payments | allocation worker | applicationId, applicantId, photoKey |
| `objection.paid` | 1 | payments | none yet | objectionId, applicationId, questionNo |
| `objection.refunded` | 1 | payments | none yet | objectionId, applicationId, amountPaise |
| `allocation.completed` | 1 | allocation worker | none yet | runId, examId, seated, unallocated |
| `admit_card.issued` | 1 | allocation worker | notifications worker | applicationId, applicantId, phone, examId, version, qrToken, rollNumber |
| `admit_card.invalidated` | 1 | allocation worker | none yet; QR read model is updated directly | applicationId, qrToken, version |
| `key.revised` | 1 | scoring API | scoring.events queue (retained) | examId, shiftId, keyId, version, reason |
| `result.published` | 1 | scoring API | notifications worker | examId, revision, reason, publishAt, count |

## Queues

| Queue | Producers | Consumer | Retry |
| --- | --- | --- | --- |
| `allocation.events` | exchange bindings `application.eligible`, `applicant.photo_updated` | allocation worker | 5 attempts, then `.dlq` |
| `allocation.run` | allocation API | allocation worker | same |
| `allocation.cancel` | allocation API | allocation worker | same, priority queue |
| `admit.generate` | allocation API and allocation worker | allocation worker | same, priority queue. Ack happens only after the PDF, the card row, and the QR read model are written. A killed worker leaves the message unacked, so RabbitMQ redelivers it. `jobId` is unique. |
| `scoring.score` | scoring API | scoring worker | same |
| `scoring.rescore` | scoring API | scoring worker | same. Recomputes normalisation for the whole exam when the shift finishes. |
| `scoring.normalise` | scoring API | scoring worker | same |
| `notifications.events` | exchange bindings `admit_card.issued`, `result.published` | notifications worker | same. SMS 429 is back-pressure: the message waits and is retried. |

## Department signature

`result.published` is POSTed to the department simulator as the raw JSON body.

Header: `X-Pariksha-Signature: sha256=<hex hmac sha256 of the raw body>`.

The demo secret is `DEPARTMENT_SECRET` (`demo-department` in Compose). The department recomputes the HMAC over the exact bytes and rejects a mismatch. A non-2xx response leaves the notice `pending` and the queue retries. The notice row is unique on department + exam revision, so a retry does not create a second notice.
