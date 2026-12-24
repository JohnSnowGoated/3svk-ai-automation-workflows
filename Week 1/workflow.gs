/**
 * ============================================================================
 * 3SVK Ecosystem Platform — Week 1 Assignment (Task ID: TSK-DCF9295F)
 * Module: workflow.gs
 * Title: B2B Lead Enrichment, Deduplication & Automated Verification Funnel
 * ============================================================================
 *
 * Runtime: Google Apps Script (V8 Runtime)
 * Target:  Google Sheets (bound or standalone via SCRIPT_PROP_SPREADSHEET_ID)
 *
 * Engineering Guarantees:
 *   1. Data Hygiene & Normalization: Trims whitespace, smart-cases names/orgs,
 *      lowercases/validates emails, extracts root domains (multi-part TLD aware),
 *      and flags free-mail addresses according to an explicit org-website policy.
 *   2. Deduplication & Routing: Checks incoming records against Leads_Master
 *      (email & company+domain composite keys) AND within the current batch.
 *      Routes valid unique rows -> Clean_Leads; duplicates, conflicts, and
 *      incomplete rows -> Review_Needed with explicit machine-readable reason codes.
 *   3. Revenue-Fit Scoring (Non-Sales): Deterministic 0-100 scoring across org
 *      type, team scale, automation readiness signals, and data completeness,
 *      assigning transparent tiers (Workshop_Sponsor, Partner_Referral,
 *      Workflow_Audit, Nurture_Queue, Low_Fit_Archive).
 *   4. Resilience & Quota Guards: LockService concurrency protection,
 *      PropertiesService secret/config lookup (zero hardcoded secrets), daily
 *      quota counters that fail gracefully, and try/catch UrlFetchApp wrapper
 *      with bounded jittered exponential backoff + Retry-After support.
 *   5. Verification Funnel Mapping: Strictly decoupled, PII-free schema preview
 *      showing how internal partner/referral touchpoints map to public
 *      certificates.json records via salted SHA-256 reference tokens.
 *
 * Compliance:
 *   Uses only synthetic, anonymized B2B test data. Never collects PII or scrapes
 *   gated sites. No sales quotas, cold-calling, or commission logic.
 */

/* ==========================================================================
 * 1. CONFIGURATION & CONSTANTS (No secrets here — secrets use PropertiesService)
 * ========================================================================== */

const APP_CONFIG = Object.freeze({
  VERSION: '1.0.0',
  SCORING_VERSION: 'fit-v1.0',
  TASK_ID: 'TSK-DCF9295F',
  TIMEZONE: 'Asia/Kolkata',

  // Google Sheet tab names
  SHEETS: Object.freeze({
    RAW_SAMPLE: 'Raw_Sample_Leads',
    LEADS_MASTER: 'Leads_Master',
    CLEAN_LEADS: 'Clean_Leads',
    REVIEW_NEEDED: 'Review_Needed',
    FUNNEL_PREVIEW: 'Funnel_Mapping_Preview',
    RUN_LOGS: 'Run_Logs',
    OUTREACH_TEMPLATE: 'Outreach_Pitch_Template',
  }),

  // Script Properties keys (values are stored securely in Project Settings)
  PROP_KEYS: Object.freeze({
    SPREADSHEET_ID: 'SPREADSHEET_ID',
    ENRICHMENT_API_URL: 'ENRICHMENT_API_URL',
    ENRICHMENT_API_KEY: 'ENRICHMENT_API_KEY',
    WEBHOOK_URL: 'WEBHOOK_URL',
    WEBHOOK_AUTH_TOKEN: 'WEBHOOK_AUTH_TOKEN',
    FUNNEL_HASH_SALT: 'FUNNEL_HASH_SALT',
    MAX_DAILY_RUNS: 'MAX_DAILY_RUNS',
    MAX_DAILY_FETCHES: 'MAX_DAILY_FETCHES',
  }),

  // Safe default quota guardrails (conservative under Apps Script consumer caps)
  QUOTAS: Object.freeze({
    DEFAULT_MAX_DAILY_RUNS: 25,
    DEFAULT_MAX_DAILY_FETCHES: 200,
    LOCK_TIMEOUT_MS: 15000,
    MAX_RETRIES: 3,
    BASE_BACKOFF_MS: 500,
    MAX_BACKOFF_MS: 8000,
  }),

  // Common consumer/free-mail domains (noise reduction for B2B domain keying)
  FREE_MAIL_DOMAINS: Object.freeze([
    'gmail.com', 'googlemail.com', 'yahoo.com', 'yahoo.co.in', 'ymail.com',
    'hotmail.com', 'outlook.com', 'live.com', 'msn.com', 'icloud.com',
    'me.com', 'mac.com', 'aol.com', 'proton.me', 'protonmail.com',
    'rediffmail.com', 'mail.com', 'gmx.com', 'yandex.com', 'zohomail.in',
  ]),

  // Common multi-part public suffixes so root domains resolve accurately
  MULTI_PART_TLDS: Object.freeze([
    'co.in', 'ac.in', 'edu.in', 'org.in', 'gov.in', 'net.in', 'res.in',
    'co.uk', 'ac.uk', 'org.uk', 'gov.uk',
    'com.au', 'edu.au', 'org.au', 'net.au',
    'co.jp', 'ne.jp', 'or.jp', 'com.sg', 'edu.sg', 'co.nz', 'com.br',
  ]),

  // Tokens preserved in upper/special casing during smart title-casing
  ACRONYMS: Object.freeze({
    ai: 'AI', api: 'API', b2b: 'B2B', b2c: 'B2C', crm: 'CRM', cto: 'CTO',
    ceo: 'CEO', coo: 'COO', edtech: 'EdTech', hr: 'HR', iit: 'IIT', iiit: 'IIIT',
    it: 'IT', llp: 'LLP', ltd: 'Ltd', msme: 'MSME', ngo: 'NGO', nit: 'NIT',
    pvt: 'Pvt', qa: 'QA', saas: 'SaaS', sdk: 'SDK', sme: 'SME', ui: 'UI',
    ux: 'UX', vp: 'VP',
  }),

  // Strictly forbidden keys on the public certificates.json boundary
  FORBIDDEN_PUBLIC_PII_KEYS: Object.freeze([
    'email', 'normalized_email', 'contact_name', 'phone', 'mobile',
    'raw_notes', 'use_case_notes', 'ip_address', 'address', 'api_key',
  ]),

  // Canonical sheet schemas (single source of truth for headers & serialization)
  HEADERS: Object.freeze({
    RAW_SAMPLE: [
      'lead_id', 'contact_name', 'email', 'company_name', 'website',
      'org_type', 'team_size', 'automation_readiness', 'source_channel',
      'use_case_notes', 'submitted_at',
    ],
    LEADS_MASTER: [
      'master_id', 'contact_name', 'normalized_email', 'company_name',
      'root_domain', 'company_domain_key', 'org_type', 'tier', 'status',
      'added_at',
    ],
    CLEAN_LEADS: [
      'run_id', 'source_lead_id', 'contact_name', 'normalized_email',
      'company_name', 'root_domain', 'company_domain_key', 'org_type',
      'team_size_num', 'email_is_freemail', 'fit_score', 'tier',
      'score_breakdown_json', 'enrichment_status', 'warnings',
      'partner_ref_token', 'funnel_event_id', 'processed_at',
    ],
    REVIEW_NEEDED: [
      'run_id', 'source_lead_id', 'source_row', 'reason_code', 'reason_detail',
      'raw_contact_name', 'raw_email', 'normalized_email', 'raw_company_name',
      'root_domain', 'company_domain_key', 'org_type', 'warnings',
      'suggested_action', 'flagged_at',
    ],
    FUNNEL_PREVIEW: [
      'funnel_event_id', 'partner_ref_token', 'program_track', 'org_category',
      'tier', 'fit_score_band', 'source_channel', 'certificate_schema_version',
      'pii_redacted', 'event_date', 'verification_portal_ref',
    ],
    RUN_LOGS: [
      'run_id', 'timestamp', 'mode', 'rows_read', 'clean_added',
      'review_routed', 'duplicates_skipped', 'conflicts_flagged',
      'invalid_or_incomplete', 'external_calls', 'retries_attempted',
      'errors_count', 'daily_run_count', 'daily_fetch_count',
      'duration_ms', 'status', 'notes',
    ],
    OUTREACH_TEMPLATE: [
      'template_id', 'target_tier', 'org_segment', 'value_proposition_angle',
      'suggested_deliverable_offer', 'compliance_note',
    ],
  }),
});

/* ==========================================================================
 * 2. CUSTOM MENU & PUBLIC ENTRY POINTS
 * ========================================================================== */

/**
 * Adds a reviewer-friendly menu when attached to a Google Sheet.
 */
function onOpen() {
  try {
    SpreadsheetApp.getUi()
      .createMenu('3SVK Funnel Automation')
      .addItem('1. Setup / Reset Test Workbook', 'setupTestWorkbook')
      .addItem('2. Run Test Pipeline (Dry-Run Enrichment)', 'runTestPipeline')
      .addSeparator()
      .addItem('Check Daily Quota Status', 'logDailyQuotaStatus')
      .addItem('Log Script Properties Template', 'configureScriptPropertiesTemplate')
      .addToUi();
  } catch (err) {
    // Non-UI context (standalone trigger / CLI test) — safe to ignore.
    Logger.log('onOpen skipped (no spreadsheet UI context): ' + err.message);
  }
}

