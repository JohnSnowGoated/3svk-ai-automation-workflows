'use strict';

/**
 * Local verification harness for outreach_workflow_engine.gs (Week 2: TSK-FACFFF7F).
 * Mocks SpreadsheetApp, PropertiesService, LockService, MailApp, ContentService,
 * ScriptApp, Utilities, and Logger.
 *
 * Usage: node tests/run_week2_test.js
 */

const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

class MockRange {
  constructor(sheet, startRow, startCol, numRows, numCols) {
    this.sheet = sheet;
    this.startRow = startRow;
    this.startCol = startCol;
    this.numRows = numRows;
    this.numCols = numCols;
  }
  getValues() {
    const out = [];
    for (let r = 0; r < this.numRows; r++) {
      const src = this.sheet.grid[this.startRow - 1 + r] || [];
      const row = [];
      for (let c = 0; c < this.numCols; c++) {
        const idx = this.startCol - 1 + c;
        row.push(idx < src.length ? src[idx] : '');
      }
      out.push(row);
    }
    return out;
  }
  setValues(values) {
    for (let r = 0; r < values.length; r++) {
      const rowIdx = this.startRow - 1 + r;
      if (!this.sheet.grid[rowIdx]) this.sheet.grid[rowIdx] = [];
      for (let c = 0; c < values[r].length; c++) {
        this.sheet.grid[rowIdx][this.startCol - 1 + c] = values[r][c];
      }
    }
    return this;
  }
  setFontWeight() { return this; }
  setBackground() { return this; }
  setFontColor() { return this; }
}

class MockSheet {
  constructor(name) {
    this.name = name;
    this.grid = [];
    this.frozenRows = 0;
  }
  getLastRow() {
    for (let r = this.grid.length - 1; r >= 0; r--) {
      if (this.grid[r] && this.grid[r].some((v) => v !== '' && v !== null && v !== undefined)) {
        return r + 1;
      }
    }
    return 0;
  }
  getLastColumn() {
    let max = 0;
    for (const row of this.grid) if (row && row.length > max) max = row.length;
    return max;
  }
  getRange(row, col, numRows = 1, numCols = 1) {
    return new MockRange(this, row, col, numRows, numCols);
  }
  appendRow(arr) { this.grid.push(arr.slice()); return this; }
  setFrozenRows(n) { this.frozenRows = n; return this; }
}

class MockSpreadsheet {
  constructor() { this.sheets = new Map(); }
  getSheetByName(name) { return this.sheets.get(name) || null; }
  insertSheet(name) { const s = new MockSheet(name); this.sheets.set(name, s); return s; }
}

function sheetToObjects(sheet) {
  if (!sheet || sheet.grid.length < 2) return [];
  const hdrs = sheet.grid[0];
  return sheet.grid.slice(1).map((r) => {
    const o = {};
    hdrs.forEach((h, i) => { o[h] = r[i]; });
    return o;
  });
}

