# Week 1: B2B Lead Enrichment, Deduplication & Automated Verification Funnel

- **Task ID:** `TSK-DCF9295F`
- **Primary File:** [`workflow.gs`](./workflow.gs) (compact pure-ASCII submission copy: [`workflow_submit.gs`](./workflow_submit.gs), `41,749` chars)
- **Due Date:** `2026-12-26`

## Architecture

```mermaid
flowchart TD
    A["Raw_Sample_Leads (20 synthetic rows)"] --> B["LockService.getScriptLock()"]
    B --> C["Daily Quota Guard (PropertiesService)"]
    C -->|Quota OK| D["Data Hygiene & Normalization"]
    C -->|Exceeded| Q["Run_Logs (QUOTA_EXCEEDED)"]
    B -->|Busy| L["Run_Logs (LOCK_BUSY)"]
    D --> E["Dedup & Conflict Router (vs Leads_Master + In-Batch)"]
    E -->|Invalid / Dup / Conflict| R["Review_Needed (Reason Codes)"]
    E -->|Unique & Valid| F["Optional Enrichment (try/catch + Exponential Backoff)"]
    F --> G["Deterministic Scoring (0-100) & Tier Tagging"]
    G --> H["Clean_Leads"]
    G --> I["PII-Free Funnel Mapper (Salted SHA-256)"]
    I --> J["Funnel_Mapping_Preview (Decoupled from certificates.json)"]
```

## Key Features
1. **Data Hygiene & Normalization:** Trims whitespace, smart title-cases while preserving acronyms (`AI`, `SaaS`, `MSME`, `LLP`, `Pvt`, `Ltd`, `EdTech`) and camelCase brands (`MetricPulse`, `OpsPilot`), validates emails, extracts root domains (multi-part TLD aware: `.co.in`, `.ac.in`, `.edu.in`, `.co.uk`, etc.), and handles free-mail domains explicitly (`FREEMAIL_WITH_CORP_SITE` warning vs `FREEMAIL_NO_CORP_DOMAIN` review).
2. **Deduplication & Conflict Routing:** Matches against `Leads_Master` and within-batch rows using `normalized_email`, legal-suffix-stripped `company_domain_key`, and a domain-only conflict index.
3. **Deterministic Non-Sales Scoring (0-100):** Scores org type (`0-35`), team size (`0-25`), automation readiness & keyword signals (`0-30`), and completeness (`0-10`), assigning `Workshop_Sponsor`, `Partner_Referral`, `Workflow_Audit`, `Nurture_Queue`, or `Low_Fit_Archive`.
4. **Resilience & Quota Guards:** `LockService` (`try/finally` release), `PropertiesService` for all secrets/config, daily run/fetch quota caps, and bounded jittered exponential backoff with `Retry-After` support.
5. **PII-Free Verification Funnel Mapping:** Salted SHA-256 tokens (`PTR-...`, `FNL-...`) with defensive `assertNoPublicPii_()` checks decoupling internal leads from public `certificates.json` (see [`docs/verification_funnel_schema.json`](./docs/verification_funnel_schema.json)).

## Files
- [`workflow.gs`](./workflow.gs) - Full thoroughly documented Google Apps Script module
- [`workflow_submit.gs`](./workflow_submit.gs) - Compact pure-ASCII copy (`< 50,000` chars for Google Sheets form cells)
- [`docs/verification_funnel_schema.json`](./docs/verification_funnel_schema.json) - JSON Schema for the PII-free verification boundary
- [`sample_data/`](./sample_data) - `raw_sample_leads.csv` (20 rows), `leads_master.csv` (4 rows), `outreach_pitch_brief_template.csv` (5 rows)
- [`tests/run_local_test.js`](./tests/run_local_test.js) - Local Node.js mock harness
- [`submission_notes.md`](./submission_notes.md) - Form submission notes

## Quick Setup (Google Sheets + Apps Script)
1. Create a Google Sheet and open **Extensions -> Apps Script**.
2. Paste [`workflow.gs`](./workflow.gs) (or [`workflow_submit.gs`](./workflow_submit.gs)).
3. Run `runTestPipeline()` (automatically runs `setupTestWorkbook()` if tabs do not exist yet).
4. Inspect `Clean_Leads`, `Review_Needed`, `Funnel_Mapping_Preview`, `Outreach_Pitch_Template`, and `Run_Logs`.

## Verified Local Test Results
```bash
node "Week 1/tests/run_local_test.js"
node "Week 1/tests/run_local_test.js" workflow_submit.gs
```
- **6 / 6 test suites passed** (hygiene & multi-part TLDs, 20-row routing, `429`/`503`/`404` retry/backoff, quota cap, `LOCK_BUSY`, and PII boundary checks).
- **20 synthetic rows:** `11` -> `Clean_Leads` (scores `29-97`), `9` -> `Review_Needed` (`3` duplicates, `2` conflicts, `4` invalid/incomplete).
