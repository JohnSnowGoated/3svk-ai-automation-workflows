/**
 * 3SVK Ecosystem Platform - Week 1 (Task ID: TSK-DCF9295F)
 * File: workflow.gs | B2B Lead Enrichment, Dedup & Verification Funnel
 * Runtime: Google Apps Script (V8). Synthetic/anonymized B2B data only.
 * Zero hardcoded secrets (PropertiesService); zero PII exported to certificates.json.
 */

const APP_CONFIG = Object.freeze({
  VERSION: '1.0.0', SCORING_VERSION: 'fit-v1.0', TASK_ID: 'TSK-DCF9295F', TIMEZONE: 'Asia/Kolkata',
  SHEETS: Object.freeze({
    RAW_SAMPLE: 'Raw_Sample_Leads', LEADS_MASTER: 'Leads_Master', CLEAN_LEADS: 'Clean_Leads',
    REVIEW_NEEDED: 'Review_Needed', FUNNEL_PREVIEW: 'Funnel_Mapping_Preview',
    RUN_LOGS: 'Run_Logs', OUTREACH_TEMPLATE: 'Outreach_Pitch_Template',
  }),
  PROP_KEYS: Object.freeze({
    SPREADSHEET_ID: 'SPREADSHEET_ID', ENRICHMENT_API_URL: 'ENRICHMENT_API_URL',
    ENRICHMENT_API_KEY: 'ENRICHMENT_API_KEY', WEBHOOK_URL: 'WEBHOOK_URL',
    WEBHOOK_AUTH_TOKEN: 'WEBHOOK_AUTH_TOKEN', FUNNEL_HASH_SALT: 'FUNNEL_HASH_SALT',
    MAX_DAILY_RUNS: 'MAX_DAILY_RUNS', MAX_DAILY_FETCHES: 'MAX_DAILY_FETCHES',
  }),
  QUOTAS: Object.freeze({
    DEFAULT_MAX_DAILY_RUNS: 25, DEFAULT_MAX_DAILY_FETCHES: 200,
    LOCK_TIMEOUT_MS: 15000, MAX_RETRIES: 3, BASE_BACKOFF_MS: 500, MAX_BACKOFF_MS: 8000,
  }),
  FREE_MAIL_DOMAINS: Object.freeze([
    'gmail.com','googlemail.com','yahoo.com','yahoo.co.in','ymail.com','hotmail.com','outlook.com',
    'live.com','msn.com','icloud.com','me.com','mac.com','aol.com','proton.me','protonmail.com',
    'rediffmail.com','mail.com','gmx.com','yandex.com','zohomail.in',
  ]),
  MULTI_PART_TLDS: Object.freeze([
    'co.in','ac.in','edu.in','org.in','gov.in','net.in','res.in','co.uk','ac.uk','org.uk','gov.uk',
    'com.au','edu.au','org.au','net.au','co.jp','ne.jp','or.jp','com.sg','edu.sg','co.nz','com.br',
  ]),
  ACRONYMS: Object.freeze({
    ai:'AI',api:'API',b2b:'B2B',b2c:'B2C',crm:'CRM',cto:'CTO',ceo:'CEO',coo:'COO',edtech:'EdTech',
    hr:'HR',iit:'IIT',iiit:'IIIT',it:'IT',llp:'LLP',ltd:'Ltd',msme:'MSME',ngo:'NGO',nit:'NIT',
    pvt:'Pvt',qa:'QA',saas:'SaaS',sdk:'SDK',sme:'SME',ui:'UI',ux:'UX',vp:'VP',
  }),
  FORBIDDEN_PUBLIC_PII_KEYS: Object.freeze([
    'email','normalized_email','contact_name','phone','mobile','raw_notes','use_case_notes','ip_address','address','api_key',
  ]),
  HEADERS: Object.freeze({
    RAW_SAMPLE: ['lead_id','contact_name','email','company_name','website','org_type','team_size','automation_readiness','source_channel','use_case_notes','submitted_at'],
    LEADS_MASTER: ['master_id','contact_name','normalized_email','company_name','root_domain','company_domain_key','org_type','tier','status','added_at'],
    CLEAN_LEADS: ['run_id','source_lead_id','contact_name','normalized_email','company_name','root_domain','company_domain_key','org_type','team_size_num','email_is_freemail','fit_score','tier','score_breakdown_json','enrichment_status','warnings','partner_ref_token','funnel_event_id','processed_at'],
    REVIEW_NEEDED: ['run_id','source_lead_id','source_row','reason_code','reason_detail','raw_contact_name','raw_email','normalized_email','raw_company_name','root_domain','company_domain_key','org_type','warnings','suggested_action','flagged_at'],
    FUNNEL_PREVIEW: ['funnel_event_id','partner_ref_token','program_track','org_category','tier','fit_score_band','source_channel','certificate_schema_version','pii_redacted','event_date','verification_portal_ref'],
    RUN_LOGS: ['run_id','timestamp','mode','rows_read','clean_added','review_routed','duplicates_skipped','conflicts_flagged','invalid_or_incomplete','external_calls','retries_attempted','errors_count','daily_run_count','daily_fetch_count','duration_ms','status','notes'],
    OUTREACH_TEMPLATE: ['template_id','target_tier','org_segment','value_proposition_angle','suggested_deliverable_offer','compliance_note'],
  }),
});

// --- Menu & Public Entry Points ---
function onOpen() {
  try {
    SpreadsheetApp.getUi().createMenu('3SVK Funnel Automation')
      .addItem('1. Setup / Reset Test Workbook', 'setupTestWorkbook')
      .addItem('2. Run Test Pipeline (Dry-Run)', 'runTestPipeline')
      .addSeparator()
      .addItem('Check Daily Quota Status', 'logDailyQuotaStatus')
      .addItem('Log Script Properties Template', 'configureScriptPropertiesTemplate')
      .addToUi();
  } catch (err) {
    Logger.log('onOpen skipped (no UI context): ' + err.message);
  }
}

function runTestPipeline() {
  return runLeadPipeline_({ mode: 'TEST_DRY_RUN', enableExternalEnrichment: false, enableWebhook: false, overwriteDerivedTabs: true, autoSetupIfMissing: true });
}

function runProductionPipeline(options) {
  const o = options || {};
  return runLeadPipeline_({ mode: 'PRODUCTION', enableExternalEnrichment: o.enableExternalEnrichment !== false, enableWebhook: Boolean(o.enableWebhook), overwriteDerivedTabs: false, autoSetupIfMissing: false });
}

