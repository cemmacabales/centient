# Contributor email

How Centient emails contributors who opted in: address verification, a notice when new funded work opens, and one reminder about an unfinished task. Built in Sprint 2, Week 1.

Design record: [ADR-0013](https://github.com/artisam-centient/centient/blob/develop/docs/adr/0013-email-queue-inside-the-free-tier.md).

## Flow

```
opt in ──▶ verification link (sent at once) ──▶ preferences on
                                                    │
admin publish / tranche release ──▶ funded_work_available ──▶ email_sends (queued)
served-but-unanswered task (24 h – 7 d) ──▶ reminder ─────────▶ email_sends (queued)
                                                    │
                     email-queue-cron (every 10 min) ──▶ budget + quiet hours + preferences ──▶ Zender
```

## One table is the queue and the send log

`email_sends` holds one row per (person, kind, event), enforced by a unique `dedupeKey` of the form `<userId>:<kind>:<eventKey>`. Enqueueing is `INSERT … ON CONFLICT DO NOTHING`, so the same event fired twice makes one row and one send.

| Row state | Meaning |
| --- | --- |
| `queued` → `sending` → `sent` | The normal path |
| `skipped` | Preferences changed, unsubscribed, capped, or the task is done |
| `failed` | Refused after 3 attempts |
| `unknown` | No answer from the provider. It keeps its budget slot and is **never retried**, because a duplicate is worse than a miss |

Nothing is deleted. The table is the evidence for the "0 duplicate sends" metric: `GROUP BY userId, kind, eventKey HAVING count(*) > 1` is empty by construction.

## Rules

| Rule | Detail |
| --- | --- |
| **Budgets** | `EMAIL_DAILY_LIMIT` (default 100) and `EMAIL_MONTHLY_LIMIT` (default 3,000). Every send reserves its slot under a Postgres advisory lock before calling the provider |
| **Verification first** | Notices may use the limit minus `EMAIL_VERIFICATION_RESERVE` (default 20). Verification may use the whole limit. Verification is sent at once and never queued, because its raw token exists only in the email |
| **Quiet hours** | No notice between 21:00 and 08:00 Asia/Manila. A row due then waits until 08:00; it is never dropped |
| **Per-person cap** | At most one new-work notice per person per Manila day (`skipped`, `capped`). One reminder per task, ever |
| **Preferences checked twice** | At enqueue and again at send, so an unsubscribe in between wins |
| **Reminders rechecked** | At send the task must still be unanswered, enabled, in an unpaused campaign and below its response target |
| **One drain at a time** | Each drain holds `pg_try_advisory_xact_lock`; a second one returns at once |
| **No address leaves the server** | Rows hold the user id; the address is read at send time. Logs and Sentry get the provider's error name only |

## The trigger

`funded_work_available` is the only trigger for new-work notices:

```ts
type FundedWorkAvailable = {
  campaignId: string;
  source: "admin_publish" | "tranche_release";
  sourceId: string;   // upload job id, or the release tx hash
  taskCount: number;
  occurredAt: string;
};
```

`eventKey` = `<source>:<sourceId>`, so re-emitting the same event is a no-op. An admin CSV upload on a funded, unpaused campaign emits it (Week 1). A tranche the escrow released emits it too (Week 2, #253).

## Links and unsubscribe

* **Deep links** carry ids only: `?open=campaign:<id>` or a task id. A signed-out link goes through wallet sign-in, then opens the target (#261).
* **One-click unsubscribe.** Every email ends with "Stop all Centient email". Its link unsubscribes by a one-click POST or a one-button page, signed out (#248).
* The Gmail `List-Unsubscribe` header is **deferred**, because Zender's API takes no custom headers.

## Provider

Since 25 November 2026 the provider is **Zender**, which sends through Postmark (ADR-0013 amendment, #288). The queue, budgets, quiet hours, cap and consent all stay in Centient; only the last call changed.

* `POST {ZENDER_API_URL}/emails` with inline HTML and text. The metadata holds only the kind and the row id.
* **`Idempotency-Key` = the `email_sends` row id**, which Zender honours for 24 h.
* Sender `EMAIL_FROM`, default `Centient <centient@artisam.xyz>`. SPF, DKIM and DMARC pass.
* A recipient Zender has suppressed (bounce or complaint) is recorded as a refusal.
