/**
 * 3SVK Ecosystem Platform - Week 2 (Task ID: TSK-FACFFF7F)
 * File: outreach_workflow_engine.gs
 * Title: Automated Outreach Dispatch, Webhook Ingestion & SLA Escalation Engine
 * Runtime: Google Apps Script (V8). Pure ASCII. Zero hardcoded secrets.
 *
 * Connects to Week 1 tabs (Clean_Leads, Outreach_Pitch_Template, Run_Logs) and
 * adds idempotent state tracking, safe DRY_RUN template rendering, doPost(e)
 * webhook ingestion with replay/token validation, and 48h SLA digest escalation.
 *
 * Compliance: DRY_RUN defaults to true. Uses only synthetic/anonymized records.
 * Never sends unsolicited live emails during testing.
 */

const W2_CONFIG = Object.freeze({
  VERSION: '2.0.0',
  TASK_ID: 'TSK-FACFFF7F',
  CAMPAIGN_KEY: 'week2-initial-v1',
  TIMEZONE: 'Asia/Kolkata',

  SHEETS: Object.freeze({
    CLEAN_LEADS: 'Clean_Leads',
    OUTREACH_TEMPLATE: 'Outreach_Pitch_Template',
    OUTREACH_QUEUE: 'Outreach_Queue',
    WEBHOOK_EVENTS: 'Webhook_Events',
    ESCALATIONS: 'Escalations',
    RUN_LOGS: 'Run_Logs',
  }),

  PROP_KEYS: Object.freeze({
    SPREADSHEET_ID: 'SPREADSHEET_ID',
    DRY_RUN: 'DRY_RUN',
    MIN_FIT_SCORE: 'MIN_FIT_SCORE',
    SLA_HOURS: 'SLA_HOURS',
    WEBHOOK_SHARED_TOKEN: 'WEBHOOK_SHARED_TOKEN',
    ESCALATION_ALERT_EMAIL: 'ESCALATION_ALERT_EMAIL',
    MAIL_QUOTA_RESERVE: 'MAIL_QUOTA_RESERVE',
    MAX_SEND_RETRIES: 'MAX_SEND_RETRIES',
    MAX_DAILY_RUNS: 'MAX_DAILY_W2_RUNS',
  }),

  DEFAULTS: Object.freeze({
    MIN_FIT_SCORE: 70,
    SLA_HOURS: 48,
    MAIL_QUOTA_RESERVE: 10,
    LOCK_TIMEOUT_MS: 15000,
    MAX_RETRIES: 3,
    BASE_BACKOFF_MS: 500,
    MAX_BACKOFF_MS: 6000,
    MAX_DAILY_RUNS: 48,
  }),

  STATES: Object.freeze({
    NEW: 'NEW',
    QUEUED: 'QUEUED',
    DISPATCHED: 'DISPATCHED',
    FAILED_RETRYABLE: 'FAILED_RETRYABLE',
    REPLIED: 'REPLIED',
    MEETING_BOOKED: 'MEETING_BOOKED',
    BOUNCED: 'BOUNCED',
    ESCALATED: 'ESCALATED',
    CLOSED: 'CLOSED',
  }),

  ALLOWED_TRANSITIONS: Object.freeze({
    NEW: ['QUEUED'],
    QUEUED: ['DISPATCHED', 'FAILED_RETRYABLE', 'BOUNCED'],
    FAILED_RETRYABLE: ['QUEUED', 'DISPATCHED', 'CLOSED'],
    DISPATCHED: ['REPLIED', 'MEETING_BOOKED', 'BOUNCED', 'ESCALATED'],
    ESCALATED: ['REPLIED', 'MEETING_BOOKED', 'BOUNCED', 'CLOSED'],
    REPLIED: [],
    MEETING_BOOKED: [],
    BOUNCED: [],
    CLOSED: [],
  }),

  EVENT_TO_STATE: Object.freeze({
    partner_reply: 'REPLIED',
    meeting_booked: 'MEETING_BOOKED',
    bounce: 'BOUNCED',
    unsubscribe: 'CLOSED',
  }),

  ACTIVE_TIERS: Object.freeze(['Workflow_Audit', 'Workshop_Sponsor', 'Partner_Referral']),

  REDACTED_KEYS: Object.freeze([
    'webhook_token', 'token', 'secret', 'authorization', 'api_key',
    'email', 'normalized_email', 'recipient_email', 'phone', 'mobile',
  ]),

  // Columns appended safely to Week 1 Clean_Leads without modifying existing data
  CLEAN_LEADS_W2_COLS: Object.freeze([
    'outreach_status', 'idempotency_key', 'outreach_template_id', 'queued_at',
    'dispatched_at', 'last_event_at', 'sla_escalated_at', 'attempt_count',
    'webhook_event_count', 'last_error',
  ]),

  HEADERS: Object.freeze({
    CLEAN_LEADS_BASE: [
      'run_id', 'source_lead_id', 'contact_name', 'normalized_email', 'company_name',
      'root_domain', 'company_domain_key', 'org_type', 'team_size_num', 'email_is_freemail',
      'fit_score', 'tier', 'score_breakdown_json', 'enrichment_status', 'warnings',
      'partner_ref_token', 'funnel_event_id', 'processed_at',
    ],
    OUTREACH_TEMPLATE: [
      'template_id', 'target_tier', 'org_segment', 'value_proposition_angle',
      'suggested_deliverable_offer', 'compliance_note',
    ],
    OUTREACH_QUEUE: [
      'idempotency_key', 'run_id', 'source_lead_id', 'partner_ref_token', 'company_name',
      'tier', 'template_id', 'recipient_email', 'subject', 'body_preview', 'send_mode',
      'status', 'attempt_count', 'created_at', 'dispatched_at', 'last_error',
    ],
    WEBHOOK_EVENTS: [
      'event_id', 'received_at', 'event_type', 'source_lead_id', 'partner_ref_token',
      'previous_status', 'new_status', 'processing_result', 'payload_summary_json',
    ],
    ESCALATIONS: [
      'escalation_id', 'digest_batch_id', 'source_lead_id', 'partner_ref_token',
      'company_name', 'tier', 'dispatched_at', 'hours_elapsed', 'sla_threshold_hours',
      'alert_mode', 'alert_status', 'escalated_at',
    ],
    RUN_LOGS: [
      'run_id', 'timestamp', 'stage', 'mode', 'dry_run', 'rows_scanned', 'eligible_count',
      'queued_count', 'dispatched_count', 'skipped_duplicate', 'skipped_status',
      'webhook_processed', 'escalations_count', 'mail_quota_remaining', 'errors_count',
      'retries_attempted', 'duration_ms', 'status', 'notes',
    ],
  }),
});