function configureScriptPropertiesTemplate() {
  const tpl = {
    SPREADSHEET_ID: '<optional_for_standalone_script>',
    ENRICHMENT_API_URL: 'https://api.example-enrichment.invalid/v1/company',
    ENRICHMENT_API_KEY: '<store_in_script_properties_only>',
    WEBHOOK_URL: 'https://hooks.example.invalid/3svk-funnel-summary',
    WEBHOOK_AUTH_TOKEN: '<optional_bearer_token>',
    FUNNEL_HASH_SALT: '<random_32_char_salt_for_sha256_tokens>',
    MAX_DAILY_RUNS: String(APP_CONFIG.QUOTAS.DEFAULT_MAX_DAILY_RUNS),
    MAX_DAILY_FETCHES: String(APP_CONFIG.QUOTAS.DEFAULT_MAX_DAILY_FETCHES),
  };
  Logger.log(JSON.stringify(tpl, null, 2));
  return tpl;
}

function getDailyQuotaStatus() {
  const p = PropertiesService.getScriptProperties(), d = getTodayDateKey_();
  const maxRuns = parsePositiveInt_(p.getProperty(APP_CONFIG.PROP_KEYS.MAX_DAILY_RUNS), APP_CONFIG.QUOTAS.DEFAULT_MAX_DAILY_RUNS);
  const maxFetches = parsePositiveInt_(p.getProperty(APP_CONFIG.PROP_KEYS.MAX_DAILY_FETCHES), APP_CONFIG.QUOTAS.DEFAULT_MAX_DAILY_FETCHES);
  const runsUsed = parsePositiveInt_(p.getProperty('QUOTA_RUNS_' + d), 0);
  const fetchesUsed = parsePositiveInt_(p.getProperty('QUOTA_FETCHES_' + d), 0);
  return { dateKey: d, runsUsed, runsLimit: maxRuns, runsRemaining: Math.max(0, maxRuns - runsUsed), fetchesUsed, fetchesLimit: maxFetches, fetchesRemaining: Math.max(0, maxFetches - fetchesUsed) };
}

function logDailyQuotaStatus() {
  const status = getDailyQuotaStatus();
  Logger.log(JSON.stringify(status, null, 2));
  return status;
}

// --- Core Pipeline Orchestrator ---
function runLeadPipeline_(opts) {
  const C = APP_CONFIG, startedAt = new Date(), runId = generateRunId_(startedAt);
  const stats = {
    run_id: runId, timestamp: formatTimestamp_(startedAt), mode: opts.mode || 'TEST_DRY_RUN',
    rows_read: 0, clean_added: 0, review_routed: 0, duplicates_skipped: 0, conflicts_flagged: 0,
    invalid_or_incomplete: 0, external_calls: 0, retries_attempted: 0, errors_count: 0,
    daily_run_count: 0, daily_fetch_count: 0, duration_ms: 0, status: 'INIT', notes: '',
  };
  let lock = null, ss = null;
  try {
    ss = getTargetSpreadsheet_();
    // 1. Concurrency guard via ScriptLock
    lock = LockService.getScriptLock();
    if (!lock.tryLock(C.QUOTAS.LOCK_TIMEOUT_MS)) {
      stats.status = 'LOCK_BUSY'; stats.errors_count = 1;
      stats.notes = 'Could not acquire ScriptLock within ' + C.QUOTAS.LOCK_TIMEOUT_MS + 'ms.';
      safeAppendRunLog_(ss, stats);
      return stats;
    }
    // 2. Daily run quota guard
    const rq = checkAndIncrementDailyQuota_('RUNS', C.PROP_KEYS.MAX_DAILY_RUNS, C.QUOTAS.DEFAULT_MAX_DAILY_RUNS);
    stats.daily_run_count = rq.used;
    if (!rq.allowed) {
      stats.status = 'QUOTA_EXCEEDED';
      stats.notes = 'Daily run cap reached (' + rq.used + '/' + rq.limit + ').';
      safeAppendRunLog_(ss, stats);
      return stats;
    }
    if (opts.autoSetupIfMissing && !ss.getSheetByName(C.SHEETS.RAW_SAMPLE)) setupTestWorkbook();

    const rawSh = requireSheet_(ss, C.SHEETS.RAW_SAMPLE);
    const masterSh = ensureSheetWithHeaders_(ss, C.SHEETS.LEADS_MASTER, C.HEADERS.LEADS_MASTER);
    const cleanSh = ensureSheetWithHeaders_(ss, C.SHEETS.CLEAN_LEADS, C.HEADERS.CLEAN_LEADS);
    const reviewSh = ensureSheetWithHeaders_(ss, C.SHEETS.REVIEW_NEEDED, C.HEADERS.REVIEW_NEEDED);
    const funnelSh = ensureSheetWithHeaders_(ss, C.SHEETS.FUNNEL_PREVIEW, C.HEADERS.FUNNEL_PREVIEW);
    ensureSheetWithHeaders_(ss, C.SHEETS.RUN_LOGS, C.HEADERS.RUN_LOGS);

    const rawRows = readSheetAsObjects_(rawSh, C.HEADERS.RAW_SAMPLE);
    const masterIdx = buildMasterIndex_(readSheetAsObjects_(masterSh, C.HEADERS.LEADS_MASTER));
    const batchSeen = { emails: new Set(), companyKeys: new Set() };
    const cleanOut = [], reviewOut = [], funnelOut = [];
    const salt = getOrWarnFunnelSalt_();
    stats.rows_read = rawRows.length;

    for (let i = 0; i < rawRows.length; i++) {
      const sourceRow = i + 2;
      const lead = normalizeLeadRecord(rawRows[i], sourceRow);
      const decision = evaluateDedupAndRouting(lead, masterIdx, batchSeen);
      if (decision.destination === 'REVIEW_NEEDED') {
        stats.review_routed += 1;
        if (decision.category === 'DUPLICATE') stats.duplicates_skipped += 1;
        else if (decision.category === 'CONFLICT') stats.conflicts_flagged += 1;
        else stats.invalid_or_incomplete += 1;
        reviewOut.push([runId, lead.source_lead_id, sourceRow, decision.reason_code, decision.reason_detail,
          lead.raw_contact_name, lead.raw_email, lead.normalized_email, lead.raw_company_name,
          lead.root_domain, lead.company_domain_key, lead.org_type, lead.warnings.join('; '),
          decision.suggested_action, stats.timestamp]);
        continue;
      }
      if (lead.normalized_email) batchSeen.emails.add(lead.normalized_email);
      if (lead.company_domain_key) batchSeen.companyKeys.add(lead.company_domain_key);

      const enr = enrichLeadSafe_(lead, { enableExternal: Boolean(opts.enableExternalEnrichment) });
      stats.external_calls += enr.externalCalls; stats.retries_attempted += enr.retries;
      if (enr.errorCount) stats.errors_count += enr.errorCount;
      if (enr.warning) enr.lead.warnings.push(enr.warning);

      const score = scoreLeadFit(enr.lead);
      const funnel = buildVerificationFunnelRecord_(enr.lead, score, startedAt, salt);
      assertNoPublicPii_(funnel);

      cleanOut.push([runId, enr.lead.source_lead_id, enr.lead.contact_name, enr.lead.normalized_email,
        enr.lead.company_name, enr.lead.root_domain, enr.lead.company_domain_key, enr.lead.org_type,
        enr.lead.team_size_num, enr.lead.email_is_freemail, score.totalScore, score.tier,
        JSON.stringify(score.breakdown), enr.status, enr.lead.warnings.join('; '),
        funnel.partner_ref_token, funnel.funnel_event_id, stats.timestamp]);
      funnelOut.push([funnel.funnel_event_id, funnel.partner_ref_token, funnel.program_track,
        funnel.org_category, funnel.tier, funnel.fit_score_band, funnel.source_channel,
        funnel.certificate_schema_version, funnel.pii_redacted, funnel.event_date, funnel.verification_portal_ref]);
      stats.clean_added += 1;
    }

    writeRowsToSheet_(cleanSh, C.HEADERS.CLEAN_LEADS, cleanOut, Boolean(opts.overwriteDerivedTabs));
    writeRowsToSheet_(reviewSh, C.HEADERS.REVIEW_NEEDED, reviewOut, Boolean(opts.overwriteDerivedTabs));
    writeRowsToSheet_(funnelSh, C.HEADERS.FUNNEL_PREVIEW, funnelOut, Boolean(opts.overwriteDerivedTabs));
    stats.daily_fetch_count = getDailyQuotaStatus().fetchesUsed;

    if (opts.enableWebhook) {
      const wh = notifyWebhookSafe_({
        event: '3svk_lead_pipeline_completed', task_id: C.TASK_ID, run_id: runId, mode: stats.mode,
        rows_read: stats.rows_read, clean_added: stats.clean_added, review_routed: stats.review_routed,
        status: stats.errors_count > 0 ? 'PARTIAL_SUCCESS' : 'SUCCESS',
      });
      stats.external_calls += wh.externalCalls; stats.retries_attempted += wh.retries; stats.errors_count += wh.errorCount;
      stats.daily_fetch_count = getDailyQuotaStatus().fetchesUsed;
    }
    stats.status = stats.errors_count > 0 ? 'PARTIAL_SUCCESS' : 'SUCCESS';
    stats.notes = 'Processed ' + stats.rows_read + ' | ' + stats.clean_added + ' clean | ' + stats.review_routed +
      ' review (' + stats.duplicates_skipped + ' dup, ' + stats.conflicts_flagged + ' conflict, ' +
      stats.invalid_or_incomplete + ' invalid) | PII-free funnel mapped';
  } catch (err) {
    stats.status = 'FAILED'; stats.errors_count += 1;
    stats.notes = 'Unhandled error: ' + (err && err.message ? err.message : String(err));
    Logger.log(err && err.stack ? err.stack : stats.notes);
  } finally {
    stats.duration_ms = Math.max(0, new Date().getTime() - startedAt.getTime());
    if (ss) safeAppendRunLog_(ss, stats);
    if (lock && lock.hasLock()) lock.releaseLock();
  }
  Logger.log(JSON.stringify(stats, null, 2));
  return stats;
}