function createEnv(options = {}) {
  const ss = new MockSpreadsheet();
  const props = new Map(Object.entries(options.props || {}));
  const sentEmails = [];
  const sleeps = [];
  let remainingQuota = options.remainingQuota !== undefined ? options.remainingQuota : 100;
  let mailFailOnce = Boolean(options.mailFailOnce);
  let lockBusy = Boolean(options.lockBusy);
  let lockHeld = false;
  const triggers = [];

  const sandbox = {
    console, Math, Date, Object, Array, String, Number, Boolean, RegExp, JSON, Map, Set, Error,
    parseInt, parseFloat, isNaN, encodeURIComponent,
    SpreadsheetApp: {
      getActiveSpreadsheet: () => ss,
      openById: () => ss,
      getUi: () => { throw new Error('No UI'); },
    },
    PropertiesService: {
      getScriptProperties: () => ({
        getProperty: (k) => (props.has(k) ? props.get(k) : null),
        setProperty: (k, v) => { props.set(k, String(v)); },
      }),
    },
    LockService: {
      getScriptLock: () => ({
        tryLock: () => { if (lockBusy) return false; lockHeld = true; return true; },
        hasLock: () => lockHeld,
        releaseLock: () => { lockHeld = false; },
      }),
    },
    MailApp: {
      getRemainingDailyQuota: () => remainingQuota,
      sendEmail: (msg) => {
        if (mailFailOnce) {
          mailFailOnce = false;
          throw new Error('Transient SMTP timeout');
        }
        remainingQuota = Math.max(0, remainingQuota - 1);
        sentEmails.push(msg);
      },
    },
    ContentService: {
      MimeType: { JSON: 'application/json' },
      createTextOutput: (txt) => ({
        content: txt,
        mimeType: null,
        setMimeType(mt) { this.mimeType = mt; return this; },
        getContent() { return this.content; },
      }),
    },
    ScriptApp: {
      getProjectTriggers: () => triggers.slice(),
      deleteTrigger: (t) => {
        const idx = triggers.indexOf(t);
        if (idx !== -1) triggers.splice(idx, 1);
      },
      newTrigger: (fn) => ({
        timeBased: () => ({
          everyHours: (h) => ({
            create: () => triggers.push({ getHandlerFunction: () => fn, everyHours: h }),
          }),
        }),
      }),
    },
    Utilities: {
      DigestAlgorithm: { SHA_256: 'SHA_256' },
      Charset: { UTF_8: 'UTF_8' },
      computeDigest: (_a, input) => {
        const buf = crypto.createHash('sha256').update(String(input), 'utf8').digest();
        return Array.from(buf, (b) => (b > 127 ? b - 256 : b));
      },
      formatDate: (d, _tz, pat) => {
        const s = new Date(d.getTime() + 5.5 * 3600000);
        const yyyy = String(s.getUTCFullYear());
        const MM = String(s.getUTCMonth() + 1).padStart(2, '0');
        const dd = String(s.getUTCDate()).padStart(2, '0');
        const HH = String(s.getUTCHours()).padStart(2, '0');
        const mm = String(s.getUTCMinutes()).padStart(2, '0');
        const ssStr = String(s.getUTCSeconds()).padStart(2, '0');
        if (pat === 'yyyy-MM-dd') return `${yyyy}-${MM}-${dd}`;
        if (pat === 'yyyyMMdd-HHmmss') return `${yyyy}${MM}${dd}-${HH}${mm}${ssStr}`;
        return `${yyyy}-${MM}-${dd}T${HH}:${mm}:${ssStr}+05:30`;
      },
      sleep: (ms) => sleeps.push(ms),
    },
    Logger: { log: () => {} },
  };

  const gsPath = path.join(__dirname, '..', 'outreach_workflow_engine.gs');
  const code = fs.readFileSync(gsPath, 'utf8');
  const ctx = vm.createContext(sandbox);
  vm.runInContext(code, ctx, { filename: 'outreach_workflow_engine.gs' });
  return {
    ctx, ss, props, sentEmails, sleeps, triggers, code,
    isLockHeld: () => lockHeld,
    setLockBusy: (v) => { lockBusy = v; },
    setQuota: (q) => { remainingQuota = q; },
  };
}

function parseResp(output) {
  assert.strictEqual(output.mimeType, 'application/json');
  return JSON.parse(output.content);
}

let passed = 0;
function test(name, fn) {
  fn();
  passed += 1;
  console.log('PASS:', name);
}

// 1. Score filtering, template rendering, DRY_RUN safety & idempotency
test('runWeek2Pipeline() queues 7 leads (>=70), renders 3 tiers, DRY_RUN sends 0 emails, rerun is idempotent', () => {
  const env = createEnv();
  const r1 = env.ctx.runWeek2Pipeline();
  assert.strictEqual(r1.status, 'SUCCESS');
  assert.strictEqual(r1.dry_run, true);
  assert.strictEqual(r1.rows_scanned, 11);
  assert.strictEqual(r1.eligible_count, 7);
  assert.strictEqual(r1.queued_count, 7);
  assert.strictEqual(r1.dispatched_count, 7);
  assert.strictEqual(r1.skipped_status, 4);
  assert.strictEqual(env.sentEmails.length, 0, 'DRY_RUN must send zero live emails');
  assert.strictEqual(env.isLockHeld(), false);

  const queue = sheetToObjects(env.ss.getSheetByName('Outreach_Queue'));
  assert.strictEqual(queue.length, 7);
  const tiers = new Set(queue.map((q) => q.tier));
  assert.deepStrictEqual([...tiers].sort(), ['Partner_Referral', 'Workflow_Audit', 'Workshop_Sponsor']);
  assert.ok(queue.every((q) => q.send_mode === 'DRY_RUN_LOGGED'));
  assert.ok(queue.every((q) => /^IDM-[A-F0-9]{16}$/.test(q.idempotency_key)));
  assert.ok(queue.every((q) => q.subject.includes('[3SVK')));

  // Second run must be completely idempotent
  const r2 = env.ctx.runWeek2Pipeline();
  assert.strictEqual(r2.status, 'SUCCESS');
  assert.strictEqual(r2.queued_count, 0);
  assert.strictEqual(r2.dispatched_count, 0);
  assert.strictEqual(r2.skipped_duplicate, 7);
  assert.strictEqual(sheetToObjects(env.ss.getSheetByName('Outreach_Queue')).length, 7);
});