// --- Menu & Public Entry Points ---
function onOpen() {
  try {
    SpreadsheetApp.getUi().createMenu('3SVK Week 2 Engine')
      .addItem('1. Run Week 2 Pipeline (DRY_RUN Safe)', 'runWeek2Pipeline')
      .addItem('2. Check 48h SLA Breaches', 'checkSlaBreaches')
      .addSeparator()
      .addItem('Install Time-Driven Triggers', 'installWeek2Triggers')
      .addItem('Log Script Properties Template', 'logWeek2PropertiesTemplate')
      .addToUi();
  } catch (err) {
    Logger.log('onOpen skipped (no UI context): ' + err.message);
  }
}

/**
 * Primary reviewer runner: bootstraps synthetic Week 1 tabs if missing,
 * migrates Clean_Leads status columns safely, queues & dispatches eligible
 * leads (fit_score >= 70) idempotently using DRY_RUN safety from PropertiesService.
 */
function runWeek2Pipeline() {
  return runOutreachEngine_({
    mode: 'WEEK2_SAMPLE_RUNNER',
    seedWeek1IfMissing: true,
    respectDryRunProp: true,
  });
}

/** Trigger entry point for scheduled production outreach runs. */
function runProductionOutreach() {
  return runOutreachEngine_({
    mode: 'SCHEDULED_OUTREACH',
    seedWeek1IfMissing: false,
    respectDryRunProp: true,
  });
}

/** Logs required Script Property names (never real secrets). */
function logWeek2PropertiesTemplate() {
  const tpl = {
    SPREADSHEET_ID: '<optional_for_standalone_script>',
    DRY_RUN: 'true',
    MIN_FIT_SCORE: String(W2_CONFIG.DEFAULTS.MIN_FIT_SCORE),
    SLA_HOURS: String(W2_CONFIG.DEFAULTS.SLA_HOURS),
    WEBHOOK_SHARED_TOKEN: '<random_32_char_secret_for_doPost>',
    ESCALATION_ALERT_EMAIL: 'ops-alerts@example.invalid',
    MAIL_QUOTA_RESERVE: String(W2_CONFIG.DEFAULTS.MAIL_QUOTA_RESERVE),
    MAX_SEND_RETRIES: String(W2_CONFIG.DEFAULTS.MAX_RETRIES),
    MAX_DAILY_W2_RUNS: String(W2_CONFIG.DEFAULTS.MAX_DAILY_RUNS),
  };
  Logger.log(JSON.stringify(tpl, null, 2));
  return tpl;
}

/** Idempotent trigger installer: removes duplicates before registering triggers. */
function installWeek2Triggers() {
  const targets = { runProductionOutreach: 6, checkSlaBreaches: 1 };
  const existing = ScriptApp.getProjectTriggers();
  for (let i = 0; i < existing.length; i++) {
    const fn = existing[i].getHandlerFunction();
    if (Object.prototype.hasOwnProperty.call(targets, fn)) {
      ScriptApp.deleteTrigger(existing[i]);
    }
  }
  ScriptApp.newTrigger('runProductionOutreach').timeBased().everyHours(6).create();
  ScriptApp.newTrigger('checkSlaBreaches').timeBased().everyHours(1).create();
  return { installed: Object.keys(targets) };
}

