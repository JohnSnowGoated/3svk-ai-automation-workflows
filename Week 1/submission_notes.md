# Submission Summary Notes (Task ID: TSK-DCF9295F)

*Copy the block below directly into the **Summary Notes Box** of the 3SVK Intern Workspace submission form.*

---

Built a production-grade, modular Google Apps Script pipeline (`workflow.gs`) implementing B2B lead hygiene, deduplication, deterministic non-sales scoring, quota/resilience guards, and a decoupled PII-free verification funnel preview.

**Edge Cases Handled:**
- Whitespace collapsing, smart title casing (preserving acronyms like AI, SaaS, LLP, Pvt, Ltd, EdTech, and camelCase brand names like MetricPulse / OpsPilot).
- Email normalization/validation rejecting blank, malformed (`@@`), double-dot, and missing-TLD inputs.
- Multi-part public-suffix root domain extraction (`.co.in`, `.ac.in`, `.edu.in`, `.org.in`, `.co.uk`, etc.).
- Free-mail policy: free-mail with a corporate website is accepted with a `FREEMAIL_WITH_CORP_SITE` warning; free-mail without a corporate website routes to `Review_Needed` (`FREEMAIL_NO_CORP_DOMAIN`).
- Deduplication & conflict routing against both `Leads_Master` and within the same incoming batch (`DUPLICATE_EMAIL_MASTER`, `DUPLICATE_COMPANY_KEY_MASTER`, `EMAIL_COMPANY_CONFLICT`, `DOMAIN_CONFLICT_REVIEW`, `DUPLICATE_IN_BATCH`).
- Defensive PII boundary check (`assertNoPublicPii_`) blocking forbidden keys or email-like strings from entering `Funnel_Mapping_Preview` / `certificates.json` mappings, using salted SHA-256 tokens (`PTR-...`, `FNL-...`).

**Quota, Lock & Retry Strategy:**
- `LockService.getScriptLock()` guards every run against concurrent-edit collisions and always releases in `finally` (logging `LOCK_BUSY` if unavailable).
- All secrets/endpoints (`ENRICHMENT_API_URL`, `ENRICHMENT_API_KEY`, `WEBHOOK_URL`, `FUNNEL_HASH_SALT`, quota overrides) are read exclusively from `PropertiesService.getScriptProperties()`.
- Date-scoped daily run and fetch counters (`QUOTA_RUNS_YYYY-MM-DD`, `QUOTA_FETCHES_YYYY-MM-DD`) fail gracefully with `QUOTA_EXCEEDED` logged to `Run_Logs`.
- `fetchWithExponentialBackoff_()` wraps `UrlFetchApp.fetch` in `try/catch`, retrying HTTP `429`/`5xx` and transient exceptions with bounded jittered exponential backoff + `Retry-After` support, while immediately halting on non-retryable `4xx` responses (e.g., `404`).

**Testing Completed:**
- Tested `workflow.gs` end-to-end against 20 synthetic B2B rows, 4 existing `Leads_Master` rows, and 5 Outreach & Pitch Brief template rows via a local Apps Script mock harness (`tests/run_local_test.js`).
- All 6 test suites passed: 11 rows routed to `Clean_Leads` (scores 29–97 across `Workshop_Sponsor`, `Partner_Referral`, `Workflow_Audit`, `Nurture_Queue`, `Low_Fit_Archive`), 9 routed to `Review_Needed` (3 duplicates, 2 conflicts, 4 invalid/incomplete), 11 PII-free funnel mapping rows generated, backoff verified on simulated `429`/`503`/`404`, and `QUOTA_EXCEEDED` / `LOCK_BUSY` graceful exits confirmed.