/**
 * Primary reviewer entry point: sets up tabs if missing and runs the full
 * pipeline end-to-end against Raw_Sample_Leads in safe dry-run enrichment mode.
 *
 * @return {Object} Structured summary of run counts, status, and output tabs.
 */
function runTestPipeline() {
  return runLeadPipeline_({
    mode: 'TEST_DRY_RUN',
    enableExternalEnrichment: false,
    enableWebhook: false,
    overwriteDerivedTabs: true,
    autoSetupIfMissing: true,
  });
}

/**
 * Production trigger entry point (attach to a daily/hourly time-driven trigger).
 * External enrichment & webhook fire only when configured in Script Properties.
 *
 * @param {Object=} options Optional overrides.
 * @return {Object} Structured run summary.
 */
function runProductionPipeline(options) {
  const opts = options || {};
  return runLeadPipeline_({
    mode: 'PRODUCTION',
    enableExternalEnrichment: opts.enableExternalEnrichment !== false,
    enableWebhook: Boolean(opts.enableWebhook),
    overwriteDerivedTabs: false,
    autoSetupIfMissing: false,
  });
}

/**
 * Logs exact Script Property names expected by this module (never real secrets).
 */
function configureScriptPropertiesTemplate() {
  const template = {
    SPREADSHEET_ID: '<optional_for_standalone_script>',
    ENRICHMENT_API_URL: 'https://api.example-enrichment.invalid/v1/company',
    ENRICHMENT_API_KEY: '<store_in_script_properties_only>',
    WEBHOOK_URL: 'https://hooks.example.invalid/3svk-funnel-summary',
    WEBHOOK_AUTH_TOKEN: '<optional_bearer_token>',
    FUNNEL_HASH_SALT: '<random_32_char_salt_for_sha256_tokens>',
    MAX_DAILY_RUNS: String(APP_CONFIG.QUOTAS.DEFAULT_MAX_DAILY_RUNS),
    MAX_DAILY_FETCHES: String(APP_CONFIG.QUOTAS.DEFAULT_MAX_DAILY_FETCHES),
  };
  Logger.log('Script Properties Template (Project Settings -> Script Properties):');
  Logger.log(JSON.stringify(template, null, 2));
  return template;
}

/**
 * Reports today's persisted quota counters without mutating state.
 *
 * @return {Object} Daily run & fetch usage plus caps.
 */
function getDailyQuotaStatus() {
  const props = PropertiesService.getScriptProperties();
  const dateKey = getTodayDateKey_();
  const maxRuns = parsePositiveInt_(
    props.getProperty(APP_CONFIG.PROP_KEYS.MAX_DAILY_RUNS),
    APP_CONFIG.QUOTAS.DEFAULT_MAX_DAILY_RUNS
  );
  const maxFetches = parsePositiveInt_(
    props.getProperty(APP_CONFIG.PROP_KEYS.MAX_DAILY_FETCHES),
    APP_CONFIG.QUOTAS.DEFAULT_MAX_DAILY_FETCHES
  );
  const usedRuns = parsePositiveInt_(props.getProperty('QUOTA_RUNS_' + dateKey), 0);
  const usedFetches = parsePositiveInt_(props.getProperty('QUOTA_FETCHES_' + dateKey), 0);

  return {
    dateKey: dateKey,
    runsUsed: usedRuns,
    runsLimit: maxRuns,
    runsRemaining: Math.max(0, maxRuns - usedRuns),
    fetchesUsed: usedFetches,
    fetchesLimit: maxFetches,
    fetchesRemaining: Math.max(0, maxFetches - usedFetches),
  };
}

function logDailyQuotaStatus() {
  const status = getDailyQuotaStatus();
  Logger.log(JSON.stringify(status, null, 2));
  return status;
}

/* ==========================================================================
 * 3. CORE PIPELINE ORCHESTRATOR
 * ========================================================================== */

/**
 * Orchestrates locking, quota checks, normalization, dedup, scoring, optional
 * enrichment, PII-free funnel mapping, and audit logging.
 *
 * @param {Object} opts Pipeline execution options.
 * @return {Object} Execution summary.
 */
function runLeadPipeline_(opts) {
  const startedAt = new Date();
  const runId = generateRunId_(startedAt);
  const stats = {
    run_id: runId,
    timestamp: formatTimestamp_(startedAt),
    mode: opts.mode || 'TEST_DRY_RUN',
    rows_read: 0,
    clean_added: 0,
    review_routed: 0,
    duplicates_skipped: 0,
    conflicts_flagged: 0,
    invalid_or_incomplete: 0,
    external_calls: 0,
    retries_attempted: 0,
    errors_count: 0,
    daily_run_count: 0,
    daily_fetch_count: 0,
    duration_ms: 0,
    status: 'INIT',
    notes: '',
  };

  let lock = null;
  let ss = null;

  try {
    ss = getTargetSpreadsheet_();

    // 1. Acquire script lock to prevent concurrent-edit collisions.
    lock = LockService.getScriptLock();
    const lockAcquired = lock.tryLock(APP_CONFIG.QUOTAS.LOCK_TIMEOUT_MS);
    if (!lockAcquired) {
      stats.status = 'LOCK_BUSY';
      stats.errors_count = 1;
      stats.notes = 'Skipped run: could not acquire ScriptLock within ' +
        APP_CONFIG.QUOTAS.LOCK_TIMEOUT_MS + 'ms.';
      safeAppendRunLog_(ss, stats);
      Logger.log(JSON.stringify(stats, null, 2));
      return stats;
    }

    // 2. Enforce daily run quota before doing expensive sheet/network work.
    const runQuota = checkAndIncrementDailyQuota_(
      'RUNS',
      APP_CONFIG.PROP_KEYS.MAX_DAILY_RUNS,
      APP_CONFIG.QUOTAS.DEFAULT_MAX_DAILY_RUNS
    );
    stats.daily_run_count = runQuota.used;
    if (!runQuota.allowed) {
      stats.status = 'QUOTA_EXCEEDED';
      stats.notes = 'Daily run cap reached (' + runQuota.used + '/' + runQuota.limit + '). Failing gracefully.';
      safeAppendRunLog_(ss, stats);
      Logger.log(JSON.stringify(stats, null, 2));
      return stats;
    }

    // 3. Ensure workbook tabs exist when running test mode.
    if (opts.autoSetupIfMissing && !ss.getSheetByName(APP_CONFIG.SHEETS.RAW_SAMPLE)) {
      setupTestWorkbook();
    }

    const rawSheet = requireSheet_(ss, APP_CONFIG.SHEETS.RAW_SAMPLE);
    const masterSheet = ensureSheetWithHeaders_(ss, APP_CONFIG.SHEETS.LEADS_MASTER, APP_CONFIG.HEADERS.LEADS_MASTER);
    const cleanSheet = ensureSheetWithHeaders_(ss, APP_CONFIG.SHEETS.CLEAN_LEADS, APP_CONFIG.HEADERS.CLEAN_LEADS);
    const reviewSheet = ensureSheetWithHeaders_(ss, APP_CONFIG.SHEETS.REVIEW_NEEDED, APP_CONFIG.HEADERS.REVIEW_NEEDED);
    const funnelSheet = ensureSheetWithHeaders_(ss, APP_CONFIG.SHEETS.FUNNEL_PREVIEW, APP_CONFIG.HEADERS.FUNNEL_PREVIEW);
    ensureSheetWithHeaders_(ss, APP_CONFIG.SHEETS.RUN_LOGS, APP_CONFIG.HEADERS.RUN_LOGS);

    // 4. Load raw rows and existing master index.
    const rawObjects = readSheetAsObjects_(rawSheet, APP_CONFIG.HEADERS.RAW_SAMPLE);
    const masterIndex = buildMasterIndex_(readSheetAsObjects_(masterSheet, APP_CONFIG.HEADERS.LEADS_MASTER));
    const batchSeen = createBatchSeenTracker_();

    stats.rows_read = rawObjects.length;

    const cleanRows = [];
    const reviewRows = [];
    const funnelRows = [];
    const funnelSalt = getOrWarnFunnelSalt_();

    // 5. Process each row deterministically.
    for (let i = 0; i < rawObjects.length; i++) {
      const entry = rawObjects[i];
      const sourceRow = i + 2; // +2 accounts for 1-based indexing + header row

      const normalized = normalizeLeadRecord(entry, sourceRow);
      const routingDecision = evaluateDedupAndRouting(normalized, masterIndex, batchSeen);

      if (routingDecision.destination === 'REVIEW_NEEDED') {
        stats.review_routed += 1;
        if (routingDecision.category === 'DUPLICATE') {
          stats.duplicates_skipped += 1;
        } else if (routingDecision.category === 'CONFLICT') {
          stats.conflicts_flagged += 1;
        } else {
          stats.invalid_or_incomplete += 1;
        }

        reviewRows.push([
          runId,
          normalized.source_lead_id,
          sourceRow,
          routingDecision.reason_code,
          routingDecision.reason_detail,
          normalized.raw_contact_name,
          normalized.raw_email,
          normalized.normalized_email,
          normalized.raw_company_name,
          normalized.root_domain,
          normalized.company_domain_key,
          normalized.org_type,
          normalized.warnings.join('; '),
          routingDecision.suggested_action,
          stats.timestamp,
        ]);
        continue;
      }

      // Register accepted key in batch tracker so subsequent identical rows are caught.
      registerInBatchTracker_(batchSeen, normalized);

      // Optional external enrichment wrapped in quota + retry/backoff guard.
      const enrichmentResult = enrichLeadSafe_(normalized, {
        enableExternal: Boolean(opts.enableExternalEnrichment),
      });
      stats.external_calls += enrichmentResult.externalCalls;
      stats.retries_attempted += enrichmentResult.retries;
      if (enrichmentResult.errorCount > 0) {
        stats.errors_count += enrichmentResult.errorCount;
      }

      const enrichedLead = enrichmentResult.lead;
      if (enrichmentResult.warning) {
        enrichedLead.warnings.push(enrichmentResult.warning);
      }

      // Deterministic non-sales Revenue-Fit scoring (0-100).
      const scoreResult = scoreLeadFit(enrichedLead);

      // PII-free verification funnel mapping (decoupled from certificates.json).
      const funnelRecord = buildVerificationFunnelRecord_(enrichedLead, scoreResult, startedAt, funnelSalt);
      assertNoPublicPii_(funnelRecord);

      cleanRows.push([
        runId,
        enrichedLead.source_lead_id,
        enrichedLead.contact_name,
        enrichedLead.normalized_email,
        enrichedLead.company_name,
        enrichedLead.root_domain,
        enrichedLead.company_domain_key,
        enrichedLead.org_type,
        enrichedLead.team_size_num,
        enrichedLead.email_is_freemail,
        scoreResult.totalScore,
        scoreResult.tier,
        JSON.stringify(scoreResult.breakdown),
        enrichmentResult.status,
        enrichedLead.warnings.join('; '),
        funnelRecord.partner_ref_token,
        funnelRecord.funnel_event_id,
        stats.timestamp,
      ]);

      funnelRows.push([
        funnelRecord.funnel_event_id,
        funnelRecord.partner_ref_token,
        funnelRecord.program_track,
        funnelRecord.org_category,
        funnelRecord.tier,
        funnelRecord.fit_score_band,
        funnelRecord.source_channel,
        funnelRecord.certificate_schema_version,
        funnelRecord.pii_redacted,
        funnelRecord.event_date,
        funnelRecord.verification_portal_ref,
      ]);

      stats.clean_added += 1;
    }

    // 6. Batch write output tabs (minimizes SpreadsheetApp RPC calls).
    writeRowsToSheet_(cleanSheet, APP_CONFIG.HEADERS.CLEAN_LEADS, cleanRows, Boolean(opts.overwriteDerivedTabs));
    writeRowsToSheet_(reviewSheet, APP_CONFIG.HEADERS.REVIEW_NEEDED, reviewRows, Boolean(opts.overwriteDerivedTabs));
    writeRowsToSheet_(funnelSheet, APP_CONFIG.HEADERS.FUNNEL_PREVIEW, funnelRows, Boolean(opts.overwriteDerivedTabs));

    // Refresh daily fetch count snapshot for audit logs.
    stats.daily_fetch_count = getDailyQuotaStatus().fetchesUsed;

    // 7. Optional webhook notification (only in production when configured).
    if (opts.enableWebhook) {
      const webhookRes = notifyWebhookSafe_({
        event: '3svk_lead_pipeline_completed',
        task_id: APP_CONFIG.TASK_ID,
        run_id: runId,
        mode: stats.mode,
        rows_read: stats.rows_read,
        clean_added: stats.clean_added,
        review_routed: stats.review_routed,
        status: stats.errors_count > 0 ? 'PARTIAL_SUCCESS' : 'SUCCESS',
      });
      stats.external_calls += webhookRes.externalCalls;
      stats.retries_attempted += webhookRes.retries;
      stats.errors_count += webhookRes.errorCount;
      stats.daily_fetch_count = getDailyQuotaStatus().fetchesUsed;
    }

    stats.status = stats.errors_count > 0 ? 'PARTIAL_SUCCESS' : 'SUCCESS';
    stats.notes = [
      'Processed ' + stats.rows_read + ' rows',
      stats.clean_added + ' clean',
      stats.review_routed + ' review (' + stats.duplicates_skipped + ' dup, ' +
        stats.conflicts_flagged + ' conflict, ' + stats.invalid_or_incomplete + ' incomplete/invalid)',
      'PII-free funnel preview updated',
    ].join(' | ');
  } catch (err) {
    stats.status = 'FAILED';
    stats.errors_count += 1;
    stats.notes = 'Unhandled pipeline error: ' + (err && err.message ? err.message : String(err));
    Logger.log('Pipeline failure: ' + (err && err.stack ? err.stack : stats.notes));
  } finally {
    stats.duration_ms = Math.max(0, new Date().getTime() - startedAt.getTime());
    if (ss) {
      safeAppendRunLog_(ss, stats);
    }
    if (lock && lock.hasLock()) {
      lock.releaseLock();
    }
  }

  Logger.log('=== 3SVK Pipeline Summary ===\n' + JSON.stringify(stats, null, 2));
  return stats;
}