// --- 1. Idempotent Outreach State Machine & Dispatcher ---
function runOutreachEngine_(opts) {
  const C = W2_CONFIG, startedAt = new Date(), runId = makeId_('W2RUN', startedAt);
  const dryRun = isDryRunEnabled_();
  const stats = emptyRunStats_(runId, startedAt, 'OUTREACH_DISPATCH', opts.mode, dryRun);
  let lock = null, ss = null;

  try {
    ss = getSpreadsheet_();
    lock = LockService.getScriptLock();
    if (!lock.tryLock(C.DEFAULTS.LOCK_TIMEOUT_MS)) {
      stats.status = 'LOCK_BUSY';
      stats.errors_count = 1;
      stats.notes = 'ScriptLock busy; skipped overlapping run.';
      appendRunLog_(ss, stats);
      return stats;
    }

    const quotaGate = checkAndIncrementDailyRuns_();
    if (!quotaGate.allowed) {
      stats.status = 'QUOTA_EXCEEDED';
      stats.notes = 'Daily run cap reached (' + quotaGate.used + '/' + quotaGate.limit + ').';
      appendRunLog_(ss, stats);
      return stats;
    }

    if (opts.seedWeek1IfMissing) seedFallbackWeek1DataIfMissing_(ss);

    const cleanSh = requireSheet_(ss, C.SHEETS.CLEAN_LEADS);
    const tplSh = ensureSheet_(ss, C.SHEETS.OUTREACH_TEMPLATE, C.HEADERS.OUTREACH_TEMPLATE);
    const queueSh = ensureSheet_(ss, C.SHEETS.OUTREACH_QUEUE, C.HEADERS.OUTREACH_QUEUE);
    ensureSheet_(ss, C.SHEETS.WEBHOOK_EVENTS, C.HEADERS.WEBHOOK_EVENTS);
    ensureSheet_(ss, C.SHEETS.ESCALATIONS, C.HEADERS.ESCALATIONS);
    ensureSheet_(ss, C.SHEETS.RUN_LOGS, C.HEADERS.RUN_LOGS);

    // Non-destructively extend Week 1 Clean_Leads with Week 2 status columns.
    const cleanHeaders = ensureColumns_(cleanSh, C.CLEAN_LEADS_W2_COLS);
    const cleanRows = readObjectsWithMeta_(cleanSh, cleanHeaders);
    const templatesByTier = loadTemplatesByTier_(readObjectsWithMeta_(tplSh, C.HEADERS.OUTREACH_TEMPLATE));
    const existingQueueKeys = buildQueueKeySet_(readObjectsWithMeta_(queueSh, C.HEADERS.OUTREACH_QUEUE));

    const props = PropertiesService.getScriptProperties();
    const minScore = parseNonNegInt_(props.getProperty(C.PROP_KEYS.MIN_FIT_SCORE), C.DEFAULTS.MIN_FIT_SCORE);
    const reserve = parseNonNegInt_(props.getProperty(C.PROP_KEYS.MAIL_QUOTA_RESERVE), C.DEFAULTS.MAIL_QUOTA_RESERVE);
    const maxRetries = parseNonNegInt_(props.getProperty(C.PROP_KEYS.MAX_SEND_RETRIES), C.DEFAULTS.MAX_RETRIES);
    let remainingQuota = safeGetMailQuota_();
    stats.mail_quota_remaining = remainingQuota;

    const newQueueRows = [];
    const updatedCleanGrid = [];
    let dirtyClean = false;

    for (let i = 0; i < cleanRows.length; i++) {
      const rec = cleanRows[i].data;
      stats.rows_scanned += 1;

      const score = parseFloat(rec.fit_score) || 0;
      const tier = normStr_(rec.tier);
      const email = normStr_(rec.normalized_email).toLowerCase();
      const leadId = normStr_(rec.source_lead_id);
      const currentStatus = normStr_(rec.outreach_status).toUpperCase() || C.STATES.NEW;

      const eligible = score >= minScore && C.ACTIVE_TIERS.indexOf(tier) !== -1 && isValidEmail_(email);
      if (!eligible) {
        stats.skipped_status += 1;
        updatedCleanGrid.push(objectToRow_(rec, cleanHeaders));
        continue;
      }
      stats.eligible_count += 1;

      const idemKey = normStr_(rec.idempotency_key) || buildIdempotencyKey_(leadId, email, tier);
      // Idempotency guard: never re-queue terminal, dispatched, escalated, or already-queued keys.
      if (currentStatus !== C.STATES.NEW && currentStatus !== C.STATES.FAILED_RETRYABLE) {
        stats.skipped_duplicate += 1;
        updatedCleanGrid.push(objectToRow_(rec, cleanHeaders));
        continue;
      }
      if (existingQueueKeys.has(idemKey)) {
        stats.skipped_duplicate += 1;
        updatedCleanGrid.push(objectToRow_(rec, cleanHeaders));
        continue;
      }

      // Transition 1: NEW/FAILED_RETRYABLE -> QUEUED
      assertValidTransition_(currentStatus, C.STATES.QUEUED);
      const nowIso = formatTs_(new Date());
      const tpl = templatesByTier[tier] || getDefaultTemplate_(tier);
      const rendered = renderOutreachMessage_(rec, tpl, tier);

      rec.outreach_status = C.STATES.QUEUED;
      rec.idempotency_key = idemKey;
      rec.outreach_template_id = tpl.template_id;
      rec.queued_at = rec.queued_at || nowIso;
      rec.attempt_count = parseNonNegInt_(rec.attempt_count, 0) + 1;
      rec.last_error = '';
      dirtyClean = true;
      stats.queued_count += 1;

      let sendMode = 'DRY_RUN_LOGGED';
      let queueStatus = C.STATES.DISPATCHED;
      let dispatchedAt = nowIso;
      let lastError = '';

      if (dryRun) {
        // Safe testing mode: log message without sending live email.
        assertValidTransition_(C.STATES.QUEUED, C.STATES.DISPATCHED);
        rec.outreach_status = C.STATES.DISPATCHED;
        rec.dispatched_at = nowIso;
        stats.dispatched_count += 1;
      } else {
        // Live mode: enforce MailApp quota reserve before every send.
        remainingQuota = safeGetMailQuota_();
        stats.mail_quota_remaining = remainingQuota;
        if (remainingQuota <= reserve) {
          sendMode = 'SKIPPED_QUOTA';
          queueStatus = C.STATES.FAILED_RETRYABLE;
          dispatchedAt = '';
          lastError = 'MAIL_QUOTA_RESERVE_REACHED:' + remainingQuota;
          assertValidTransition_(C.STATES.QUEUED, C.STATES.FAILED_RETRYABLE);
          rec.outreach_status = C.STATES.FAILED_RETRYABLE;
          rec.last_error = lastError;
          stats.errors_count += 1;
        } else {
          const sendRes = sendEmailWithBackoff_(email, rendered.subject, rendered.body, maxRetries);
          stats.retries_attempted += sendRes.retries;
          remainingQuota = safeGetMailQuota_();
          stats.mail_quota_remaining = remainingQuota;
          if (sendRes.ok) {
            sendMode = 'LIVE_SENT';
            assertValidTransition_(C.STATES.QUEUED, C.STATES.DISPATCHED);
            rec.outreach_status = C.STATES.DISPATCHED;
            rec.dispatched_at = nowIso;
            stats.dispatched_count += 1;
          } else {
            sendMode = 'SEND_FAILED';
            queueStatus = C.STATES.FAILED_RETRYABLE;
            dispatchedAt = '';
            lastError = sendRes.error;
            assertValidTransition_(C.STATES.QUEUED, C.STATES.FAILED_RETRYABLE);
            rec.outreach_status = C.STATES.FAILED_RETRYABLE;
            rec.last_error = lastError;
            stats.errors_count += 1;
          }
        }
      }

      existingQueueKeys.add(idemKey);
      newQueueRows.push([
        idemKey, runId, leadId, normStr_(rec.partner_ref_token), normStr_(rec.company_name),
        tier, tpl.template_id, email, rendered.subject, rendered.body, sendMode,
        queueStatus, rec.attempt_count, rec.queued_at, dispatchedAt, lastError,
      ]);
      updatedCleanGrid.push(objectToRow_(rec, cleanHeaders));
    }

    if (dirtyClean && updatedCleanGrid.length > 0) {
      cleanSh.getRange(2, 1, updatedCleanGrid.length, cleanHeaders.length).setValues(updatedCleanGrid);
    }
    if (newQueueRows.length > 0) {
      queueSh.getRange(Math.max(2, queueSh.getLastRow() + 1), 1, newQueueRows.length, C.HEADERS.OUTREACH_QUEUE.length).setValues(newQueueRows);
    }

    stats.status = stats.errors_count > 0 ? 'PARTIAL_SUCCESS' : 'SUCCESS';
    stats.notes = 'eligible=' + stats.eligible_count + ' | queued=' + stats.queued_count +
      ' | dispatched=' + stats.dispatched_count + ' | dup_skipped=' + stats.skipped_duplicate +
      ' | below_threshold=' + stats.skipped_status + ' | dry_run=' + dryRun;
  } catch (err) {
    stats.status = 'FAILED';
    stats.errors_count += 1;
    stats.notes = 'Unhandled error: ' + (err && err.message ? err.message : String(err));
    Logger.log(err && err.stack ? err.stack : stats.notes);
  } finally {
    stats.duration_ms = Math.max(0, new Date().getTime() - startedAt.getTime());
    if (ss) appendRunLog_(ss, stats);
    if (lock && lock.hasLock()) lock.releaseLock();
  }

  Logger.log(JSON.stringify(stats, null, 2));
  return stats;
}

// --- 2. Template Rendering ---
function loadTemplatesByTier_(rows) {
  const map = {};
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i].data;
    const tier = normStr_(r.target_tier);
    if (tier && !map[tier]) map[tier] = {
      template_id: normStr_(r.template_id) || ('TPL-' + tier),
      target_tier: tier,
      org_segment: normStr_(r.org_segment) || tier,
      value_proposition_angle: normStr_(r.value_proposition_angle),
      suggested_deliverable_offer: normStr_(r.suggested_deliverable_offer),
      compliance_note: normStr_(r.compliance_note),
    };
  }
  return map;
}