// --- 1. Data Hygiene & Normalization ---
function normalizeWhitespace(v) { return v === null || v === undefined ? '' : String(v).replace(/\s+/g, ' ').trim(); }

function toSmartTitleCase(v) {
  const cleaned = normalizeWhitespace(v);
  if (!cleaned) return '';
  return cleaned.split(' ').map(function (tok) {
    if (/^[a-zA-Z]\.$/.test(tok)) return tok.toUpperCase();
    const low = tok.toLowerCase().replace(/[^a-z0-9]/g, '');
    if (Object.prototype.hasOwnProperty.call(APP_CONFIG.ACRONYMS, low)) {
      return (tok.match(/^[^a-zA-Z0-9]*/) || [''])[0] + APP_CONFIG.ACRONYMS[low] + (tok.match(/[^a-zA-Z0-9]*$/) || [''])[0];
    }
    if (/[a-z]/.test(tok) && /[A-Z]/.test(tok.slice(1))) return tok; // keep camelCase brands
    return tok.toLowerCase().replace(/(^|[-/&(])([a-z])/g, function (_, s, c) { return s + c.toUpperCase(); });
  }).join(' ');
}

function normalizeEmail(rawEmail) {
  const t = normalizeWhitespace(rawEmail).toLowerCase();
  if (!t) return { email: '', valid: false, domain: '', isFreeMail: false, reason: 'MISSING_EMAIL' };
  const re = /^[a-z0-9](?:[a-z0-9._%+-]{0,62}[a-z0-9_%+-])?@[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/;
  if (!re.test(t) || t.indexOf('..') !== -1) return { email: t, valid: false, domain: '', isFreeMail: false, reason: 'INVALID_EMAIL' };
  const rawDom = t.split('@')[1], root = extractRootDomain(rawDom);
  const free = APP_CONFIG.FREE_MAIL_DOMAINS.indexOf(root) !== -1 || APP_CONFIG.FREE_MAIL_DOMAINS.indexOf(rawDom) !== -1;
  return { email: t, valid: true, domain: root, isFreeMail: free, reason: '' };
}

function extractRootDomain(input) {
  let val = normalizeWhitespace(input).toLowerCase();
  if (!val) return '';
  if (val.indexOf('@') !== -1 && val.indexOf('://') === -1) {
    const p = val.split('@');
    if (p.length !== 2) return '';
    val = p[1];
  }
  val = val.replace(/^https?:\/\//, '').replace(/[/?#].*$/, '').replace(/:\d+$/, '').replace(/^www\./, '').replace(/\.+$/, '');
  if (!val || val.indexOf('.') === -1 || !/^[a-z0-9.-]+$/.test(val)) return '';
  const labels = val.split('.').filter(Boolean);
  if (labels.length <= 2) return labels.join('.');
  const last2 = labels.slice(-2).join('.');
  return APP_CONFIG.MULTI_PART_TLDS.indexOf(last2) !== -1 && labels.length >= 3 ? labels.slice(-3).join('.') : last2;
}

function buildCompanyDomainKey(companyName, rootDomain) {
  const dom = extractRootDomain(rootDomain);
  const slug = normalizeWhitespace(companyName).toLowerCase()
    .replace(/\b(pvt|private|ltd|limited|llp|inc|corp|corporation|co|company|plc)\b\.?/g, ' ')
    .replace(/[^a-z0-9]+/g, ' ').trim().replace(/\s+/g, '-');
  return !dom && !slug ? '' : (dom || 'no-domain') + '::' + (slug || 'no-company');
}

function parseTeamSize(raw) {
  const t = normalizeWhitespace(raw).replace(/,/g, '');
  if (!t) return 0;
  const r = t.match(/^(\d+)\s*[-\u2013to]+\s*(\d+)$/i);
  if (r) return Math.round((parseInt(r[1], 10) + parseInt(r[2], 10)) / 2);
  const s = t.match(/(\d+)/);
  return s ? Math.max(0, parseInt(s[1], 10)) : 0;
}

function normalizeOrgType(raw) {
  const v = normalizeWhitespace(raw).toLowerCase().replace(/[\s/-]+/g, '_');
  if (!v) return 'other';
  if (/sponsor|training|bootcamp|workshop/.test(v)) return 'training_sponsor';
  if (/college|university|academic|institute|campus/.test(v)) return 'college_partner';
  if (/edtech|lms|education/.test(v)) return 'edtech';
  if (/saas|software/.test(v)) return 'saas';
  if (/msme|sme|manufactur|export|smb/.test(v)) return 'msme';
  if (/agency|consult/.test(v)) return 'agency';
  if (/startup|venture/.test(v)) return 'startup';
  if (/ngo|community|nonprofit|club/.test(v)) return 'community';
  return 'other';
}

function normalizeLeadRecord(raw, sourceRow) {
  const rawContact = normalizeWhitespace(raw.contact_name), rawEmail = normalizeWhitespace(raw.email);
  const rawCompany = normalizeWhitespace(raw.company_name), rawWebsite = normalizeWhitespace(raw.website);
  const emailInfo = normalizeEmail(rawEmail), webDom = extractRootDomain(rawWebsite);
  const orgDom = !emailInfo.isFreeMail && emailInfo.domain ? emailInfo.domain : webDom;
  const warnings = [], errors = [];

  if (!rawCompany) errors.push({ code: 'MISSING_COMPANY', detail: 'Company name is blank.' });
  if (!emailInfo.valid) {
    errors.push({ code: emailInfo.reason, detail: emailInfo.reason === 'MISSING_EMAIL' ? 'Email is empty.' : 'Invalid email: ' + rawEmail });
  } else if (emailInfo.isFreeMail) {
    if (webDom) warnings.push('FREEMAIL_WITH_CORP_SITE');
    else errors.push({ code: 'FREEMAIL_NO_CORP_DOMAIN', detail: 'Free-mail (' + emailInfo.domain + ') without corporate website.' });
  }
  if (emailInfo.valid && !emailInfo.isFreeMail && webDom && emailInfo.domain !== webDom) {
    warnings.push('EMAIL_WEBSITE_DOMAIN_MISMATCH:' + emailInfo.domain + '!=' + webDom);
  }
  const company = toSmartTitleCase(rawCompany), contact = toSmartTitleCase(rawContact);
  const teamSize = parseTeamSize(raw.team_size), orgType = normalizeOrgType(raw.org_type);
  if (!contact) warnings.push('MISSING_CONTACT_NAME');
  if (!teamSize) warnings.push('UNKNOWN_TEAM_SIZE');

  return {
    source_lead_id: normalizeWhitespace(raw.lead_id) || ('ROW-' + sourceRow), source_row: sourceRow,
    raw_contact_name: rawContact, raw_email: rawEmail, raw_company_name: rawCompany, raw_website: rawWebsite,
    contact_name: contact, normalized_email: emailInfo.email, email_valid: emailInfo.valid,
    email_is_freemail: emailInfo.isFreeMail, company_name: company, root_domain: orgDom,
    company_domain_key: buildCompanyDomainKey(company, orgDom), org_type: orgType, team_size_num: teamSize,
    automation_readiness_raw: normalizeWhitespace(raw.automation_readiness),
    source_channel: (normalizeWhitespace(raw.source_channel) || 'inbound_form').toLowerCase().replace(/\s+/g, '_'),
    use_case_notes: normalizeWhitespace(raw.use_case_notes), submitted_at: normalizeWhitespace(raw.submitted_at),
    errors: errors, warnings: warnings,
  };
}

// --- 2. Deduplication & Routing ---
function buildMasterIndex_(rows) {
  const byEmail = new Map(), byCompanyKey = new Map(), byDomain = new Map();
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    const email = normalizeEmail(r.normalized_email || r.email).email;
    const company = normalizeWhitespace(r.company_name);
    const domain = extractRootDomain(r.root_domain || email);
    const key = normalizeWhitespace(r.company_domain_key) || buildCompanyDomainKey(company, domain);
    const rec = { master_id: normalizeWhitespace(r.master_id) || ('MASTER-' + (i + 2)), email, company_name: company, root_domain: domain, company_domain_key: key };
    if (email) byEmail.set(email, rec);
    if (key) byCompanyKey.set(key, rec);
    if (domain && APP_CONFIG.FREE_MAIL_DOMAINS.indexOf(domain) === -1) {
      if (!byDomain.has(domain)) byDomain.set(domain, []);
      byDomain.get(domain).push(rec);
    }
  }
  return { byEmail, byCompanyKey, byDomain };
}

function evaluateDedupAndRouting(lead, masterIdx, batchSeen) {
  if (lead.errors.length > 0) {
    return { destination: 'REVIEW_NEEDED', category: 'INVALID', reason_code: lead.errors[0].code,
      reason_detail: lead.errors.map(function (e) { return e.detail; }).join(' '),
      suggested_action: 'Fix missing/invalid field and re-run pipeline.' };
  }
  if (masterIdx.byEmail.has(lead.normalized_email)) {
    const ex = masterIdx.byEmail.get(lead.normalized_email);
    if (ex.company_domain_key !== lead.company_domain_key) {
      return { destination: 'REVIEW_NEEDED', category: 'CONFLICT', reason_code: 'EMAIL_COMPANY_CONFLICT',
        reason_detail: 'Email matches ' + ex.master_id + ' ("' + ex.company_name + '") vs "' + lead.company_name + '".',
        suggested_action: 'Verify possible rebrand or reused email.' };
    }
    return { destination: 'REVIEW_NEEDED', category: 'DUPLICATE', reason_code: 'DUPLICATE_EMAIL_MASTER',
      reason_detail: 'Matches Leads_Master ' + ex.master_id + ' by email.', suggested_action: 'Skip duplicate insert.' };
  }
  if (lead.company_domain_key && masterIdx.byCompanyKey.has(lead.company_domain_key)) {
    const ex = masterIdx.byCompanyKey.get(lead.company_domain_key);
    return { destination: 'REVIEW_NEEDED', category: 'DUPLICATE', reason_code: 'DUPLICATE_COMPANY_KEY_MASTER',
      reason_detail: 'Matches ' + ex.master_id + ' (' + ex.email + '); new email: ' + lead.normalized_email,
      suggested_action: 'Confirm secondary stakeholder before linking.' };
  }
  if (lead.root_domain && masterIdx.byDomain.has(lead.root_domain)) {
    const names = masterIdx.byDomain.get(lead.root_domain).map(function (m) { return m.company_name + ' (' + m.master_id + ')'; }).join(', ');
    return { destination: 'REVIEW_NEEDED', category: 'CONFLICT', reason_code: 'DOMAIN_CONFLICT_REVIEW',
      reason_detail: 'Domain "' + lead.root_domain + '" already linked to: ' + names,
      suggested_action: 'Confirm subsidiary/division or duplicate.' };
  }
  if (batchSeen.emails.has(lead.normalized_email) || batchSeen.companyKeys.has(lead.company_domain_key)) {
    return { destination: 'REVIEW_NEEDED', category: 'DUPLICATE', reason_code: 'DUPLICATE_IN_BATCH',
      reason_detail: 'Already accepted earlier in this batch.', suggested_action: 'Retain earliest submission.' };
  }
  return { destination: 'CLEAN_LEADS', category: 'NEW', reason_code: 'OK', reason_detail: 'Unique and validated.', suggested_action: 'Ready for scoring.' };
}

// --- 3. Deterministic Revenue-Fit Scoring (Non-Sales, 0-100) ---
function scoreLeadFit(lead) {
  const weights = { training_sponsor: 35, college_partner: 30, edtech: 30, saas: 28, msme: 26, agency: 22, startup: 20, community: 20, other: 8 };
  const orgScore = Object.prototype.hasOwnProperty.call(weights, lead.org_type) ? weights[lead.org_type] : 8;
  const n = lead.team_size_num;
  const sizeScore = n >= 200 ? 25 : n >= 100 ? 22 : n >= 40 ? 18 : n >= 15 ? 14 : n >= 5 ? 9 : n > 0 ? 5 : 4;
  const rText = (lead.automation_readiness_raw || '').toLowerCase();
  let readyScore = (rText === 'high' || rText === '5' || rText === '4') ? 24 : (rText === 'medium' || rText === '3') ? 16 : (rText === 'low' || rText === '1' || rText === '2') ? 6 : 8;
  if (/api|webhook|zapier|make|n8n|apps script|spreadsheet|manual|crm|automation|funnel|workflow|bootcamp|sponsor|cohort/.test((lead.use_case_notes || '').toLowerCase())) {
    readyScore = Math.min(30, readyScore + 6);
  }
  const qualScore = (lead.contact_name ? 2 : 0) + (lead.email_valid && !lead.email_is_freemail ? 4 : lead.email_valid ? 1 : 0) + (lead.root_domain ? 2 : 0) + (lead.use_case_notes ? 2 : 0);
  const totalScore = Math.max(0, Math.min(100, orgScore + sizeScore + readyScore + qualScore));

  let tier = 'Low_Fit_Archive';
  if (lead.org_type === 'training_sponsor' && totalScore >= 70) tier = 'Workshop_Sponsor';
  else if (['college_partner','edtech','community'].indexOf(lead.org_type) !== -1 && totalScore >= 55) tier = 'Partner_Referral';
  else if (['saas','msme','agency','startup'].indexOf(lead.org_type) !== -1 && totalScore >= 58) tier = 'Workflow_Audit';
  else if (totalScore >= 38) tier = 'Nurture_Queue';

  return { totalScore, tier, scoringVersion: APP_CONFIG.SCORING_VERSION, breakdown: { org_type: orgScore, team_size: sizeScore, automation_readiness: readyScore, data_quality: qualScore, max_possible: 100 } };
}

// --- 4. Resilience, Quota Guards & Retry/Backoff ---
function checkAndIncrementDailyQuota_(bucket, propKey, fallbackCap) {
  const props = PropertiesService.getScriptProperties(), key = 'QUOTA_' + bucket + '_' + getTodayDateKey_();
  const limit = parsePositiveInt_(props.getProperty(propKey), fallbackCap);
  const cur = parsePositiveInt_(props.getProperty(key), 0);
  if (cur >= limit) return { allowed: false, used: cur, limit };
  props.setProperty(key, String(cur + 1));
  return { allowed: true, used: cur + 1, limit };
}

function fetchWithExponentialBackoff_(url, fetchOptions, maxRetries) {
  const limit = typeof maxRetries === 'number' ? maxRetries : APP_CONFIG.QUOTAS.MAX_RETRIES;
  const opts = Object.assign({ muteHttpExceptions: true }, fetchOptions || {});
  let attempt = 0, lastStatus = 0, lastBody = '', lastErr = '';
  while (attempt <= limit) {
    const fq = checkAndIncrementDailyQuota_('FETCHES', APP_CONFIG.PROP_KEYS.MAX_DAILY_FETCHES, APP_CONFIG.QUOTAS.DEFAULT_MAX_DAILY_FETCHES);
    if (!fq.allowed) return { ok: false, statusCode: 0, body: '', attempts: attempt, retries: Math.max(0, attempt - 1), error: 'DAILY_FETCH_QUOTA_EXCEEDED' };
    attempt += 1;
    try {
      const res = UrlFetchApp.fetch(url, opts);
      lastStatus = res.getResponseCode(); lastBody = res.getContentText() || '';
      if (lastStatus >= 200 && lastStatus < 300) return { ok: true, statusCode: lastStatus, body: lastBody, attempts: attempt, retries: attempt - 1, error: '' };
      if (lastStatus !== 429 && lastStatus < 500) return { ok: false, statusCode: lastStatus, body: lastBody, attempts: attempt, retries: attempt - 1, error: 'NON_RETRYABLE_HTTP_' + lastStatus };
      lastErr = 'HTTP_' + lastStatus;
      if (attempt <= limit) {
        const hdr = res.getHeaders ? res.getHeaders() : {};
        Utilities.sleep(computeBackoffDelayMs_(attempt, hdr['Retry-After'] || hdr['retry-after']));
      }
    } catch (err) {
      lastErr = err && err.message ? err.message : String(err);
      if (attempt <= limit) Utilities.sleep(computeBackoffDelayMs_(attempt, null));
    }
  }
  return { ok: false, statusCode: lastStatus, body: lastBody, attempts: attempt, retries: Math.max(0, attempt - 1), error: 'MAX_RETRIES_EXHAUSTED: ' + lastErr };
}

function computeBackoffDelayMs_(attempt, retryAfter) {
  if (retryAfter !== null && retryAfter !== undefined) {
    const sec = parseFloat(String(retryAfter));
    if (!isNaN(sec) && sec > 0) return Math.min(APP_CONFIG.QUOTAS.MAX_BACKOFF_MS, Math.round(sec * 1000));
  }
  return Math.min(APP_CONFIG.QUOTAS.MAX_BACKOFF_MS, APP_CONFIG.QUOTAS.BASE_BACKOFF_MS * Math.pow(2, attempt - 1) + Math.floor(Math.random() * 250));
}

function enrichLeadSafe_(lead, opts) {
  const clone = Object.assign({}, lead, { warnings: lead.warnings.slice() });
  if (!opts || !opts.enableExternal) return { lead: clone, status: 'LOCAL_DRY_RUN_ONLY', externalCalls: 0, retries: 0, errorCount: 0, warning: '' };
  const p = PropertiesService.getScriptProperties();
  const apiUrl = p.getProperty(APP_CONFIG.PROP_KEYS.ENRICHMENT_API_URL), apiKey = p.getProperty(APP_CONFIG.PROP_KEYS.ENRICHMENT_API_KEY);
  if (!apiUrl || !apiKey) return { lead: clone, status: 'SKIPPED_NO_API_CONFIG', externalCalls: 0, retries: 0, errorCount: 0, warning: 'ENRICHMENT_NOT_CONFIGURED' };
  if (!clone.root_domain) return { lead: clone, status: 'SKIPPED_NO_DOMAIN', externalCalls: 0, retries: 0, errorCount: 0, warning: '' };
  const res = fetchWithExponentialBackoff_(apiUrl + (apiUrl.indexOf('?') === -1 ? '?' : '&') + 'domain=' + encodeURIComponent(clone.root_domain), {
    method: 'get', headers: { Authorization: 'Bearer ' + apiKey, Accept: 'application/json' },
  });
  if (!res.ok) return { lead: clone, status: 'ENRICHMENT_FALLBACK_LOCAL', externalCalls: res.attempts, retries: res.retries, errorCount: 1, warning: 'ENRICHMENT_FAILED:' + res.error };
  try {
    const body = JSON.parse(res.body);
    if (!clone.team_size_num && body.employee_count) clone.team_size_num = parseTeamSize(body.employee_count);
    if (clone.org_type === 'other' && body.industry) clone.org_type = normalizeOrgType(body.industry);
    return { lead: clone, status: 'ENRICHED_EXTERNAL', externalCalls: res.attempts, retries: res.retries, errorCount: 0, warning: '' };
  } catch (e) {
    return { lead: clone, status: 'ENRICHMENT_BAD_JSON', externalCalls: res.attempts, retries: res.retries, errorCount: 1, warning: 'ENRICHMENT_PARSE_ERROR' };
  }
}

function notifyWebhookSafe_(payload) {
  const p = PropertiesService.getScriptProperties(), url = p.getProperty(APP_CONFIG.PROP_KEYS.WEBHOOK_URL);
  if (!url) return { externalCalls: 0, retries: 0, errorCount: 0 };
  const headers = { 'Content-Type': 'application/json' }, tok = p.getProperty(APP_CONFIG.PROP_KEYS.WEBHOOK_AUTH_TOKEN);
  if (tok) headers.Authorization = 'Bearer ' + tok;
  const res = fetchWithExponentialBackoff_(url, { method: 'post', contentType: 'application/json', headers, payload: JSON.stringify(payload) });
  return { externalCalls: res.attempts, retries: res.retries, errorCount: res.ok ? 0 : 1 };
}

// --- 5. PII-Free Verification Funnel Mapping ---
function buildVerificationFunnelRecord_(lead, score, runDate, salt) {
  const dateStr = Utilities.formatDate(runDate, APP_CONFIG.TIMEZONE, 'yyyy-MM-dd');
  const pTok = 'PTR-' + sha256Hex_(salt + '|' + lead.company_domain_key).slice(0, 12).toUpperCase();
  const eId = 'FNL-' + dateStr.replace(/-/g, '') + '-' + sha256Hex_(salt + '|' + lead.company_domain_key + '|' + lead.source_lead_id + '|' + dateStr).slice(0, 10).toUpperCase();
  const band = score.totalScore >= 80 ? 'HIGH_80_100' : score.totalScore >= 60 ? 'STRONG_60_79' : score.totalScore >= 38 ? 'MID_38_59' : 'LOW_0_37';
  const trackMap = { Workshop_Sponsor: 'SPONSOR_LAB_TRACK', Partner_Referral: 'PARTNER_COHORT_REFERRAL', Workflow_Audit: 'B2B_WORKFLOW_AUDIT', Nurture_Queue: 'ECOSYSTEM_NEWSLETTER', Low_Fit_Archive: 'UNASSIGNED' };
  return {
    funnel_event_id: eId, partner_ref_token: pTok, program_track: trackMap[score.tier] || 'UNASSIGNED',
    org_category: lead.org_type, tier: score.tier, fit_score_band: band, source_channel: lead.source_channel,
    certificate_schema_version: 'cert-v1.0-decoupled', pii_redacted: true, event_date: dateStr,
    verification_portal_ref: 'DECOUPLED_TOKEN_ONLY_NOT_IN_CERTIFICATES_JSON',
  };
}

function assertNoPublicPii_(rec) {
  const keys = Object.keys(rec || {});
  for (let i = 0; i < keys.length; i++) {
    const k = keys[i];
    if (APP_CONFIG.FORBIDDEN_PUBLIC_PII_KEYS.indexOf(k) !== -1) throw new Error('PII_BOUNDARY_VIOLATION: Forbidden key "' + k + '"');
    if (/@[a-z0-9.-]+\.[a-z]{2,}/i.test(String(rec[k] === undefined ? '' : rec[k]))) throw new Error('PII_BOUNDARY_VIOLATION: Email-like value in "' + k + '"');
  }
}

// --- 6. Test Workbook Setup (20 Synthetic Rows + 4 Master + 5 Pitch Templates) ---
function setupTestWorkbook() {
  const ss = getTargetSpreadsheet_(), C = APP_CONFIG;
  const master = [
    ['M-1001','Ananya Deshmukh','ananya.deshmukh@vidyasetu.ac.in','VidyaSetu Institute of Technology','vidyasetu.ac.in','vidyasetu.ac.in::vidyasetu-institute-of-technology','college_partner','Partner_Referral','ACTIVE','2026-12-01'],
    ['M-1002','Vikram Nair','vikram@flowforge.io','FlowForge SaaS Pvt Ltd','flowforge.io','flowforge.io::flowforge-saas','saas','Workflow_Audit','ACTIVE','2026-12-03'],
    ['M-1003','Rohan Kulkarni','rohan@skillbridge.co.in','SkillBridge Training Labs','skillbridge.co.in','skillbridge.co.in::skillbridge-training-labs','training_sponsor','Workshop_Sponsor','ACTIVE','2026-12-05'],
    ['M-1004','Meera Iyer','meera@cloudkriya.in','CloudKriya Systems','cloudkriya.in','cloudkriya.in::cloudkriya-systems','msme','Workflow_Audit','ACTIVE','2026-12-09'],
  ];
  const raw = [
    ['SYN-01','  priya   mehta  ','PRIYA.MEHTA@eduskillacademy.co.in ','  eduskill academy pvt ltd ','https://www.eduskillacademy.co.in/workshops?ref=b2b','training_sponsor','120','High','partner_form','Quarterly AI automation bootcamps and sponsor tracks','2026-12-18'],
    ['SYN-02','dr. rajesh verma','r.verma@deccanpoly.ac.in','deccan polytechnic college','deccanpoly.ac.in','college_partner','250','Medium','campus_referral','Campus internship & faculty workshop collaboration','2026-12-18'],
    ['SYN-03','kavya s.','Kavya@MetricPulse.ai','MetricPulse ai','https://app.metricpulse.ai/pricing','saas','45','High','web_audit_req','Automating CRM lead triage via Zapier, Sheets, and webhook API','2026-12-18'],
    ['SYN-04','  arjun patel','arjun@shreeexport.in','shree export house llp','www.shreeexport.in','msme','65','Medium','event_list','Replacing manual spreadsheet dispatch logs with Apps Script','2026-12-18'],
    ['SYN-05','sneha rao','sneha.rao@brightleap.edu.in','brightleap edtech','https://brightleap.edu.in','edtech','85','High','partner_form','Co-hosted student cohort verification funnel integration','2026-12-18'],
    ['SYN-06','sidharth jain','sidharth@opspilot.org.in','OpsPilot Labs','https://opspilot.org.in','corporate_training','180','High','sponsor_inquiry','Sponsoring technical AI workflow lab for engineering teams','2026-12-19'],
    ['SYN-07','neha kapoor','neha@brightflow.co.uk','brightflow digital agency','https://brightflow.co.uk','agency','28','High','web_audit_req','Client onboarding automation with Make, n8n and API sync','2026-12-19'],
    ['SYN-08','amit sharma','amit.sharma@gmail.com','kaveri robotics llp','https://kaverirobotics.in','startup','18','Medium','inbound_form','Small team exploring automated QA reporting workflow','2026-12-19'],
    ['SYN-09','farah khan','farah@openlearn.org','OpenLearn Developer Community','https://openlearn.org','community','12','Medium','community_ref','Partner referral program for weekend AI automation clinics','2026-12-19'],
    ['SYN-10','dev r.','dev@localprintshop.in','local print shop','localprintshop.in','other','3','Low','inbound_form','General inquiry','2026-12-19'],
    ['SYN-11','tanya bose','tanya@nimbleops.tech','nimbleops','https://nimbleops.tech','startup','7','Low','inbound_form','Exploring lightweight documentation later','2026-12-19'],
    ['SYN-12','Ananya Deshmukh','  ANANYA.DESHMUKH@vidyasetu.ac.in ','VidyaSetu Institute of Technology','https://vidyasetu.ac.in','college_partner','300','High','campus_referral','Duplicate email vs Leads_Master','2026-12-19'],
    ['SYN-13','Suresh Menon','suresh.menon@flowforge.io','FlowForge SaaS Pvt Ltd','https://flowforge.io','saas','60','High','web_audit_req','Second contact matching master company+domain key','2026-12-19'],
    ['SYN-14','Meera Iyer','meera@cloudkriya.in','CloudKriya Ventures Renamed','https://cloudkriya.in','msme','50','Medium','inbound_form','Conflict: same email, different company','2026-12-19'],
    ['SYN-15','Karan Gill','karan@skillbridge.co.in','SkillBridge Enterprise Division','https://skillbridge.co.in','training_sponsor','90','High','sponsor_inquiry','Conflict: same domain, different company','2026-12-19'],
    ['SYN-16','Priya M.','priya.mehta@eduskillacademy.co.in','EduSkill Academy Pvt Ltd','https://eduskillacademy.co.in','training_sponsor','120','High','partner_form','In-batch duplicate of SYN-01','2026-12-19'],
    ['SYN-17','ravi kumar','ravi.k99@yahoo.com','Freelance AI Consultant','','other','1','Medium','inbound_form','Free-mail with no corporate website','2026-12-19'],
    ['SYN-18','pooja nair','pooja.nair@@broken-domain','Vertex Analytics','https://vertexanalytics.in','saas','40','High','web_audit_req','Malformed email edge case','2026-12-19'],
    ['SYN-19','manish gupta','','NovaStack Solutions','https://novastack.io','saas','35','Medium','inbound_form','Missing email field edge case','2026-12-19'],
    ['SYN-20','deepa reddy','deepa@reddyconsulting.in','   ','https://reddyconsulting.in','agency','15','Medium','inbound_form','Missing company name edge case','2026-12-19'],
  ];
  const tpl = [
    ['TPL-01','Workflow_Audit','B2B SaaS (15-100 employees)','Eliminate manual spreadsheet-to-CRM copy/paste with auditable Apps Script + webhook pipelines.','1-page Workflow Audit + Sample Sheet','Template copy only; no cold-calling.'],
    ['TPL-02','Workflow_Audit','MSME / Export Operations','Replace error-prone dispatch trackers with idempotent, quota-safe Google Sheets automation.','Readiness Checklist + Retry Blueprint','Template copy only; synthetic demo data.'],
    ['TPL-03','Workshop_Sponsor','Corporate Training / Bootcamps','Co-deliver hands-on AI workflow labs teaching LockService, backoff, and quota logging.','2-Hour Lab Outline + Sponsor Spec','Educational brief only; zero commission targets.'],
    ['TPL-04','Partner_Referral','Colleges & EdTech Cohorts','Provide engineering cohorts reproducible virtual internship projects with PII-free verification.','Partner Guide + Boundary Schema','Zero PII shared across boundaries.'],
    ['TPL-05','Partner_Referral','Developer Communities / NGOs','Host open-source automation clinics built around a test-covered workflow.gs starter repo.','Repo Starter Kit + Facilitation Notes','Community collaboration; zero fee.'],
  ];
  resetAndPopulateSheet_(ss, C.SHEETS.LEADS_MASTER, C.HEADERS.LEADS_MASTER, master);
  resetAndPopulateSheet_(ss, C.SHEETS.RAW_SAMPLE, C.HEADERS.RAW_SAMPLE, raw);
  resetAndPopulateSheet_(ss, C.SHEETS.OUTREACH_TEMPLATE, C.HEADERS.OUTREACH_TEMPLATE, tpl);
  ensureSheetWithHeaders_(ss, C.SHEETS.CLEAN_LEADS, C.HEADERS.CLEAN_LEADS);
  ensureSheetWithHeaders_(ss, C.SHEETS.REVIEW_NEEDED, C.HEADERS.REVIEW_NEEDED);
  ensureSheetWithHeaders_(ss, C.SHEETS.FUNNEL_PREVIEW, C.HEADERS.FUNNEL_PREVIEW);
  ensureSheetWithHeaders_(ss, C.SHEETS.RUN_LOGS, C.HEADERS.RUN_LOGS);
  return { rawSampleRows: raw.length, masterRows: master.length, pitchTemplateRows: tpl.length };
}

// --- Sheet & Crypto Helpers ---
function getTargetSpreadsheet_() {
  const active = SpreadsheetApp.getActiveSpreadsheet();
  if (active) return active;
  const id = PropertiesService.getScriptProperties().getProperty(APP_CONFIG.PROP_KEYS.SPREADSHEET_ID);
  if (!id) throw new Error('No bound spreadsheet and SPREADSHEET_ID Script Property not set.');
  return SpreadsheetApp.openById(id);
}
function requireSheet_(ss, name) {
  const sh = ss.getSheetByName(name);
  if (!sh) throw new Error('Sheet "' + name + '" not found. Run setupTestWorkbook() first.');
  return sh;
}
function ensureSheetWithHeaders_(ss, name, headers) {
  let sh = ss.getSheetByName(name);
  if (!sh) sh = ss.insertSheet(name);
  if (sh.getLastRow() === 0) { sh.getRange(1, 1, 1, headers.length).setValues([headers]); sh.setFrozenRows(1); styleHeader_(sh, headers.length); }
  return sh;
}
function resetAndPopulateSheet_(ss, name, headers, rows) {
  const sh = ensureSheetWithHeaders_(ss, name, headers);
  sh.clearContents(); sh.getRange(1, 1, 1, headers.length).setValues([headers]);
  if (rows && rows.length) sh.getRange(2, 1, rows.length, headers.length).setValues(rows);
  sh.setFrozenRows(1); styleHeader_(sh, headers.length);
  return sh;
}
function writeRowsToSheet_(sh, headers, rows, overwrite) {
  if (overwrite) {
    sh.clearContents(); sh.getRange(1, 1, 1, headers.length).setValues([headers]);
    if (rows.length) sh.getRange(2, 1, rows.length, headers.length).setValues(rows);
    sh.setFrozenRows(1); styleHeader_(sh, headers.length);
    return;
  }
  if (rows.length) sh.getRange(Math.max(2, sh.getLastRow() + 1), 1, rows.length, headers.length).setValues(rows);
}
function styleHeader_(sh, cols) {
  try { sh.getRange(1, 1, 1, cols).setFontWeight('bold').setBackground('#1F3A5F').setFontColor('#FFFFFF'); } catch (e) {}
}
function readSheetAsObjects_(sh, fallback) {
  const lr = sh.getLastRow(), lc = sh.getLastColumn();
  if (lr < 2 || lc < 1) return [];
  const vals = sh.getRange(1, 1, lr, lc).getValues();
  const hdrs = vals[0].map(function (h, i) { return normalizeWhitespace(h).toLowerCase() || (fallback && fallback[i]) || ('col_' + i); });
  const out = [];
  for (let r = 1; r < vals.length; r++) {
    if (!vals[r].some(function (v) { return v !== '' && v !== null && v !== undefined; })) continue;
    const obj = {};
    for (let c = 0; c < hdrs.length; c++) obj[hdrs[c]] = vals[r][c];
    out.push(obj);
  }
  return out;
}
function safeAppendRunLog_(ss, stats) {
  try {
    const sh = ensureSheetWithHeaders_(ss, APP_CONFIG.SHEETS.RUN_LOGS, APP_CONFIG.HEADERS.RUN_LOGS);
    sh.appendRow(APP_CONFIG.HEADERS.RUN_LOGS.map(function (c) { return stats[c] !== undefined ? stats[c] : ''; }));
  } catch (err) { Logger.log('Run_Logs write failed: ' + err.message); }
}
function getOrWarnFunnelSalt_() {
  const s = PropertiesService.getScriptProperties().getProperty(APP_CONFIG.PROP_KEYS.FUNNEL_HASH_SALT);
  return s && s.length >= 16 ? s : '3svk-synthetic-dryrun-salt-do-not-use-in-prod';
}
function sha256Hex_(text) {
  return Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, String(text), Utilities.Charset.UTF_8)
    .map(function (b) { const h = (b < 0 ? b + 256 : b).toString(16); return h.length === 1 ? '0' + h : h; }).join('');
}
function getTodayDateKey_() { return Utilities.formatDate(new Date(), APP_CONFIG.TIMEZONE, 'yyyy-MM-dd'); }
function formatTimestamp_(d) { return Utilities.formatDate(d, APP_CONFIG.TIMEZONE, "yyyy-MM-dd'T'HH:mm:ssXXX"); }
function generateRunId_(d) { return 'RUN-' + Utilities.formatDate(d, APP_CONFIG.TIMEZONE, 'yyyyMMdd-HHmmss') + '-' + Math.floor(1000 + Math.random() * 9000); }
function parsePositiveInt_(raw, fb) { const n = parseInt(String(raw), 10); return isNaN(n) || n < 0 ? fb : n; }