// 2. Webhook ingestion doGet / doPost + auth + replay + transitions + redaction
test('doGet() and doPost(e) validate tokens, handle JSON errors, dedup replays, enforce FSM, and redact secrets', () => {
  const SECRET = 'super-secret-week2-token-12345';
  const env = createEnv({ props: { WEBHOOK_SHARED_TOKEN: SECRET } });
  env.ctx.runWeek2Pipeline();

  const health = parseResp(env.ctx.doGet());
  assert.strictEqual(health.ok, true);
  assert.strictEqual(health.task_id, 'TSK-FACFFF7F');

  // Invalid token -> 401
  const badAuth = parseResp(env.ctx.doPost({ postData: { contents: JSON.stringify({ webhook_token: 'wrong', event_id: 'E0', event_type: 'partner_reply', source_lead_id: 'SYN-01' }) } }));
  assert.strictEqual(badAuth.http_status, 401);

  // Malformed JSON -> 400
  const badJson = parseResp(env.ctx.doPost({ postData: { contents: '{not-json' } }));
  assert.strictEqual(badJson.http_status, 400);

  // Valid partner_reply -> DISPATCHED -> REPLIED
  const reply = parseResp(env.ctx.doPost({
    postData: {
      contents: JSON.stringify({
        webhook_token: SECRET,
        event_id: 'EVT-01',
        event_type: 'partner_reply',
        source_lead_id: 'SYN-01',
        email: 'priya.mehta@eduskillacademy.co.in',
      }),
    },
  }));
  assert.strictEqual(reply.http_status, 200);
  assert.strictEqual(reply.processing_result, 'UPDATED');
  assert.strictEqual(reply.new_status, 'REPLIED');

  // Replay same event_id -> DUPLICATE_IGNORED
  const replay = parseResp(env.ctx.doPost({
    postData: {
      contents: JSON.stringify({ webhook_token: SECRET, event_id: 'EVT-01', event_type: 'partner_reply', source_lead_id: 'SYN-01' }),
    },
  }));
  assert.strictEqual(replay.processing_result, 'DUPLICATE_IGNORED');

  // Invalid transition after terminal state REPLIED -> bounce ignored
  const badTrans = parseResp(env.ctx.doPost({
    postData: {
      contents: JSON.stringify({ webhook_token: SECRET, event_id: 'EVT-02', event_type: 'bounce', source_lead_id: 'SYN-01' }),
    },
  }));
  assert.strictEqual(badTrans.processing_result, 'INVALID_TRANSITION_IGNORED');

  // Query param token auth for meeting_booked (SYN-03) and bounce (SYN-04)
  const booked = parseResp(env.ctx.doPost({
    parameter: { token: SECRET },
    postData: { contents: JSON.stringify({ event_id: 'EVT-03', event_type: 'meeting_booked', source_lead_id: 'SYN-03' }) },
  }));
  assert.strictEqual(booked.new_status, 'MEETING_BOOKED');

  const bounced = parseResp(env.ctx.doPost({
    parameter: { token: SECRET },
    postData: { contents: JSON.stringify({ event_id: 'EVT-04', event_type: 'bounce', partner_ref_token: 'PTR-0C60BCA39D2C' }) },
  }));
  assert.strictEqual(bounced.new_status, 'BOUNCED');

  // Verify secret & raw email redacted from Webhook_Events
  const whRows = sheetToObjects(env.ss.getSheetByName('Webhook_Events'));
  assert.ok(whRows.length >= 4);
  for (const r of whRows) {
    assert.ok(!r.payload_summary_json.includes(SECRET), 'Webhook token must be redacted');
    assert.ok(!r.payload_summary_json.includes('priya.mehta@'), 'Email must be redacted');
  }
});