function getDefaultTemplate_(tier) {
  const defaults = {
    Workflow_Audit: {
      template_id: 'TPL-FALLBACK-AUDIT', target_tier: 'Workflow_Audit',
      org_segment: 'B2B SaaS / MSME Operations',
      value_proposition_angle: 'Eliminate manual spreadsheet handoffs with idempotent, quota-safe Apps Script automation.',
      suggested_deliverable_offer: '1-page Workflow Audit + Sample Sheet Architecture',
      compliance_note: 'Template copy only; opt-in brief.',
    },
    Workshop_Sponsor: {
      template_id: 'TPL-FALLBACK-SPONSOR', target_tier: 'Workshop_Sponsor',
      org_segment: 'Training & Workshop Sponsors',
      value_proposition_angle: 'Co-deliver hands-on AI workflow engineering labs covering LockService, retries, and quota guards.',
      suggested_deliverable_offer: '2-Hour Lab Curriculum Outline + Sponsor Brief',
      compliance_note: 'Educational sponsorship brief only.',
    },
    Partner_Referral: {
      template_id: 'TPL-FALLBACK-PARTNER', target_tier: 'Partner_Referral',
      org_segment: 'Colleges, EdTech & Communities',
      value_proposition_angle: 'Provide student cohorts reproducible automation projects with decoupled PII-free verification.',
      suggested_deliverable_offer: 'Partner Integration Guide + Schema Spec',
      compliance_note: 'Zero PII shared across verification boundaries.',
    },
  };
  return defaults[tier] || defaults.Workflow_Audit;
}

function renderOutreachMessage_(lead, tpl, tier) {
  const contact = normStr_(lead.contact_name) || 'Team';
  const company = normStr_(lead.company_name) || 'your organization';
  const domain = normStr_(lead.root_domain) || 'your domain';
  const score = normStr_(lead.fit_score) || '0';
  const subjectByTier = {
    Workflow_Audit: '[3SVK Research Brief] Workflow automation blueprint for ' + company,
    Workshop_Sponsor: '[3SVK Lab Collab] Technical AI workflow workshop brief for ' + company,
    Partner_Referral: '[3SVK Partner Note] Verification-ready cohort workflow for ' + company,
  };
  const body = [
    'Hi ' + contact + ',',
    '',
    'We prepared a concise ' + tier.replace(/_/g, ' ') + ' brief tailored for ' + company + ' (' + domain + ').',
    '',
    'Focus Angle: ' + tpl.value_proposition_angle,
    'Suggested Resource: ' + tpl.suggested_deliverable_offer,
    'Internal Fit Band Ref: ' + score + '/100 | Ref Token: ' + (normStr_(lead.partner_ref_token) || 'N/A'),
    '',
    'Note: ' + (tpl.compliance_note || 'Synthetic dry-run preview only.'),
    '3SVK Ecosystem Automation Team',
  ].join('\n');
  return { subject: subjectByTier[tier] || subjectByTier.Workflow_Audit, body: body };
}

// --- 3. Webhook Ingestion Endpoint (doGet / doPost) ---
function doGet() {
  return jsonResponse_({
    ok: true,
    http_status: 200,
    service: '3svk-outreach-webhook-engine',
    version: W2_CONFIG.VERSION,
    task_id: W2_CONFIG.TASK_ID,
    dry_run: isDryRunEnabled_(),
    timestamp: formatTs_(new Date()),
  });
}

/**
 * Accepts JSON status callbacks (partner_reply, meeting_booked, bounce, unsubscribe).
 * Note: Apps Script Web Apps do not expose custom HTTP headers in e, so shared
 * webhook token is read from payload.webhook_token OR query param ?token=...
 * and compared in constant time against PropertiesService.WEBHOOK_SHARED_TOKEN.
 */
