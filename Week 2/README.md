# Week 2: Automated Outreach Dispatch, Webhook Ingestion & SLA Escalation Engine

- **Task ID:** `TSK-FACFFF7F`
- **Primary File:** [`outreach_workflow_engine.gs`](./outreach_workflow_engine.gs) (`42,698` chars, `100%` pure ASCII, `0` hardcoded secrets)
- **Due Date:** `2027-01-01`

## State Machine

```mermaid
stateDiagram-v2
    [*] --> NEW: Clean_Leads (fit_score >= 70)
    NEW --> QUEUED: Render 3-tier template + idempotency_key
    QUEUED --> DISPATCHED: DRY_RUN log OR MailApp send (quota ok)
    QUEUED --> FAILED_RETRYABLE: Quota reserve or transient error
    FAILED_RETRYABLE --> QUEUED: Next scheduled run
    DISPATCHED --> REPLIED: doPost(partner_reply)
    DISPATCHED --> MEETING_BOOKED: doPost(meeting_booked)
    DISPATCHED --> BOUNCED: doPost(bounce)
    DISPATCHED --> ESCALATED: checkSlaBreaches() >= 48h
    ESCALATED --> REPLIED: Late partner_reply
    ESCALATED --> MEETING_BOOKED: Late meeting_booked
```

## Key Features
1. **Idempotent Outreach State Machine:** Safely extends Week 1 `Clean_Leads` with lifecycle columns, filters `fit_score >= 70`, computes SHA-256 `idempotency_key`s (`IDM-...`), and enforces allowed state transitions so no lead is ever emailed twice. Includes a standalone fallback seeder if run in a fresh Sheet.
2. **3-Tier Template Rendering & Safe `DRY_RUN`:** Populates `Workflow_Audit`, `Workshop_Sponsor`, and `Partner_Referral` templates from Week 1's `Outreach_Pitch_Template`. `DRY_RUN` defaults safely to `'true'` via `PropertiesService`, logging messages to `Outreach_Queue` without sending live emails.
3. **Webhook Ingestion (`doGet` / `doPost`):** `doGet()` serves a PII-free health check. `doPost(e)` validates `WEBHOOK_SHARED_TOKEN` from `PropertiesService` in constant time (`payload.webhook_token` or `?token=`), rejects invalid requests before opening the Sheet, deduplicates replays by `event_id` in `Webhook_Events`, enforces FSM transitions, and redacts tokens/emails from stored payload summaries.
4. **48h SLA Escalation (`checkSlaBreaches`):** Flags `DISPATCHED` leads aged `>= 48h` (configurable via `SLA_HOURS`) into `Escalations` and emits **exactly one** digest alert (`DRY_RUN_DIGEST_LOGGED` or one `MailApp.sendEmail` when live). Includes an idempotent `installWeek2Triggers()` helper.
5. **Resilience & Quota Guards:** `LockService.getScriptLock()` (`try/finally` release), `MailApp.getRemainingDailyQuota()` reserve guard, daily run cap (`MAX_DAILY_W2_RUNS`), `try/catch` jittered exponential backoff retries, and structured `Run_Logs` entries.

## Script Properties

| Key | Default | Purpose |
| --- | --- | --- |
| `DRY_RUN` | `'true'` | Fail-safe testing flag; live `MailApp` sends only when `'false'`. |
| `MIN_FIT_SCORE` | `'70'` | Minimum `fit_score` eligible for outreach. |
| `SLA_HOURS` | `'48'` | Hours before `DISPATCHED` leads escalate. |
| `WEBHOOK_SHARED_TOKEN` | *(required)* | Shared secret validated in constant time by `doPost(e)`. |
| `ESCALATION_ALERT_EMAIL` | *(optional)* | Recipient for the single SLA digest email in live mode. |
| `MAIL_QUOTA_RESERVE` | `'10'` | Minimum remaining `MailApp` daily quota kept unused. |
| `MAX_SEND_RETRIES` | `'3'` | Retry cap for transient `MailApp` send errors. |
| `MAX_DAILY_W2_RUNS` | `'48'` | Daily run cap for scheduled triggers. |

## Files
- [`outreach_workflow_engine.gs`](./outreach_workflow_engine.gs) - Complete Week 2 module
- [`sample_data/webhook_payloads/`](./sample_data/webhook_payloads/curl_examples.md) - `partner_reply.json`, `meeting_booked.json`, `bounce.json`, and `curl` test commands
- [`tests/run_week2_test.js`](./tests/run_week2_test.js) - Local Node.js mock harness
- [`submission_notes_week2.md`](./submission_notes_week2.md) - Form submission notes

## Verified Local Test Results
```bash
node "Week 2/tests/run_week2_test.js"
```
- **5 / 5 test suites passed:** `7` leads queued (`>= 70`), `4` skipped (`< 70`), `0` live emails in `DRY_RUN`, `0` duplicates on rerun, `doPost(e)` `401`/`400`/replay/FSM/redaction checks passed, `checkSlaBreaches()` escalated `3` breached leads with **1** digest alert, quota reserve/retry/lock/trigger checks passed, and `42,698` pure-ASCII chars with `0` hardcoded secrets.