/* ==========================================================================
 * 4. MODULE 1: DATA HYGIENE & NORMALIZATION
 * ========================================================================== */

/**
 * Collapses repeated whitespace and trims leading/trailing spaces.
 *
 * @param {*} value Raw input value.
 * @return {string} Cleaned single-spaced string.
 */
function normalizeWhitespace(value) {
  if (value === null || value === undefined) {
    return '';
  }
  return String(value).replace(/\s+/g, ' ').trim();
}

/**
 * Converts a string into clean title case while preserving domain acronyms
 * (AI, SaaS, MSME, LLP, Pvt, Ltd, EdTech, CRM, API, etc.).
 *
 * @param {*} value Raw text.
 * @return {string} Smart title-cased string.
 */
function toSmartTitleCase(value) {
  const cleaned = normalizeWhitespace(value);
  if (!cleaned) {
    return '';
  }
  return cleaned
    .split(' ')
    .map(function (token) {
      // Preserve dotted honorifics like "Dr." or initials like "S."
      if (/^[a-zA-Z]\.$/.test(token)) {
        return token.toUpperCase();
      }
      const lower = token.toLowerCase().replace(/[^a-z0-9]/g, '');
      if (Object.prototype.hasOwnProperty.call(APP_CONFIG.ACRONYMS, lower)) {
        const prefixMatch = token.match(/^[^a-zA-Z0-9]*/);
        const suffixMatch = token.match(/[^a-zA-Z0-9]*$/);
        const prefix = prefixMatch ? prefixMatch[0] : '';
        const suffix = suffixMatch ? suffixMatch[0] : '';
        return prefix + APP_CONFIG.ACRONYMS[lower] + suffix;
      }
      // Preserve intentional camelCase/PascalCase brand tokens (e.g., MetricPulse, OpsPilot)
      if (/[a-z]/.test(token) && /[A-Z]/.test(token.slice(1))) {
        return token;
      }
      // Handle hyphenated words (e.g., "multi-stage" -> "Multi-Stage")
      return token
        .toLowerCase()
        .replace(/(^|[-/&(])([a-z])/g, function (_, sep, ch) {
          return sep + ch.toUpperCase();
        });
    })
    .join(' ');
}

/**
 * Normalizes and validates an email address.
 *
 * @param {*} rawEmail Raw email string.
 * @return {{email: string, valid: boolean, domain: string, isFreeMail: boolean, reason: string}}
 */
function normalizeEmail(rawEmail) {
  const trimmed = normalizeWhitespace(rawEmail).toLowerCase();
  if (!trimmed) {
    return { email: '', valid: false, domain: '', isFreeMail: false, reason: 'MISSING_EMAIL' };
  }
  // Reject spaces, double '@', missing TLD, leading/trailing dots in local/domain parts
  const emailRegex = /^[a-z0-9](?:[a-z0-9._%+-]{0,62}[a-z0-9_%+-])?@[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/;
  if (!emailRegex.test(trimmed) || trimmed.indexOf('..') !== -1) {
    return { email: trimmed, valid: false, domain: '', isFreeMail: false, reason: 'INVALID_EMAIL' };
  }
  const parts = trimmed.split('@');
  const rawDomain = parts[1];
  const rootDomain = extractRootDomain(rawDomain);
  const isFreeMail = APP_CONFIG.FREE_MAIL_DOMAINS.indexOf(rootDomain) !== -1 ||
    APP_CONFIG.FREE_MAIL_DOMAINS.indexOf(rawDomain) !== -1;

  return {
    email: trimmed,
    valid: true,
    domain: rootDomain,
    isFreeMail: isFreeMail,
    reason: '',
  };
}

/**
 * Extracts a normalized root domain from a URL, hostname, or email address.
 * Handles common multi-part public suffixes (.co.in, .ac.in, .co.uk, etc.).
 *
 * @param {*} input URL, domain, or email address.
 * @return {string} Lowercase root domain, or empty string if unparseable.
 */
function extractRootDomain(input) {
  let value = normalizeWhitespace(input).toLowerCase();
  if (!value) {
    return '';
  }
  if (value.indexOf('@') !== -1 && value.indexOf('://') === -1) {
    const emailParts = value.split('@');
    if (emailParts.length !== 2) {
      return '';
    }
    value = emailParts[1];
  }
  // Strip protocol, path, query, fragment, port, and leading www.
  value = value
    .replace(/^https?:\/\//, '')
    .replace(/[/?#].*$/, '')
    .replace(/:\d+$/, '')
    .replace(/^www\./, '')
    .replace(/\.+$/, '');

  if (!value || value.indexOf('.') === -1 || !/^[a-z0-9.-]+$/.test(value)) {
    return '';
  }

  const labels = value.split('.').filter(Boolean);
  if (labels.length <= 2) {
    return labels.join('.');
  }
  const lastTwo = labels.slice(-2).join('.');
  if (APP_CONFIG.MULTI_PART_TLDS.indexOf(lastTwo) !== -1 && labels.length >= 3) {
    return labels.slice(-3).join('.');
  }
  return lastTwo;
}

/**
 * Produces a deterministic composite deduplication key: "<root_domain>::<company_slug>".
 * Removes common legal suffixes so "EduSkill Academy Pvt Ltd" matches "EduSkill Academy".
 *
 * @param {string} companyName Normalized or raw company name.
 * @param {string} rootDomain Normalized root domain.
 * @return {string} Composite dedup key (or empty string if missing both parts).
 */
function buildCompanyDomainKey(companyName, rootDomain) {
  const cleanDomain = extractRootDomain(rootDomain);
  const slug = normalizeWhitespace(companyName)
    .toLowerCase()
    .replace(/\b(pvt|private|ltd|limited|llp|inc|corp|corporation|co|company|plc)\b\.?/g, ' ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .replace(/\s+/g, '-');

  if (!cleanDomain && !slug) {
    return '';
  }
  return (cleanDomain || 'no-domain') + '::' + (slug || 'no-company');
}

/**
 * Parses numeric team size from integers, strings ("45"), or ranges ("51-200").
 *
 * @param {*} rawSize Raw team size cell value.
 * @return {number} Estimated numeric team size (0 if unknown).
 */
function parseTeamSize(rawSize) {
  const text = normalizeWhitespace(rawSize).replace(/,/g, '');
  if (!text) {
    return 0;
  }
  const rangeMatch = text.match(/^(\d+)\s*[-\u2013to]+\s*(\d+)$/i);
  if (rangeMatch) {
    return Math.round((parseInt(rangeMatch[1], 10) + parseInt(rangeMatch[2], 10)) / 2);
  }
  const singleMatch = text.match(/(\d+)/);
  if (singleMatch) {
    return Math.max(0, parseInt(singleMatch[1], 10));
  }
  return 0;
}

/**
 * Standardizes org_type strings into canonical internal slugs.
 *
 * @param {*} rawOrgType Raw org type string.
 * @return {string} Canonical org type slug.
 */
function normalizeOrgType(rawOrgType) {
  const val = normalizeWhitespace(rawOrgType).toLowerCase().replace(/[\s/-]+/g, '_');
  if (!val) return 'other';
  if (/sponsor|training|bootcamp|workshop/.test(val)) return 'training_sponsor';
  if (/college|university|academic|institute|campus/.test(val)) return 'college_partner';
  if (/edtech|lms|education/.test(val)) return 'edtech';
  if (/saas|software/.test(val)) return 'saas';
  if (/msme|sme|manufactur|export|smb/.test(val)) return 'msme';
  if (/agency|consult/.test(val)) return 'agency';
  if (/startup|venture/.test(val)) return 'startup';
  if (/ngo|community|nonprofit|club/.test(val)) return 'community';
  return 'other';
}

/**
 * Normalizes a single raw lead record and collects validation errors + warnings.
 *
 * @param {Object} raw Raw sheet row object.
 * @param {number} sourceRow 1-based sheet row number.
 * @return {Object} Normalized lead structure.
 */
function normalizeLeadRecord(raw, sourceRow) {
  const rawContact = normalizeWhitespace(raw.contact_name);
  const rawEmail = normalizeWhitespace(raw.email);
  const rawCompany = normalizeWhitespace(raw.company_name);
  const rawWebsite = normalizeWhitespace(raw.website);
  const rawOrgType = normalizeWhitespace(raw.org_type);
  const rawSource = normalizeWhitespace(raw.source_channel) || 'inbound_form';
  const rawNotes = normalizeWhitespace(raw.use_case_notes);

  const emailInfo = normalizeEmail(rawEmail);
  const websiteDomain = extractRootDomain(rawWebsite);
  const orgDomain = !emailInfo.isFreeMail && emailInfo.domain ? emailInfo.domain : websiteDomain;
  const warnings = [];
  const errors = [];

  if (!rawCompany) {
    errors.push({ code: 'MISSING_COMPANY', detail: 'Company / organization name is blank.' });
  }
  if (!emailInfo.valid) {
    errors.push({
      code: emailInfo.reason,
      detail: emailInfo.reason === 'MISSING_EMAIL'
        ? 'Email field is empty.'
        : 'Email format failed validation: ' + rawEmail,
    });
  } else if (emailInfo.isFreeMail) {
    if (websiteDomain) {
      warnings.push('FREEMAIL_WITH_CORP_SITE');
    } else {
      errors.push({
        code: 'FREEMAIL_NO_CORP_DOMAIN',
        detail: 'Free-mail domain (' + emailInfo.domain + ') provided without corporate website.',
      });
    }
  }

  if (emailInfo.valid && !emailInfo.isFreeMail && websiteDomain && emailInfo.domain !== websiteDomain) {
    warnings.push('EMAIL_WEBSITE_DOMAIN_MISMATCH:' + emailInfo.domain + '!=' + websiteDomain);
  }

  const companyName = toSmartTitleCase(rawCompany);
  const contactName = toSmartTitleCase(rawContact);
  const teamSizeNum = parseTeamSize(raw.team_size);
  const orgType = normalizeOrgType(rawOrgType);
  const companyDomainKey = buildCompanyDomainKey(companyName, orgDomain);

  if (!contactName) {
    warnings.push('MISSING_CONTACT_NAME');
  }
  if (!teamSizeNum) {
    warnings.push('UNKNOWN_TEAM_SIZE');
  }

  return {
    source_lead_id: normalizeWhitespace(raw.lead_id) || ('ROW-' + sourceRow),
    source_row: sourceRow,
    raw_contact_name: rawContact,
    raw_email: rawEmail,
    raw_company_name: rawCompany,
    raw_website: rawWebsite,
    contact_name: contactName,
    normalized_email: emailInfo.email,
    email_valid: emailInfo.valid,
    email_is_freemail: emailInfo.isFreeMail,
    company_name: companyName,
    root_domain: orgDomain,
    company_domain_key: companyDomainKey,
    org_type: orgType,
    team_size_num: teamSizeNum,
    automation_readiness_raw: normalizeWhitespace(raw.automation_readiness),
    source_channel: rawSource.toLowerCase().replace(/\s+/g, '_'),
    use_case_notes: rawNotes,
    submitted_at: normalizeWhitespace(raw.submitted_at),
    errors: errors,
    warnings: warnings,
  };
}

/* ==========================================================================
 * 5. MODULE 2: DEDUPLICATION & ROUTING
 * ========================================================================== */

/**
 * Builds fast O(1) lookup maps from Leads_Master.
 *
 * @param {Array<Object>} masterRows Existing master records.
 * @return {Object} Index maps by email, company_domain_key, and root_domain.
 */
function buildMasterIndex_(masterRows) {
  const byEmail = new Map();
  const byCompanyKey = new Map();
  const byDomain = new Map();

  for (let i = 0; i < masterRows.length; i++) {
    const row = masterRows[i];
    const email = normalizeEmail(row.normalized_email || row.email).email;
    const company = normalizeWhitespace(row.company_name);
    const domain = extractRootDomain(row.root_domain || email);
    const companyKey = normalizeWhitespace(row.company_domain_key) || buildCompanyDomainKey(company, domain);
    const record = {
      master_id: normalizeWhitespace(row.master_id) || ('MASTER-' + (i + 2)),
      email: email,
      company_name: company,
      root_domain: domain,
      company_domain_key: companyKey,
    };

    if (email) {
      byEmail.set(email, record);
    }
    if (companyKey) {
      byCompanyKey.set(companyKey, record);
    }
    if (domain && APP_CONFIG.FREE_MAIL_DOMAINS.indexOf(domain) === -1) {
      if (!byDomain.has(domain)) {
        byDomain.set(domain, []);
      }
      byDomain.get(domain).push(record);
    }
  }

  return { byEmail: byEmail, byCompanyKey: byCompanyKey, byDomain: byDomain };
}

function createBatchSeenTracker_() {
  return {
    emails: new Set(),
    companyKeys: new Set(),
  };
}

function registerInBatchTracker_(tracker, lead) {
  if (lead.normalized_email) {
    tracker.emails.add(lead.normalized_email);
  }
  if (lead.company_domain_key) {
    tracker.companyKeys.add(lead.company_domain_key);
  }
}

/**
 * Evaluates validation errors, master deduplication/conflicts, and in-batch
 * duplicates to route a normalized lead cleanly.
 *
 * @param {Object} lead Normalized lead record.
 * @param {Object} masterIndex Lookup maps built from Leads_Master.
 * @param {Object} batchSeen Tracker of keys already accepted in this batch.
 * @return {Object} Routing decision object.
 */
function evaluateDedupAndRouting(lead, masterIndex, batchSeen) {
  // 1. Hard validation failures (incomplete / invalid) -> Review_Needed
  if (lead.errors.length > 0) {
    const primary = lead.errors[0];
    return {
      destination: 'REVIEW_NEEDED',
      category: 'INVALID',
      reason_code: primary.code,
      reason_detail: lead.errors.map(function (e) { return e.detail; }).join(' '),
      suggested_action: 'Enrich or correct missing/invalid field before re-running pipeline.',
    };
  }

  // 2. Match by normalized email against Leads_Master
  if (masterIndex.byEmail.has(lead.normalized_email)) {
    const existing = masterIndex.byEmail.get(lead.normalized_email);
    const sameKey = existing.company_domain_key === lead.company_domain_key;
    if (!sameKey) {
      return {
        destination: 'REVIEW_NEEDED',
        category: 'CONFLICT',
        reason_code: 'EMAIL_COMPANY_CONFLICT',
        reason_detail: 'Email matches ' + existing.master_id +
          ' ("' + existing.company_name + '") but incoming company is "' + lead.company_name + '".',
        suggested_action: 'Verify whether org rebranded or email was reused across entities.',
      };
    }
    return {
      destination: 'REVIEW_NEEDED',
      category: 'DUPLICATE',
      reason_code: 'DUPLICATE_EMAIL_MASTER',
      reason_detail: 'Matches existing Leads_Master record ' + existing.master_id + ' by normalized email.',
      suggested_action: 'Skip insert; update existing master record only if new metadata is verified.',
    };
  }

  // 3. Match by composite company+domain key against Leads_Master
  if (lead.company_domain_key && masterIndex.byCompanyKey.has(lead.company_domain_key)) {
    const existingByKey = masterIndex.byCompanyKey.get(lead.company_domain_key);
    return {
      destination: 'REVIEW_NEEDED',
      category: 'DUPLICATE',
      reason_code: 'DUPLICATE_COMPANY_KEY_MASTER',
      reason_detail: 'Company+domain key matches ' + existingByKey.master_id +
        ' (' + existingByKey.email + '). New email: ' + lead.normalized_email + '.',
      suggested_action: 'Confirm secondary stakeholder before linking to existing organization.',
    };
  }

  // 4. Domain-only match against Leads_Master with different company name -> conflict review
  if (lead.root_domain && masterIndex.byDomain.has(lead.root_domain)) {
    const matches = masterIndex.byDomain.get(lead.root_domain);
    const existingNames = matches.map(function (m) { return m.company_name + ' (' + m.master_id + ')'; }).join(', ');
    return {
      destination: 'REVIEW_NEEDED',
      category: 'CONFLICT',
      reason_code: 'DOMAIN_CONFLICT_REVIEW',
      reason_detail: 'Root domain "' + lead.root_domain + '" already belongs to: ' + existingNames + '.',
      suggested_action: 'Confirm whether this is a subsidiary/division or a duplicate entry.',
    };
  }

  // 5. In-batch duplicates (same run)
  if (batchSeen.emails.has(lead.normalized_email) || batchSeen.companyKeys.has(lead.company_domain_key)) {
    return {
      destination: 'REVIEW_NEEDED',
      category: 'DUPLICATE',
      reason_code: 'DUPLICATE_IN_BATCH',
      reason_detail: 'Duplicate email or company+domain key already accepted earlier in this batch.',
      suggested_action: 'Deduplicate upstream form export or retain earliest submission.',
    };
  }

  return {
    destination: 'CLEAN_LEADS',
    category: 'NEW',
    reason_code: 'OK',
    reason_detail: 'Unique and validated.',
    suggested_action: 'Ready for scoring and verification funnel mapping.',
  };
}

/* ==========================================================================
 * 6. MODULE 3: REVENUE-FIT SCORING (NON-SALES, DETERMINISTIC 0-100)
 * ========================================================================== */

/**
 * Computes a deterministic, transparent 0-100 fit score and assigns a
 * non-sales program/workflow tier.
 *
 * Weights:
 *   - Organization Type:       0-35 pts
 *   - Team Size & Scale:       0-25 pts
 *   - Automation Readiness:    0-30 pts
 *   - Data Completeness Bonus: 0-10 pts
 *
 * @param {Object} lead Normalized (and optionally enriched) lead record.
 * @return {Object} Score total, per-factor breakdown, tier, and version.
 */
function scoreLeadFit(lead) {
  // Factor 1: Organization Type (0-35)
  const orgWeights = {
    training_sponsor: 35,
    college_partner: 30,
    edtech: 30,
    saas: 28,
    msme: 26,
    agency: 22,
    startup: 20,
    community: 20,
    other: 8,
  };
  const orgScore = Object.prototype.hasOwnProperty.call(orgWeights, lead.org_type)
    ? orgWeights[lead.org_type]
    : 8;

  // Factor 2: Team Size & Scale Signals (0-25)
  let sizeScore = 4;
  if (lead.team_size_num >= 200) sizeScore = 25;
  else if (lead.team_size_num >= 100) sizeScore = 22;
  else if (lead.team_size_num >= 40) sizeScore = 18;
  else if (lead.team_size_num >= 15) sizeScore = 14;
  else if (lead.team_size_num >= 5) sizeScore = 9;
  else if (lead.team_size_num > 0) sizeScore = 5;

  // Factor 3: Automation Readiness & Keyword Signals (0-30)
  const readinessText = (lead.automation_readiness_raw || '').toLowerCase();
  let readinessScore = 8;
  if (readinessText === 'high' || readinessText === '5' || readinessText === '4') {
    readinessScore = 24;
  } else if (readinessText === 'medium' || readinessText === '3') {
    readinessScore = 16;
  } else if (readinessText === 'low' || readinessText === '1' || readinessText === '2') {
    readinessScore = 6;
  }
  const signalKeywords = /api|webhook|zapier|make|n8n|apps script|spreadsheet|manual|crm|automation|funnel|workflow|bootcamp|sponsor|cohort/;
  if (signalKeywords.test((lead.use_case_notes || '').toLowerCase())) {
    readinessScore = Math.min(30, readinessScore + 6);
  }

  // Factor 4: Data Quality & Completeness Bonus (0-10)
  let qualityScore = 0;
  if (lead.contact_name) qualityScore += 2;
  if (lead.email_valid && !lead.email_is_freemail) qualityScore += 4;
  else if (lead.email_valid) qualityScore += 1;
  if (lead.root_domain) qualityScore += 2;
  if (lead.use_case_notes) qualityScore += 2;

  const rawTotal = orgScore + sizeScore + readinessScore + qualityScore;
  const totalScore = Math.max(0, Math.min(100, rawTotal));

  // Deterministic tier assignment (non-sales program routing)
  let tier = 'Low_Fit_Archive';
  if (lead.org_type === 'training_sponsor' && totalScore >= 70) {
    tier = 'Workshop_Sponsor';
  } else if ((lead.org_type === 'college_partner' || lead.org_type === 'edtech' || lead.org_type === 'community') && totalScore >= 55) {
    tier = 'Partner_Referral';
  } else if ((lead.org_type === 'saas' || lead.org_type === 'msme' || lead.org_type === 'agency' || lead.org_type === 'startup') && totalScore >= 58) {
    tier = 'Workflow_Audit';
  } else if (totalScore >= 38) {
    tier = 'Nurture_Queue';
  }

  return {
    totalScore: totalScore,
    tier: tier,
    scoringVersion: APP_CONFIG.SCORING_VERSION,
    breakdown: {
      org_type: orgScore,
      team_size: sizeScore,
      automation_readiness: readinessScore,
      data_quality: qualityScore,
      max_possible: 100,
    },
  };
}

/* ==========================================================================
 * 7. MODULE 4: RESILIENCE, QUOTA GUARDS & EXTERNAL FETCH WRAPPER
 * ========================================================================== */

/**
 * Checks and increments a date-scoped daily quota counter in PropertiesService.
 *
 * @param {string} counterName Logical bucket name (e.g., 'RUNS', 'FETCHES').
 * @param {string} limitPropKey Script Property key overriding default cap.
 * @param {number} defaultLimit Safe fallback cap.
 * @return {{allowed: boolean, used: number, limit: number}}
 */
function checkAndIncrementDailyQuota_(counterName, limitPropKey, defaultLimit) {
  const props = PropertiesService.getScriptProperties();
  const dateKey = getTodayDateKey_();
  const storageKey = 'QUOTA_' + counterName + '_' + dateKey;
  const limit = parsePositiveInt_(props.getProperty(limitPropKey), defaultLimit);
  const current = parsePositiveInt_(props.getProperty(storageKey), 0);

  if (current >= limit) {
    return { allowed: false, used: current, limit: limit };
  }
  const next = current + 1;
  props.setProperty(storageKey, String(next));
  return { allowed: true, used: next, limit: limit };
}

/**
 * Wraps UrlFetchApp.fetch in try/catch with bounded jittered exponential
 * backoff and Retry-After header support. Never retries non-retryable 4xx errors.
 *
 * @param {string} url Target HTTPS endpoint.
 * @param {Object} fetchOptions UrlFetchApp options object.
 * @param {number=} maxRetries Optional retry override.
 * @return {{ok: boolean, statusCode: number, body: string, attempts: number, retries: number, error: string}}
 */
function fetchWithExponentialBackoff_(url, fetchOptions, maxRetries) {
  const retriesLimit = typeof maxRetries === 'number' ? maxRetries : APP_CONFIG.QUOTAS.MAX_RETRIES;
  const options = Object.assign({ muteHttpExceptions: true }, fetchOptions || {});

  let attempt = 0;
  let lastStatus = 0;
  let lastBody = '';
  let lastError = '';

  while (attempt <= retriesLimit) {
    // Enforce daily fetch quota before every external HTTP attempt.
    const fetchQuota = checkAndIncrementDailyQuota_(
      'FETCHES',
      APP_CONFIG.PROP_KEYS.MAX_DAILY_FETCHES,
      APP_CONFIG.QUOTAS.DEFAULT_MAX_DAILY_FETCHES
    );
    if (!fetchQuota.allowed) {
      return {
        ok: false,
        statusCode: 0,
        body: '',
        attempts: attempt,
        retries: Math.max(0, attempt - 1),
        error: 'DAILY_FETCH_QUOTA_EXCEEDED (' + fetchQuota.used + '/' + fetchQuota.limit + ')',
      };
    }

    attempt += 1;
    try {
      const response = UrlFetchApp.fetch(url, options);
      lastStatus = response.getResponseCode();
      lastBody = response.getContentText() || '';

      if (lastStatus >= 200 && lastStatus < 300) {
        return {
          ok: true,
          statusCode: lastStatus,
          body: lastBody,
          attempts: attempt,
          retries: attempt - 1,
          error: '',
        };
      }

      // Retryable: 429 Too Many Requests & 5xx server errors
      const retryable = lastStatus === 429 || lastStatus >= 500;
      if (!retryable) {
        return {
          ok: false,
          statusCode: lastStatus,
          body: lastBody,
          attempts: attempt,
          retries: attempt - 1,
          error: 'NON_RETRYABLE_HTTP_' + lastStatus,
        };
      }

      lastError = 'HTTP_' + lastStatus;
      if (attempt <= retriesLimit) {
        const headers = response.getHeaders ? response.getHeaders() : {};
        const retryAfterRaw = headers['Retry-After'] || headers['retry-after'];
        const delayMs = computeBackoffDelayMs_(attempt, retryAfterRaw);
        Utilities.sleep(delayMs);
      }
    } catch (err) {
      lastError = err && err.message ? err.message : String(err);
      if (attempt <= retriesLimit) {
        Utilities.sleep(computeBackoffDelayMs_(attempt, null));
      }
    }
  }

  return {
    ok: false,
    statusCode: lastStatus,
    body: lastBody,
    attempts: attempt,
    retries: Math.max(0, attempt - 1),
    error: 'MAX_RETRIES_EXHAUSTED: ' + lastError,
  };
}

/**
 * Computes bounded jittered exponential backoff delay in milliseconds.
 *
 * @param {number} attempt 1-based failed attempt number.
 * @param {string|number|null} retryAfterHeader Optional Retry-After header (seconds).
 * @return {number} Sleep duration in ms.
 */
function computeBackoffDelayMs_(attempt, retryAfterHeader) {
  if (retryAfterHeader !== null && retryAfterHeader !== undefined) {
    const parsedSeconds = parseFloat(String(retryAfterHeader));
    if (!isNaN(parsedSeconds) && parsedSeconds > 0) {
      return Math.min(APP_CONFIG.QUOTAS.MAX_BACKOFF_MS, Math.round(parsedSeconds * 1000));
    }
  }
  const exp = APP_CONFIG.QUOTAS.BASE_BACKOFF_MS * Math.pow(2, attempt - 1);
  const jitter = Math.floor(Math.random() * 250);
  return Math.min(APP_CONFIG.QUOTAS.MAX_BACKOFF_MS, exp + jitter);
}

/**
 * Safe enrichment adapter. Runs in deterministic local dry-run mode unless
 * both enabled AND configured in PropertiesService.
 *
 * @param {Object} lead Normalized lead record.
 * @param {Object} opts {enableExternal: boolean}
 * @return {Object} Enrichment outcome + updated lead clone.
 */
function enrichLeadSafe_(lead, opts) {
  const clone = Object.assign({}, lead, { warnings: lead.warnings.slice() });
  if (!opts || !opts.enableExternal) {
    return {
      lead: clone,
      status: 'LOCAL_DRY_RUN_ONLY',
      externalCalls: 0,
      retries: 0,
      errorCount: 0,
      warning: '',
    };
  }

  const props = PropertiesService.getScriptProperties();
  const apiUrl = props.getProperty(APP_CONFIG.PROP_KEYS.ENRICHMENT_API_URL);
  const apiKey = props.getProperty(APP_CONFIG.PROP_KEYS.ENRICHMENT_API_KEY);
  if (!apiUrl || !apiKey) {
    return {
      lead: clone,
      status: 'SKIPPED_NO_API_CONFIG',
      externalCalls: 0,
      retries: 0,
      errorCount: 0,
      warning: 'ENRICHMENT_NOT_CONFIGURED',
    };
  }

  if (!clone.root_domain) {
    return {
      lead: clone,
      status: 'SKIPPED_NO_DOMAIN',
      externalCalls: 0,
      retries: 0,
      errorCount: 0,
      warning: '',
    };
  }

  const queryUrl = apiUrl + (apiUrl.indexOf('?') === -1 ? '?' : '&') +
    'domain=' + encodeURIComponent(clone.root_domain);

  const res = fetchWithExponentialBackoff_(queryUrl, {
    method: 'get',
    headers: {
      Authorization: 'Bearer ' + apiKey,
      Accept: 'application/json',
    },
  });

  if (!res.ok) {
    return {
      lead: clone,
      status: 'ENRICHMENT_FALLBACK_LOCAL',
      externalCalls: res.attempts,
      retries: res.retries,
      errorCount: 1,
      warning: 'ENRICHMENT_FAILED:' + res.error,
    };
  }

  try {
    const payload = JSON.parse(res.body);
    if (!clone.team_size_num && payload.employee_count) {
      clone.team_size_num = parseTeamSize(payload.employee_count);
    }
    if (clone.org_type === 'other' && payload.industry) {
      clone.org_type = normalizeOrgType(payload.industry);
    }
    return {
      lead: clone,
      status: 'ENRICHED_EXTERNAL',
      externalCalls: res.attempts,
      retries: res.retries,
      errorCount: 0,
      warning: '',
    };
  } catch (parseErr) {
    return {
      lead: clone,
      status: 'ENRICHMENT_BAD_JSON',
      externalCalls: res.attempts,
      retries: res.retries,
      errorCount: 1,
      warning: 'ENRICHMENT_PARSE_ERROR',
    };
  }
}

/**
 * Optional webhook summary sender using PropertiesService + backoff + quota guards.
 * Never sends lead PII — only aggregate run statistics.
 *
 * @param {Object} summaryPayload Aggregate-only JSON payload.
 * @return {{externalCalls: number, retries: number, errorCount: number}}
 */
function notifyWebhookSafe_(summaryPayload) {
  const props = PropertiesService.getScriptProperties();
  const webhookUrl = props.getProperty(APP_CONFIG.PROP_KEYS.WEBHOOK_URL);
  if (!webhookUrl) {
    return { externalCalls: 0, retries: 0, errorCount: 0 };
  }
  const authToken = props.getProperty(APP_CONFIG.PROP_KEYS.WEBHOOK_AUTH_TOKEN);
  const headers = { 'Content-Type': 'application/json' };
  if (authToken) {
    headers.Authorization = 'Bearer ' + authToken;
  }

  const res = fetchWithExponentialBackoff_(webhookUrl, {
    method: 'post',
    contentType: 'application/json',
    headers: headers,
    payload: JSON.stringify(summaryPayload),
  });

  return {
    externalCalls: res.attempts,
    retries: res.retries,
    errorCount: res.ok ? 0 : 1,
  };
}

/* ==========================================================================
 * 8. MODULE 5: VERIFICATION FUNNEL MAPPING (PII-FREE BOUNDARY)
 * ========================================================================== */

/**
 * Maps an internal lead/partner touchpoint to a strictly decoupled, PII-free
 * record suitable for analytics or cross-referencing against certificates.json
 * without ever exposing emails, names, phone numbers, or raw notes.
 *
 * @param {Object} lead Normalized lead record.
 * @param {Object} scoreResult Deterministic scoring output.
 * @param {Date} runDate Pipeline run timestamp.
 * @param {string} salt Secret salt from PropertiesService (or ephemeral fallback).
 * @return {Object} PII-free verification funnel mapping object.
 */
function buildVerificationFunnelRecord_(lead, scoreResult, runDate, salt) {
  const eventDate = Utilities.formatDate(runDate, APP_CONFIG.TIMEZONE, 'yyyy-MM-dd');
  const partnerSeed = salt + '|' + lead.company_domain_key;
  const eventSeed = salt + '|' + lead.company_domain_key + '|' + lead.source_lead_id + '|' + eventDate;

  const partnerHash = sha256Hex_(partnerSeed).slice(0, 12).toUpperCase();
  const eventHash = sha256Hex_(eventSeed).slice(0, 10).toUpperCase();

  let scoreBand = 'LOW_0_37';
  if (scoreResult.totalScore >= 80) scoreBand = 'HIGH_80_100';
  else if (scoreResult.totalScore >= 60) scoreBand = 'STRONG_60_79';
  else if (scoreResult.totalScore >= 38) scoreBand = 'MID_38_59';

  const trackMap = {
    Workshop_Sponsor: 'SPONSOR_LAB_TRACK',
    Partner_Referral: 'PARTNER_COHORT_REFERRAL',
    Workflow_Audit: 'B2B_WORKFLOW_AUDIT',
    Nurture_Queue: 'ECOSYSTEM_NEWSLETTER',
    Low_Fit_Archive: 'UNASSIGNED',
  };

  return {
    funnel_event_id: 'FNL-' + eventDate.replace(/-/g, '') + '-' + eventHash,
    partner_ref_token: 'PTR-' + partnerHash,
    program_track: trackMap[scoreResult.tier] || 'UNASSIGNED',
    org_category: lead.org_type,
    tier: scoreResult.tier,
    fit_score_band: scoreBand,
    source_channel: lead.source_channel,
    certificate_schema_version: 'cert-v1.0-decoupled',
    pii_redacted: true,
    event_date: eventDate,
    verification_portal_ref: 'DECOUPLED_TOKEN_ONLY_NOT_IN_CERTIFICATES_JSON',
  };
}

/**
 * Defensive assertion ensuring no PII keys ever leak into the public funnel
 * schema or certificates.json export boundary.
 *
 * @param {Object} publicRecord Candidate record for public/analytics export.
 */
function assertNoPublicPii_(publicRecord) {
  const keys = Object.keys(publicRecord || {});
  for (let i = 0; i < keys.length; i++) {
    const k = keys[i];
    if (APP_CONFIG.FORBIDDEN_PUBLIC_PII_KEYS.indexOf(k) !== -1) {
      throw new Error('PII_BOUNDARY_VIOLATION: Forbidden key "' + k + '" detected in public funnel record.');
    }
    const val = String(publicRecord[k] === undefined ? '' : publicRecord[k]);
    if (/@[a-z0-9.-]+\.[a-z]{2,}/i.test(val)) {
      throw new Error('PII_BOUNDARY_VIOLATION: Email-like value detected in field "' + k + '".');
    }
  }
}

/* ==========================================================================
 * 9. TEST WORKBOOK SETUP (20 SYNTHETIC ROWS + MASTER + 5-ROW PITCH TEMPLATE)
 * ========================================================================== */

/**
 * Idempotently creates and populates all required sheets with synthetic,
 * anonymized B2B sample data exercising every hygiene, dedup, conflict,
 * scoring, and funnel-mapping edge case.
 */
function setupTestWorkbook() {
  const ss = getTargetSpreadsheet_();

  const masterData = [
    ['M-1001', 'Ananya Deshmukh', 'ananya.deshmukh@vidyasetu.ac.in', 'VidyaSetu Institute of Technology', 'vidyasetu.ac.in', 'vidyasetu.ac.in::vidyasetu-institute-of-technology', 'college_partner', 'Partner_Referral', 'ACTIVE', '2026-12-01'],
    ['M-1002', 'Vikram Nair', 'vikram@flowforge.io', 'FlowForge SaaS Pvt Ltd', 'flowforge.io', 'flowforge.io::flowforge-saas', 'saas', 'Workflow_Audit', 'ACTIVE', '2026-12-03'],
    ['M-1003', 'Rohan Kulkarni', 'rohan@skillbridge.co.in', 'SkillBridge Training Labs', 'skillbridge.co.in', 'skillbridge.co.in::skillbridge-training-labs', 'training_sponsor', 'Workshop_Sponsor', 'ACTIVE', '2026-12-05'],
    ['M-1004', 'Meera Iyer', 'meera@cloudkriya.in', 'CloudKriya Systems', 'cloudkriya.in', 'cloudkriya.in::cloudkriya-systems', 'msme', 'Workflow_Audit', 'ACTIVE', '2026-12-09'],
  ];

  // 20 synthetic/anonymized B2B sample rows covering every required edge case
  const rawSampleData = [
    ['SYN-01', '  priya   mehta  ', 'PRIYA.MEHTA@eduskillacademy.co.in ', '  eduskill academy pvt ltd ', 'https://www.eduskillacademy.co.in/workshops?ref=b2b', 'training_sponsor', '120', 'High', 'partner_form', 'Quarterly AI automation bootcamps and sponsor tracks', '2026-12-18'],
    ['SYN-02', 'dr. rajesh verma', 'r.verma@deccanpoly.ac.in', 'deccan polytechnic college', 'deccanpoly.ac.in', 'college_partner', '250', 'Medium', 'campus_referral', 'Campus internship & faculty workshop collaboration', '2026-12-18'],
    ['SYN-03', 'kavya s.', 'Kavya@MetricPulse.ai', 'MetricPulse ai', 'https://app.metricpulse.ai/pricing', 'saas', '45', 'High', 'web_audit_req', 'Automating CRM lead triage via Zapier, Sheets, and webhook API', '2026-12-18'],
    ['SYN-04', '  arjun patel', 'arjun@shreeexport.in', 'shree export house llp', 'www.shreeexport.in', 'msme', '65', 'Medium', 'event_list', 'Replacing manual spreadsheet dispatch logs with Apps Script', '2026-12-18'],
    ['SYN-05', 'sneha rao', 'sneha.rao@brightleap.edu.in', 'brightleap edtech', 'https://brightleap.edu.in', 'edtech', '85', 'High', 'partner_form', 'Co-hosted student cohort verification funnel integration', '2026-12-18'],
    ['SYN-06', 'sidharth jain', 'sidharth@opspilot.org.in', 'OpsPilot Labs', 'https://opspilot.org.in', 'corporate_training', '180', 'High', 'sponsor_inquiry', 'Sponsoring technical AI workflow lab for engineering teams', '2026-12-19'],
    ['SYN-07', 'neha kapoor', 'neha@brightflow.co.uk', 'brightflow digital agency', 'https://brightflow.co.uk', 'agency', '28', 'High', 'web_audit_req', 'Client onboarding automation with Make, n8n and API sync', '2026-12-19'],
    ['SYN-08', 'amit sharma', 'amit.sharma@gmail.com', 'kaveri robotics llp', 'https://kaverirobotics.in', 'startup', '18', 'Medium', 'inbound_form', 'Small team exploring automated QA reporting workflow', '2026-12-19'],
    ['SYN-09', 'farah khan', 'farah@openlearn.org', 'OpenLearn Developer Community', 'https://openlearn.org', 'community', '12', 'Medium', 'community_ref', 'Partner referral program for weekend AI automation clinics', '2026-12-19'],
    ['SYN-10', 'dev r.', 'dev@localprintshop.in', 'local print shop', 'localprintshop.in', 'other', '3', 'Low', 'inbound_form', 'General inquiry', '2026-12-19'],
    ['SYN-11', 'tanya bose', 'tanya@nimbleops.tech', 'nimbleops', 'https://nimbleops.tech', 'startup', '7', 'Low', 'inbound_form', 'Exploring lightweight documentation later', '2026-12-19'],
    // --- Deduplication, conflict & validation edge cases ---
    ['SYN-12', 'Ananya Deshmukh', '  ANANYA.DESHMUKH@vidyasetu.ac.in ', 'VidyaSetu Institute of Technology', 'https://vidyasetu.ac.in', 'college_partner', '300', 'High', 'campus_referral', 'Duplicate email vs Leads_Master (case/space variation)', '2026-12-19'],
    ['SYN-13', 'Suresh Menon', 'suresh.menon@flowforge.io', 'FlowForge SaaS Pvt Ltd', 'https://flowforge.io', 'saas', '60', 'High', 'web_audit_req', 'Second contact matching master company+domain key', '2026-12-19'],
    ['SYN-14', 'Meera Iyer', 'meera@cloudkriya.in', 'CloudKriya Ventures Renamed', 'https://cloudkriya.in', 'msme', '50', 'Medium', 'inbound_form', 'Conflict: same email as master, different company name', '2026-12-19'],
    ['SYN-15', 'Karan Gill', 'karan@skillbridge.co.in', 'SkillBridge Enterprise Division', 'https://skillbridge.co.in', 'training_sponsor', '90', 'High', 'sponsor_inquiry', 'Conflict: same root domain as master, different company name', '2026-12-19'],
    ['SYN-16', 'Priya M.', 'priya.mehta@eduskillacademy.co.in', 'EduSkill Academy Pvt Ltd', 'https://eduskillacademy.co.in', 'training_sponsor', '120', 'High', 'partner_form', 'In-batch duplicate of SYN-01', '2026-12-19'],
    ['SYN-17', 'ravi kumar', 'ravi.k99@yahoo.com', 'Freelance AI Consultant', '', 'other', '1', 'Medium', 'inbound_form', 'Free-mail with no corporate website provided', '2026-12-19'],
    ['SYN-18', 'pooja nair', 'pooja.nair@@broken-domain', 'Vertex Analytics', 'https://vertexanalytics.in', 'saas', '40', 'High', 'web_audit_req', 'Malformed email address edge case', '2026-12-19'],
    ['SYN-19', 'manish gupta', '', 'NovaStack Solutions', 'https://novastack.io', 'saas', '35', 'Medium', 'inbound_form', 'Missing email field edge case', '2026-12-19'],
    ['SYN-20', 'deepa reddy', 'deepa@reddyconsulting.in', '   ', 'https://reddyconsulting.in', 'agency', '15', 'Medium', 'inbound_form', 'Missing company name edge case', '2026-12-19'],
  ];

  // 5-row Outreach & Pitch Brief Template (research/copy templates only — no cold calling or commission targets)
  const outreachTemplateData = [
    ['TPL-01', 'Workflow_Audit', 'B2B SaaS (15-100 employees)', 'Eliminate manual spreadsheet-to-CRM copy/paste bottlenecks with auditable Apps Script + webhook pipelines.', '1-page Workflow Bottleneck Audit + Sample Sheet Architecture', 'Template copy only; opt-in research brief; no cold-calling.'],
    ['TPL-02', 'Workflow_Audit', 'MSME / Export Operations', 'Replace error-prone dispatch and vendor trackers with idempotent, quota-safe Google Sheets automation.', 'Readiness Checklist + Error/Retry Handling Blueprint', 'Template copy only; uses synthetic demo data.'],
    ['TPL-03', 'Workshop_Sponsor', 'Corporate Training / Bootcamps', 'Co-deliver hands-on AI workflow engineering labs featuring real resilience patterns (LockService, backoff, logging).', '2-Hour Lab Curriculum Outline + Sponsor Branding Spec', 'Educational sponsorship brief only; zero commission targets.'],
    ['TPL-04', 'Partner_Referral', 'Colleges & EdTech Cohorts', 'Give engineering cohorts reproducible virtual internship projects with decoupled, PII-free certificate verification.', 'Partner Integration Guide + Verification Boundary Schema', 'Zero PII shared across verification boundaries.'],
    ['TPL-05', 'Partner_Referral', 'Developer Communities / NGOs', 'Host open-source automation clinics where participants fork a clean, test-covered workflow.gs starter repository.', 'Workshop Repo Starter Kit + README Facilitation Notes', 'Community educational collaboration; zero fee requirement.'],
  ];

  resetAndPopulateSheet_(ss, APP_CONFIG.SHEETS.LEADS_MASTER, APP_CONFIG.HEADERS.LEADS_MASTER, masterData);
  resetAndPopulateSheet_(ss, APP_CONFIG.SHEETS.RAW_SAMPLE, APP_CONFIG.HEADERS.RAW_SAMPLE, rawSampleData);
  resetAndPopulateSheet_(ss, APP_CONFIG.SHEETS.OUTREACH_TEMPLATE, APP_CONFIG.HEADERS.OUTREACH_TEMPLATE, outreachTemplateData);

  ensureSheetWithHeaders_(ss, APP_CONFIG.SHEETS.CLEAN_LEADS, APP_CONFIG.HEADERS.CLEAN_LEADS);
  ensureSheetWithHeaders_(ss, APP_CONFIG.SHEETS.REVIEW_NEEDED, APP_CONFIG.HEADERS.REVIEW_NEEDED);
  ensureSheetWithHeaders_(ss, APP_CONFIG.SHEETS.FUNNEL_PREVIEW, APP_CONFIG.HEADERS.FUNNEL_PREVIEW);
  ensureSheetWithHeaders_(ss, APP_CONFIG.SHEETS.RUN_LOGS, APP_CONFIG.HEADERS.RUN_LOGS);

  Logger.log('Test workbook initialized with 20 synthetic raw rows, 4 master rows, and 5 pitch brief templates.');
  return {
    rawSampleRows: rawSampleData.length,
    masterRows: masterData.length,
    pitchTemplateRows: outreachTemplateData.length,
  };
}

/* ==========================================================================
 * 10. SHEET & UTILITY HELPERS
 * ========================================================================== */

function getTargetSpreadsheet_() {
  const active = SpreadsheetApp.getActiveSpreadsheet();
  if (active) {
    return active;
  }
  const sheetId = PropertiesService.getScriptProperties().getProperty(APP_CONFIG.PROP_KEYS.SPREADSHEET_ID);
  if (!sheetId) {
    throw new Error(
      'No bound spreadsheet found and Script Property "' + APP_CONFIG.PROP_KEYS.SPREADSHEET_ID + '" is not set.'
    );
  }
  return SpreadsheetApp.openById(sheetId);
}

function requireSheet_(ss, sheetName) {
  const sheet = ss.getSheetByName(sheetName);
  if (!sheet) {
    throw new Error('Required sheet "' + sheetName + '" not found. Run setupTestWorkbook() first.');
  }
  return sheet;
}

function ensureSheetWithHeaders_(ss, sheetName, headers) {
  let sheet = ss.getSheetByName(sheetName);
  if (!sheet) {
    sheet = ss.insertSheet(sheetName);
  }
  if (sheet.getLastRow() === 0) {
    sheet.getRange(1, 1, 1, headers.length).setValues([headers]);
    sheet.setFrozenRows(1);
    styleHeaderRow_(sheet, headers.length);
  }
  return sheet;
}

function resetAndPopulateSheet_(ss, sheetName, headers, rows) {
  const sheet = ensureSheetWithHeaders_(ss, sheetName, headers);
  sheet.clearContents();
  sheet.getRange(1, 1, 1, headers.length).setValues([headers]);
  if (rows && rows.length > 0) {
    sheet.getRange(2, 1, rows.length, headers.length).setValues(rows);
  }
  sheet.setFrozenRows(1);
  styleHeaderRow_(sheet, headers.length);
  return sheet;
}

function writeRowsToSheet_(sheet, headers, rows, overwrite) {
  if (overwrite) {
    sheet.clearContents();
    sheet.getRange(1, 1, 1, headers.length).setValues([headers]);
    if (rows.length > 0) {
      sheet.getRange(2, 1, rows.length, headers.length).setValues(rows);
    }
    sheet.setFrozenRows(1);
    styleHeaderRow_(sheet, headers.length);
    return;
  }
  if (rows.length === 0) {
    return;
  }
  const startRow = Math.max(2, sheet.getLastRow() + 1);
  sheet.getRange(startRow, 1, rows.length, headers.length).setValues(rows);
}

function styleHeaderRow_(sheet, columnCount) {
  try {
    const headerRange = sheet.getRange(1, 1, 1, columnCount);
    headerRange.setFontWeight('bold');
    headerRange.setBackground('#1F3A5F');
    headerRange.setFontColor('#FFFFFF');
  } catch (err) {
    // Styling failures should never break data pipelines.
  }
}

function readSheetAsObjects_(sheet, fallbackHeaders) {
  const lastRow = sheet.getLastRow();
  const lastCol = sheet.getLastColumn();
  if (lastRow < 2 || lastCol < 1) {
    return [];
  }
  const values = sheet.getRange(1, 1, lastRow, lastCol).getValues();
  const headers = values[0].map(function (h, idx) {
    const cleaned = normalizeWhitespace(h).toLowerCase();
    return cleaned || (fallbackHeaders && fallbackHeaders[idx]) || ('col_' + idx);
  });

  const rows = [];
  for (let r = 1; r < values.length; r++) {
    const rowArr = values[r];
    const hasAnyValue = rowArr.some(function (cell) {
      return cell !== '' && cell !== null && cell !== undefined;
    });
    if (!hasAnyValue) continue;

    const obj = {};
    for (let c = 0; c < headers.length; c++) {
      obj[headers[c]] = rowArr[c];
    }
    rows.push(obj);
  }
  return rows;
}

function safeAppendRunLog_(ss, stats) {
  try {
    const logSheet = ensureSheetWithHeaders_(ss, APP_CONFIG.SHEETS.RUN_LOGS, APP_CONFIG.HEADERS.RUN_LOGS);
    const row = APP_CONFIG.HEADERS.RUN_LOGS.map(function (col) {
      return stats[col] !== undefined ? stats[col] : '';
    });
    logSheet.appendRow(row);
  } catch (err) {
    Logger.log('Failed writing Run_Logs entry: ' + err.message);
  }
}

function getOrWarnFunnelSalt_() {
  const configured = PropertiesService.getScriptProperties().getProperty(APP_CONFIG.PROP_KEYS.FUNNEL_HASH_SALT);
  if (configured && configured.length >= 16) {
    return configured;
  }
  // Safe deterministic placeholder ONLY for synthetic dry-run tests; configure real salt in Script Properties.
  return '3svk-synthetic-dryrun-salt-do-not-use-in-prod';
}

function sha256Hex_(text) {
  const digest = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, String(text), Utilities.Charset.UTF_8);
  return digest
    .map(function (byteVal) {
      const normalized = byteVal < 0 ? byteVal + 256 : byteVal;
      const hex = normalized.toString(16);
      return hex.length === 1 ? '0' + hex : hex;
    })
    .join('');
}

function getTodayDateKey_() {
  return Utilities.formatDate(new Date(), APP_CONFIG.TIMEZONE, 'yyyy-MM-dd');
}

function formatTimestamp_(dateObj) {
  return Utilities.formatDate(dateObj, APP_CONFIG.TIMEZONE, "yyyy-MM-dd'T'HH:mm:ssXXX");
}

function generateRunId_(dateObj) {
  const stamp = Utilities.formatDate(dateObj, APP_CONFIG.TIMEZONE, 'yyyyMMdd-HHmmss');
  const suffix = Math.floor(1000 + Math.random() * 9000);
  return 'RUN-' + stamp + '-' + suffix;
}

function parsePositiveInt_(raw, fallback) {
  const parsed = parseInt(String(raw), 10);
  if (isNaN(parsed) || parsed < 0) {
    return fallback;
  }
  return parsed;
}