function doPost(e) {
  const C = W2_CONFIG, startedAt = new Date(), runId = makeId_('WHK', startedAt);
  const stats = emptyRunStats_(runId, startedAt, 'WEBHOOK_INGEST', 'HTTP_POST', isDryRunEnabled_());
  let lock = null, ss = null;

  try {
    const expectedToken = PropertiesService.getScriptProperties().getProperty(C.PROP_KEYS.WEBHOOK_SHARED_TOKEN);
    if (!expectedToken || expectedToken.length < 8) {
      stats.status = 'MISCONFIGURED'; stats.errors_count = 1;
      stats.notes = 'WEBHOOK_SHARED_TOKEN missing or too short in Script Properties.';
      return jsonResponse_({ ok: false, http_status: 500, error_code: 'WEBHOOK_TOKEN_NOT_CONFIGURED' });
    }

    if (!e || !e.postData || !e.postData.contents) {
      stats.status = 'BAD_REQUEST'; stats.errors_count = 1;
      return jsonResponse_({ ok: false, http_status: 400, error_code: 'EMPTY_BODY' });
    }

    let payload;
    try {
      payload = JSON.parse(e.postData.contents);
    } catch (parseErr) {
      stats.status = 'BAD_REQUEST'; stats.errors_count = 1;
      return jsonResponse_({ ok: false, http_status: 400, error_code: 'INVALID_JSON' });
    }

    const providedToken = normStr_(payload.webhook_token || (e.parameter && e.parameter.token));
    if (!constantTimeEquals_(providedToken, expectedToken)) {
      stats.status = 'UNAUTHORIZED'; stats.errors_count = 1;
      stats.notes = 'Rejected webhook with invalid or missing token.';
      return jsonResponse_({ ok: false, http_status: 401, error_code: 'INVALID_WEBHOOK_TOKEN' });
    }

    const eventId = normStr_(payload.event_id);
    const eventType = normStr_(payload.event_type).toLowerCase();
    const leadId = normStr_(payload.source_lead_id);
    const partnerTok = normStr_(payload.partner_ref_token);
    if (!eventId || !eventType || (!leadId && !partnerTok)) {
      stats.status = 'BAD_REQUEST'; stats.errors_count = 1;
      return jsonResponse_({ ok: false, http_status: 400, error_code: 'MISSING_REQUIRED_FIELDS', required: ['event_id', 'event_type', 'source_lead_id|partner_ref_token'] });
    }

    const targetState = C.EVENT_TO_STATE[eventType];
    if (!targetState) {
      stats.status = 'BAD_REQUEST'; stats.errors_count = 1;
      return jsonResponse_({ ok: false, http_status: 400, error_code: 'UNSUPPORTED_EVENT_TYPE', allowed: Object.keys(C.EVENT_TO_STATE) });
    }

    ss = getSpreadsheet_();
    lock = LockService.getScriptLock();
    if (!lock.tryLock(C.DEFAULTS.LOCK_TIMEOUT_MS)) {
      stats.status = 'LOCK_BUSY'; stats.errors_count = 1;
      return jsonResponse_({ ok: false, http_status: 503, error_code: 'LOCK_BUSY' });
    }

    const cleanSh = requireSheet_(ss, C.SHEETS.CLEAN_LEADS);
    const whSh = ensureSheet_(ss, C.SHEETS.WEBHOOK_EVENTS, C.HEADERS.WEBHOOK_EVENTS);
    ensureSheet_(ss, C.SHEETS.RUN_LOGS, C.HEADERS.RUN_LOGS);
    const cleanHeaders = ensureColumns_(cleanSh, C.CLEAN_LEADS_W2_COLS);

    // Replay / duplicate event_id protection
    const seenEvents = readObjectsWithMeta_(whSh, C.HEADERS.WEBHOOK_EVENTS);
    for (let i = 0; i < seenEvents.length; i++) {
      if (normStr_(seenEvents[i].data.event_id) === eventId) {
        stats.status = 'SUCCESS'; stats.skipped_duplicate = 1;
        stats.notes = 'Duplicate event_id ignored: ' + eventId;
        return jsonResponse_({ ok: true, http_status: 200, processing_result: 'DUPLICATE_IGNORED', event_id: eventId });
      }
    }

    const safeSummary = JSON.stringify(redactPayload_(payload));
    const nowIso = formatTs_(new Date());
    const cleanRows = readObjectsWithMeta_(cleanSh, cleanHeaders);
    let matchIdx = -1;
    for (let i = 0; i < cleanRows.length; i++) {
      const r = cleanRows[i].data;
      if ((leadId && normStr_(r.source_lead_id) === leadId) || (partnerTok && normStr_(r.partner_ref_token) === partnerTok)) {
        matchIdx = i;
        break;
      }
    }

    if (matchIdx === -1) {
      whSh.appendRow([eventId, nowIso, eventType, leadId, partnerTok, '', '', 'LEAD_NOT_FOUND', safeSummary]);
      stats.status = 'NOT_FOUND'; stats.errors_count = 1;
      stats.notes = 'No matching lead for webhook event ' + eventId;
      return jsonResponse_({ ok: false, http_status: 404, error_code: 'LEAD_NOT_FOUND', event_id: eventId });
    }

    const rec = cleanRows[matchIdx].data;
    const prevStatus = normStr_(rec.outreach_status).toUpperCase() || C.STATES.NEW;
    const allowed = C.ALLOWED_TRANSITIONS[prevStatus] || [];
    if (allowed.indexOf(targetState) === -1) {
      whSh.appendRow([eventId, nowIso, eventType, normStr_(rec.source_lead_id), normStr_(rec.partner_ref_token), prevStatus, prevStatus, 'INVALID_TRANSITION_IGNORED', safeSummary]);
      stats.status = 'SUCCESS'; stats.skipped_status = 1;
      stats.notes = 'Ignored transition ' + prevStatus + ' -> ' + targetState;
      return jsonResponse_({ ok: true, http_status: 200, processing_result: 'INVALID_TRANSITION_IGNORED', previous_status: prevStatus, requested_status: targetState });
    }

    rec.outreach_status = targetState;
    rec.last_event_at = nowIso;
    rec.webhook_event_count = parseNonNegInt_(rec.webhook_event_count, 0) + 1;
    cleanSh.getRange(cleanRows[matchIdx].rowNumber, 1, 1, cleanHeaders.length).setValues([objectToRow_(rec, cleanHeaders)]);
    whSh.appendRow([eventId, nowIso, eventType, normStr_(rec.source_lead_id), normStr_(rec.partner_ref_token), prevStatus, targetState, 'UPDATED', safeSummary]);

    stats.webhook_processed = 1;
    stats.status = 'SUCCESS';
    stats.notes = 'Updated ' + normStr_(rec.source_lead_id) + ': ' + prevStatus + ' -> ' + targetState;
    return jsonResponse_({
      ok: true, http_status: 200, processing_result: 'UPDATED',
      event_id: eventId, source_lead_id: normStr_(rec.source_lead_id),
      previous_status: prevStatus, new_status: targetState,
    });
  } catch (err) {
    stats.status = 'FAILED'; stats.errors_count = 1;
    stats.notes = 'Webhook error: ' + (err && err.message ? err.message : String(err));
    return jsonResponse_({ ok: false, http_status: 500, error_code: 'INTERNAL_ERROR' });
  } finally {
    stats.duration_ms = Math.max(0, new Date().getTime() - startedAt.getTime());
    if (ss) appendRunLog_(ss, stats);
    if (lock && lock.hasLock()) lock.releaseLock();
  }
}

