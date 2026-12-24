# 3SVK Ecosystem Platform - AI Automation & Workflow Engineering

Google Apps Script (V8) + Google Sheets automation modules built during the **3SVK Ecosystem Platform** virtual internship (19 Dec 2026 - 16 Jan 2027).

All code uses **synthetic/anonymized B2B test data**, **zero hardcoded secrets** (`PropertiesService`), **safe `DRY_RUN` defaults**, and **strictly decoupled PII-free verification schemas**.

## Repository Structure

```text
3svk-ai-automation-workflows/
├── README.md
├── .gitignore
├── Week 1/
│   ├── README.md
│   ├── workflow.gs                        # Full documented module
│   ├── workflow_submit.gs                 # Compact pure-ASCII copy (<50K chars)
│   ├── submission_notes.md
│   ├── docs/verification_funnel_schema.json
│   ├── sample_data/                       # 20 raw synthetic rows, 4 master, 5 pitch templates
│   └── tests/run_local_test.js
└── Week 2/
    ├── README.md
    ├── outreach_workflow_engine.gs        # Idempotent outreach, doPost(e), 48h SLA escalation
    ├── submission_notes_week2.md
    ├── sample_data/webhook_payloads/      # Sample JSON callbacks & curl examples
    └── tests/run_week2_test.js
```

## Weekly Modules

| Week | Task ID | Focus | Primary File | Local Verification |
| --- | --- | --- | --- | --- |
| **[Week 1](./Week%201/README.md)** | `TSK-DCF9295F` | B2B Lead Enrichment, Deduplication, Deterministic Scoring & PII-Free Verification Funnel | [`Week 1/workflow.gs`](./Week%201/workflow.gs) | `6 / 6` suites passed (`node "Week 1/tests/run_local_test.js"`) |
| **[Week 2](./Week%202/README.md)** | `TSK-FACFFF7F` | Idempotent Outreach Dispatch, `doPost(e)` Webhook Ingestion & 48h SLA Escalation | [`Week 2/outreach_workflow_engine.gs`](./Week%202/outreach_workflow_engine.gs) | `5 / 5` suites passed (`node "Week 2/tests/run_week2_test.js"`) |

## Compliance & Guardrails
- No API keys, tokens, or credentials committed (all secrets live in Apps Script `PropertiesService`).
- Only synthetic/public/anonymized B2B records used; no scraping of gated sites.
- No unsolicited live emails (`DRY_RUN` defaults safely to `true`).