// 3. SLA Escalation (48h threshold + single digest alert)
test('checkSlaBreaches() escalates only >=48h DISPATCHED leads and sends exactly ONE digest email', () => {
  const SECRET = 'sla-test-secret-99999';
  const env = createEnv({
    props: {
      DRY_RUN: 'false',
      WEBHOOK_SHARED_TOKEN: SECRET,
      ESCALATION_ALERT_EMAIL: 'ops@example.invalid',
      SLA_HOURS: '48',
    },
    remainingQuota: 50,
    mailFailOnce: false,
  });
  // Seed dry-run first so we don't send 7 live emails during setup
  env.props.set('DRY_RUN', 'true');
  env.ctx.runWeek2Pipeline();
  env.props.set('DRY_RUN', 'false');

  // Mark SYN-01 as REPLIED so it must NOT escalate
  env.ctx.doPost({
    postData: { contents: JSON.stringify({ webhook_token: SECRET, event_id: 'E-R1', event_type: 'partner_reply', source_lead_id: 'SYN-01' }) },
  });

  // Set dispatched_at timestamps directly: SYN-02/SYN-03/SYN-04 = 50h ago; SYN-05/06/07 = 12h ago
  const now = new Date('2026-12-26T12:00:00+05:30');
  const h50Ago = new Date(now.getTime() - 50 * 3600000).toISOString();
  const h12Ago = new Date(now.getTime() - 12 * 3600000).toISOString();
  const sh = env.ss.getSheetByName('Clean_Leads');
  const hdrs = sh.grid[0];
  const idCol = hdrs.indexOf('source_lead_id');
  const dispCol = hdrs.indexOf('dispatched_at');
  for (let r = 1; r < sh.grid.length; r++) {
    const lid = sh.grid[r][idCol];
    if (['SYN-01', 'SYN-02', 'SYN-03', 'SYN-04'].includes(lid)) sh.grid[r][dispCol] = h50Ago;
    else if (['SYN-05', 'SYN-06', 'SYN-07'].includes(lid)) sh.grid[r][dispCol] = h12Ago;
  }

  const sla = env.ctx.checkSlaBreaches(now);
  assert.strictEqual(sla.status, 'SUCCESS');
  assert.strictEqual(sla.escalations_count, 3, 'Only SYN-02, SYN-03, SYN-04 should escalate');
  assert.strictEqual(env.sentEmails.length, 1, 'Must send EXACTLY ONE digest alert email');
  assert.ok(env.sentEmails[0].subject.includes('3 outreach lead(s)'));
  assert.strictEqual(sheetToObjects(env.ss.getSheetByName('Escalations')).length, 3);

  // Rerunning immediately must escalate 0 more leads
  const sla2 = env.ctx.checkSlaBreaches(now);
  assert.strictEqual(sla2.escalations_count, 0);
  assert.strictEqual(env.sentEmails.length, 1);
});

// 4. Resilience: Mail quota reserve, retry backoff, LockService, trigger installer
test('Live quota reserve, MailApp retry/backoff, LockService busy exit, and idempotent triggers', () => {
  // Low quota blocks live sends gracefully
  const envQuota = createEnv({ props: { DRY_RUN: 'false', MAIL_QUOTA_RESERVE: '10' }, remainingQuota: 5 });
  const rq = envQuota.ctx.runWeek2Pipeline();
  assert.strictEqual(rq.status, 'PARTIAL_SUCCESS');
  assert.strictEqual(rq.dispatched_count, 0);
  assert.strictEqual(envQuota.sentEmails.length, 0);
  assert.ok(sheetToObjects(envQuota.ss.getSheetByName('Outreach_Queue')).every((q) => q.send_mode === 'SKIPPED_QUOTA'));

  // Transient mail error recovers via retry/backoff
  const envRetry = createEnv({ props: { DRY_RUN: 'false', MAIL_QUOTA_RESERVE: '1' }, remainingQuota: 50, mailFailOnce: true });
  const rr = envRetry.ctx.runWeek2Pipeline();
  assert.strictEqual(rr.status, 'SUCCESS');
  assert.strictEqual(rr.dispatched_count, 7);
  assert.strictEqual(rr.retries_attempted, 1);
  assert.strictEqual(envRetry.sleeps.length, 1);
  assert.strictEqual(envRetry.sentEmails.length, 7);

  // Lock contention skips cleanly
  const envLock = createEnv({ lockBusy: true });
  const rl = envLock.ctx.runWeek2Pipeline();
  assert.strictEqual(rl.status, 'LOCK_BUSY');

  // Trigger installer is idempotent (always leaves 2 triggers)
  envRetry.ctx.installWeek2Triggers();
  assert.strictEqual(envRetry.triggers.length, 2);
  envRetry.ctx.installWeek2Triggers();
  assert.strictEqual(envRetry.triggers.length, 2);
});

// 5. Submission safety checks (pure ASCII, <45K chars, zero hardcoded secrets)
test('outreach_workflow_engine.gs is pure ASCII, under 45K chars, and contains zero hardcoded secrets', () => {
  const { code } = createEnv();
  const nonAscii = code.match(/[^\x00-\x7F]/g) || [];
  assert.strictEqual(nonAscii.length, 0, 'Must contain 0 non-ASCII chars');
  assert.ok(code.length < 45000, `Length ${code.length} exceeds 45000 budget`);
  const secrets = code.match(/(AIza[0-9A-Za-z_-]{20,}|sk-[0-9A-Za-z]{20,}|ghp_[0-9A-Za-z]{20,}|xox[baprs]-[0-9A-Za-z-]+)/g) || [];
  assert.strictEqual(secrets.length, 0, 'No real secret patterns allowed');
  console.log(`  INFO: outreach_workflow_engine.gs length=${code.length} chars, lines=${code.split('\n').length}, non-ASCII=0`);
});

console.log(`\nAll ${passed} Week 2 test suites PASSED.`);