// --- 4. SLA Escalation & Single Digest Alert ---
function checkSlaBreaches(nowOverride) {
  const C = W2_CONFIG, now = nowOverride instanceof Date ? nowOverride : new Date();
  const runId = makeId_('SLA', now), dryRun = isDryRunEnabled_();
  const stats = emptyRunStats_(runId, now, 'SLA_CHECK', 'SCHEDULED_SLA', dryRun);
  let lock = null, ss = null;

  try {
    ss = getSpreadsheet_();
    lock = LockService.getScriptLock();
    if (!lock.tryLock(C.DEFAULTS.LOCK_TIMEOUT_MS)) {
      stats.status = 'LOCK_BUSY'; stats.errors_count = 1;
      appendRunLog_(ss, stats);
      return stats;
    }

    const props = PropertiesService.getScriptProperties();
    const slaHours = parseNonNegInt_(props.getProperty(C.PROP_KEYS.SLA_HOURS), C.DEFAULTS.SLA_HOURS);
    const cleanSh = requireSheet_(ss, C.SHEETS.CLEAN_LEADS);
    const escSh = ensureSheet_(ss, C.SHEETS.ESCALATIONS, C.HEADERS.ESCALATIONS);
    ensureSheet_(ss, C.SHEETS.RUN_LOGS, C.HEADERS.RUN_LOGS);
    const cleanHeaders = ensureColumns_(cleanSh, C.CLEAN_LEADS_W2_COLS);
    const cleanRows = readObjectsWithMeta_(cleanSh, cleanHeaders);

    const breached = [];
    const updatedGrid = [];
    const nowIso = formatTs_(now);
    const digestId = makeId_('DIGEST', now);

    for (let i = 0; i < cleanRows.length; i++) {
      const rec = cleanRows[i].data;
      stats.rows_scanned += 1;
      const status = normStr_(rec.outreach_status).toUpperCase();
      if (status === C.STATES.DISPATCHED && rec.dispatched_at) {
        const sentMs = new Date(rec.dispatched_at).getTime();
        if (!isNaN(sentMs)) {
          const elapsedHrs = Math.round(((now.getTime() - sentMs) / 3600000) * 10) / 10;
          if (elapsedHrs >= slaHours) {
            assertValidTransition_(C.STATES.DISPATCHED, C.STATES.ESCALATED);
            rec.outreach_status = C.STATES.ESCALATED;
            rec.sla_escalated_at = nowIso;
            breached.push({ rec: rec, elapsedHrs: elapsedHrs });
          }
        }
      }
      updatedGrid.push(objectToRow_(rec, cleanHeaders));
    }

    if (breached.length > 0) {
      cleanSh.getRange(2, 1, updatedGrid.length, cleanHeaders.length).setValues(updatedGrid);

      // Emit EXACTLY ONE digest alert per checkSlaBreaches() run.
      let alertMode = 'DRY_RUN_DIGEST_LOGGED';
      let alertStatus = 'LOGGED';
      const alertEmail = normStr_(props.getProperty(C.PROP_KEYS.ESCALATION_ALERT_EMAIL));
      const reserve = parseNonNegInt_(props.getProperty(C.PROP_KEYS.MAIL_QUOTA_RESERVE), C.DEFAULTS.MAIL_QUOTA_RESERVE);
      const digestSubject = '[3SVK SLA Digest] ' + breached.length + ' outreach lead(s) exceeded ' + slaHours + 'h SLA';
      const digestBody = breached.map(function (b) {
        return '- ' + normStr_(b.rec.source_lead_id) + ' | ' + normStr_(b.rec.company_name) +
          ' | ' + normStr_(b.rec.tier) + ' | ' + b.elapsedHrs + 'h elapsed | ref=' + normStr_(b.rec.partner_ref_token);
      }).join('\n');

      if (!dryRun && isValidEmail_(alertEmail)) {
        const quota = safeGetMailQuota_();
        stats.mail_quota_remaining = quota;
        if (quota > reserve) {
          const maxRetries = parseNonNegInt_(props.getProperty(C.PROP_KEYS.MAX_SEND_RETRIES), C.DEFAULTS.MAX_RETRIES);
          const sent = sendEmailWithBackoff_(alertEmail, digestSubject, digestBody, maxRetries);
          stats.retries_attempted += sent.retries;
          alertMode = sent.ok ? 'LIVE_DIGEST_SENT' : 'DIGEST_SEND_FAILED';
          alertStatus = sent.ok ? 'SENT' : sent.error;
          if (!sent.ok) stats.errors_count += 1;
        } else {
          alertMode = 'SKIPPED_QUOTA';
          alertStatus = 'MAIL_QUOTA_RESERVE_REACHED';
          stats.errors_count += 1;
        }
      }

      const escRows = breached.map(function (b, idx) {
        return [
          'ESC-' + now.getTime() + '-' + (idx + 1), digestId, normStr_(b.rec.source_lead_id),
          normStr_(b.rec.partner_ref_token), normStr_(b.rec.company_name), normStr_(b.rec.tier),
          normStr_(b.rec.dispatched_at), b.elapsedHrs, slaHours, alertMode, alertStatus, nowIso,
        ];
      });
      escSh.getRange(Math.max(2, escSh.getLastRow() + 1), 1, escRows.length, C.HEADERS.ESCALATIONS.length).setValues(escRows);
      stats.escalations_count = breached.length;
      stats.notes = 'Escalated ' + breached.length + ' lead(s) >= ' + slaHours + 'h | digest=' + alertMode;
    } else {
      stats.notes = 'No SLA breaches >= ' + slaHours + 'h.';
    }

    stats.mail_quota_remaining = safeGetMailQuota_();
    stats.status = stats.errors_count > 0 ? 'PARTIAL_SUCCESS' : 'SUCCESS';
  } catch (err) {
    stats.status = 'FAILED'; stats.errors_count += 1;
    stats.notes = 'SLA check error: ' + (err && err.message ? err.message : String(err));
  } finally {
    stats.duration_ms = Math.max(0, new Date().getTime() - now.getTime());
    if (ss) appendRunLog_(ss, stats);
    if (lock && lock.hasLock()) lock.releaseLock();
  }
  Logger.log(JSON.stringify(stats, null, 2));
  return stats;
}

// --- 5. Resilience, Quota & Retry Helpers ---
function sendEmailWithBackoff_(to, subject, body, maxRetries) {
  const limit = typeof maxRetries === 'number' ? maxRetries : W2_CONFIG.DEFAULTS.MAX_RETRIES;
  let attempt = 0, lastErr = '';
  while (attempt <= limit) {
    attempt += 1;
    try {
      MailApp.sendEmail({ to: to, subject: subject, body: body });
      return { ok: true, attempts: attempt, retries: attempt - 1, error: '' };
    } catch (err) {
      lastErr = err && err.message ? err.message : String(err);
      if (/quota|limit/i.test(lastErr)) {
        return { ok: false, attempts: attempt, retries: attempt - 1, error: 'QUOTA_ERROR: ' + lastErr };
      }
      if (attempt <= limit) {
        const delay = Math.min(W2_CONFIG.DEFAULTS.MAX_BACKOFF_MS, W2_CONFIG.DEFAULTS.BASE_BACKOFF_MS * Math.pow(2, attempt - 1) + Math.floor(Math.random() * 200));
        Utilities.sleep(delay);
      }
    }
  }
  return { ok: false, attempts: attempt, retries: Math.max(0, attempt - 1), error: 'SEND_RETRIES_EXHAUSTED: ' + lastErr };
}

function checkAndIncrementDailyRuns_() {
  const p = PropertiesService.getScriptProperties(), key = 'W2_RUNS_' + Utilities.formatDate(new Date(), W2_CONFIG.TIMEZONE, 'yyyy-MM-dd');
  const limit = parseNonNegInt_(p.getProperty(W2_CONFIG.PROP_KEYS.MAX_DAILY_RUNS), W2_CONFIG.DEFAULTS.MAX_DAILY_RUNS);
  const used = parseNonNegInt_(p.getProperty(key), 0);
  if (used >= limit) return { allowed: false, used: used, limit: limit };
  p.setProperty(key, String(used + 1));
  return { allowed: true, used: used + 1, limit: limit };
}

function safeGetMailQuota_() {
  try { return MailApp.getRemainingDailyQuota(); } catch (err) { return 0; }
}

function isDryRunEnabled_() {
  const val = normStr_(PropertiesService.getScriptProperties().getProperty(W2_CONFIG.PROP_KEYS.DRY_RUN)).toLowerCase();
  return val !== 'false'; // fail-safe: defaults to true unless explicitly set to "false"
}

function constantTimeEquals_(a, b) {
  const sa = String(a || ''), sb = String(b || '');
  if (sa.length !== sb.length || sa.length === 0) return false;
  let diff = 0;
  for (let i = 0; i < sa.length; i++) diff |= sa.charCodeAt(i) ^ sb.charCodeAt(i);
  return diff === 0;
}

function redactPayload_(obj) {
  const out = {};
  const keys = Object.keys(obj || {});
  for (let i = 0; i < keys.length; i++) {
    const k = keys[i], low = k.toLowerCase();
    out[k] = W2_CONFIG.REDACTED_KEYS.indexOf(low) !== -1 ? '[REDACTED]' : obj[k];
  }
  return out;
}

function assertValidTransition_(fromState, toState) {
  const allowed = W2_CONFIG.ALLOWED_TRANSITIONS[fromState] || [];
  if (allowed.indexOf(toState) === -1) {
    throw new Error('INVALID_STATE_TRANSITION: ' + fromState + ' -> ' + toState);
  }
}

function buildIdempotencyKey_(leadId, email, tier) {
  const raw = W2_CONFIG.CAMPAIGN_KEY + '|' + leadId + '|' + email + '|' + tier;
  return 'IDM-' + Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, raw, Utilities.Charset.UTF_8)
    .map(function (b) { const h = (b < 0 ? b + 256 : b).toString(16); return h.length === 1 ? '0' + h : h; })
    .join('').slice(0, 16).toUpperCase();
}

// --- 6. Standalone Synthetic Bootstrap (only if Week 1 tabs are missing) ---
function seedFallbackWeek1DataIfMissing_(ss) {
  if (!ss.getSheetByName(W2_CONFIG.SHEETS.CLEAN_LEADS)) {
    const sh = ensureSheet_(ss, W2_CONFIG.SHEETS.CLEAN_LEADS, W2_CONFIG.HEADERS.CLEAN_LEADS_BASE);
    const seed = [
      ['RUN-W1','SYN-01','Priya Mehta','priya.mehta@eduskillacademy.co.in','Eduskill Academy Pvt Ltd','eduskillacademy.co.in','eduskillacademy.co.in::eduskill-academy','training_sponsor',120,false,97,'Workshop_Sponsor','{}','LOCAL_DRY_RUN_ONLY','','PTR-BB2BE0ECB9F4','FNL-20261220-01','2026-12-20T10:00:00+05:30'],
      ['RUN-W1','SYN-02','Dr. Rajesh Verma','r.verma@deccanpoly.ac.in','Deccan Polytechnic College','deccanpoly.ac.in','deccanpoly.ac.in::deccan-polytechnic-college','college_partner',250,false,81,'Partner_Referral','{}','LOCAL_DRY_RUN_ONLY','','PTR-5E28849BAEA6','FNL-20261220-02','2026-12-20T10:00:00+05:30'],
      ['RUN-W1','SYN-03','Kavya S.','kavya@metricpulse.ai','MetricPulse AI','metricpulse.ai','metricpulse.ai::metricpulse-ai','saas',45,false,86,'Workflow_Audit','{}','LOCAL_DRY_RUN_ONLY','','PTR-8B0FC912DCC8','FNL-20261220-03','2026-12-20T10:00:00+05:30'],
      ['RUN-W1','SYN-04','Arjun Patel','arjun@shreeexport.in','Shree Export House LLP','shreeexport.in','shreeexport.in::shree-export-house','msme',65,false,76,'Workflow_Audit','{}','LOCAL_DRY_RUN_ONLY','','PTR-0C60BCA39D2C','FNL-20261220-04','2026-12-20T10:00:00+05:30'],
      ['RUN-W1','SYN-05','Sneha Rao','sneha.rao@brightleap.edu.in','Brightleap EdTech','brightleap.edu.in','brightleap.edu.in::brightleap-edtech','edtech',85,false,88,'Partner_Referral','{}','LOCAL_DRY_RUN_ONLY','','PTR-68784DDF6684','FNL-20261220-05','2026-12-20T10:00:00+05:30'],
      ['RUN-W1','SYN-06','Sidharth Jain','sidharth@opspilot.org.in','OpsPilot Labs','opspilot.org.in','opspilot.org.in::opspilot-labs','training_sponsor',180,false,97,'Workshop_Sponsor','{}','LOCAL_DRY_RUN_ONLY','','PTR-8D256D3C826D','FNL-20261220-06','2026-12-20T10:00:00+05:30'],
      ['RUN-W1','SYN-07','Neha Kapoor','neha@brightflow.co.uk','Brightflow Digital Agency','brightflow.co.uk','brightflow.co.uk::brightflow-digital-agency','agency',28,false,76,'Workflow_Audit','{}','LOCAL_DRY_RUN_ONLY','','PTR-CAF244E5AC34','FNL-20261220-07','2026-12-20T10:00:00+05:30'],
      ['RUN-W1','SYN-08','Amit Sharma','amit.sharma@gmail.com','Kaveri Robotics LLP','kaverirobotics.in','kaverirobotics.in::kaveri-robotics','startup',18,true,63,'Workflow_Audit','{}','LOCAL_DRY_RUN_ONLY','FREEMAIL_WITH_CORP_SITE','PTR-7CB36A899667','FNL-20261220-08','2026-12-20T10:00:00+05:30'],
      ['RUN-W1','SYN-09','Farah Khan','farah@openlearn.org','OpenLearn Developer Community','openlearn.org','openlearn.org::openlearn-developer-community','community',12,false,61,'Partner_Referral','{}','LOCAL_DRY_RUN_ONLY','','PTR-9A4F90989365','FNL-20261220-09','2026-12-20T10:00:00+05:30'],
      ['RUN-W1','SYN-10','Dev R.','dev@localprintshop.in','Local Print Shop','localprintshop.in','localprintshop.in::local-print-shop','other',3,false,29,'Low_Fit_Archive','{}','LOCAL_DRY_RUN_ONLY','','PTR-1A333FE2B905','FNL-20261220-10','2026-12-20T10:00:00+05:30'],
      ['RUN-W1','SYN-11','Tanya Bose','tanya@nimbleops.tech','Nimbleops','nimbleops.tech','nimbleops.tech::nimbleops','startup',7,false,45,'Nurture_Queue','{}','LOCAL_DRY_RUN_ONLY','','PTR-DAD315E54625','FNL-20261220-11','2026-12-20T10:00:00+05:30'],
    ];
    sh.getRange(2, 1, seed.length, W2_CONFIG.HEADERS.CLEAN_LEADS_BASE.length).setValues(seed);
  }
  if (!ss.getSheetByName(W2_CONFIG.SHEETS.OUTREACH_TEMPLATE)) {
    const tsh = ensureSheet_(ss, W2_CONFIG.SHEETS.OUTREACH_TEMPLATE, W2_CONFIG.HEADERS.OUTREACH_TEMPLATE);
    const tpls = [
      ['TPL-01','Workflow_Audit','B2B SaaS (15-100 employees)','Eliminate manual spreadsheet-to-CRM copy/paste with auditable Apps Script + webhook pipelines.','1-page Workflow Audit + Sample Sheet','Template copy only; no cold-calling.'],
      ['TPL-02','Workflow_Audit','MSME / Export Operations','Replace error-prone dispatch trackers with idempotent, quota-safe Google Sheets automation.','Readiness Checklist + Retry Blueprint','Template copy only; synthetic demo data.'],
      ['TPL-03','Workshop_Sponsor','Corporate Training / Bootcamps','Co-deliver hands-on AI workflow labs teaching LockService, backoff, and quota logging.','2-Hour Lab Outline + Sponsor Spec','Educational brief only; zero commission targets.'],
      ['TPL-04','Partner_Referral','Colleges & EdTech Cohorts','Provide engineering cohorts reproducible virtual internship projects with PII-free verification.','Partner Guide + Boundary Schema','Zero PII shared across boundaries.'],
      ['TPL-05','Partner_Referral','Developer Communities / NGOs','Host open-source automation clinics built around a test-covered workflow.gs starter repo.','Repo Starter Kit + Facilitation Notes','Community collaboration; zero fee.'],
    ];
    tsh.getRange(2, 1, tpls.length, W2_CONFIG.HEADERS.OUTREACH_TEMPLATE.length).setValues(tpls);
  }
}

// --- 7. Sheet & Utility Helpers ---
function getSpreadsheet_() {
  const active = SpreadsheetApp.getActiveSpreadsheet();
  if (active) return active;
  const id = PropertiesService.getScriptProperties().getProperty(W2_CONFIG.PROP_KEYS.SPREADSHEET_ID);
  if (!id) throw new Error('No bound spreadsheet and SPREADSHEET_ID not set.');
  return SpreadsheetApp.openById(id);
}
function requireSheet_(ss, name) {
  const sh = ss.getSheetByName(name);
  if (!sh) throw new Error('Required sheet "' + name + '" not found.');
  return sh;
}
function ensureSheet_(ss, name, headers) {
  let sh = ss.getSheetByName(name);
  if (!sh) sh = ss.insertSheet(name);
  if (sh.getLastRow() === 0) {
    sh.getRange(1, 1, 1, headers.length).setValues([headers]);
    sh.setFrozenRows(1);
    try { sh.getRange(1, 1, 1, headers.length).setFontWeight('bold').setBackground('#1F3A5F').setFontColor('#FFFFFF'); } catch (e) {}
  }
  return sh;
}
function ensureColumns_(sh, requiredCols) {
  const lc = Math.max(1, sh.getLastColumn());
  const existing = sh.getLastRow() > 0 ? sh.getRange(1, 1, 1, lc).getValues()[0].map(function (h) { return normStr_(h).toLowerCase(); }) : [];
  const toAdd = [];
  for (let i = 0; i < requiredCols.length; i++) {
    if (existing.indexOf(requiredCols[i].toLowerCase()) === -1) toAdd.push(requiredCols[i]);
  }
  if (toAdd.length > 0) {
    sh.getRange(1, existing.length + 1, 1, toAdd.length).setValues([toAdd]);
    try { sh.getRange(1, existing.length + 1, 1, toAdd.length).setFontWeight('bold').setBackground('#2D5B88').setFontColor('#FFFFFF'); } catch (e) {}
  }
  return existing.concat(toAdd.map(function (c) { return c.toLowerCase(); }));
}
function readObjectsWithMeta_(sh, headers) {
  const lr = sh.getLastRow(), lc = Math.max(headers.length, sh.getLastColumn());
  if (lr < 2) return [];
  const vals = sh.getRange(1, 1, lr, lc).getValues();
  const hdrs = vals[0].map(function (h, i) { return normStr_(h).toLowerCase() || headers[i] || ('col_' + i); });
  const out = [];
  for (let r = 1; r < vals.length; r++) {
    if (!vals[r].some(function (v) { return v !== '' && v !== null && v !== undefined; })) continue;
    const obj = {};
    for (let c = 0; c < hdrs.length; c++) obj[hdrs[c]] = vals[r][c];
    out.push({ rowNumber: r + 1, data: obj });
  }
  return out;
}
function buildQueueKeySet_(rows) {
  const set = new Set();
  for (let i = 0; i < rows.length; i++) {
    const k = normStr_(rows[i].data.idempotency_key);
    if (k) set.add(k);
  }
  return set;
}
function objectToRow_(obj, headers) {
  return headers.map(function (h) { return obj[h] !== undefined ? obj[h] : ''; });
}
function emptyRunStats_(runId, dt, stage, mode, dryRun) {
  return {
    run_id: runId, timestamp: formatTs_(dt), stage: stage, mode: mode, dry_run: dryRun,
    rows_scanned: 0, eligible_count: 0, queued_count: 0, dispatched_count: 0,
    skipped_duplicate: 0, skipped_status: 0, webhook_processed: 0, escalations_count: 0,
    mail_quota_remaining: safeGetMailQuota_(), errors_count: 0, retries_attempted: 0,
    duration_ms: 0, status: 'INIT', notes: '',
  };
}
function appendRunLog_(ss, stats) {
  try {
    const sh = ensureSheet_(ss, W2_CONFIG.SHEETS.RUN_LOGS, W2_CONFIG.HEADERS.RUN_LOGS);
    sh.appendRow(W2_CONFIG.HEADERS.RUN_LOGS.map(function (c) { return stats[c] !== undefined ? stats[c] : ''; }));
  } catch (err) { Logger.log('Run_Logs write failed: ' + err.message); }
}
function jsonResponse_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}
function normStr_(v) { return v === null || v === undefined ? '' : String(v).replace(/\s+/g, ' ').trim(); }
function isValidEmail_(e) { return /^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}$/i.test(normStr_(e)); }
function formatTs_(d) { return Utilities.formatDate(d, W2_CONFIG.TIMEZONE, "yyyy-MM-dd'T'HH:mm:ssXXX"); }
function makeId_(prefix, d) { return prefix + '-' + Utilities.formatDate(d, W2_CONFIG.TIMEZONE, 'yyyyMMdd-HHmmss') + '-' + Math.floor(1000 + Math.random() * 9000); }
function parseNonNegInt_(raw, fb) { const n = parseInt(String(raw), 10); return isNaN(n) || n < 0 ? fb : n; }
