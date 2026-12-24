'use strict';

/**
 * Local verification harness for workflow.gs using Node.js vm + faithful mocks
 * of Google Apps Script services (SpreadsheetApp, PropertiesService,
 * LockService, UrlFetchApp, Utilities, Logger).
 *
 * Usage: node tests/run_local_test.js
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
      const rowIdx = this.startRow - 1 + r;
      const srcRow = this.sheet.grid[rowIdx] || [];
      const row = [];
      for (let c = 0; c < this.numCols; c++) {
        const colIdx = this.startCol - 1 + c;
        row.push(colIdx < srcRow.length ? srcRow[colIdx] : '');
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
        const colIdx = this.startCol - 1 + c;
        this.sheet.grid[rowIdx][colIdx] = values[r][c];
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
      const row = this.grid[r];
      if (row && row.some((v) => v !== '' && v !== null && v !== undefined)) {
        return r + 1;
      }
    }
    return 0;
  }
  getLastColumn() {
    let max = 0;
    for (const row of this.grid) {
      if (row && row.length > max) max = row.length;
    }
    return max;
  }
  getRange(row, col, numRows = 1, numCols = 1) {
    return new MockRange(this, row, col, numRows, numCols);
  }
  appendRow(rowArr) {
    this.grid.push(rowArr.slice());
    return this;
  }
  clearContents() {
    this.grid = [];
    return this;
  }
  setFrozenRows(n) {
    this.frozenRows = n;
    return this;
  }
}

class MockSpreadsheet {
  constructor() {
    this.sheets = new Map();
  }
  getSheetByName(name) {
    return this.sheets.get(name) || null;
  }
  insertSheet(name) {
    const s = new MockSheet(name);
    this.sheets.set(name, s);
    return s;
  }
}

function createGasContext(options = {}) {
  const spreadsheet = new MockSpreadsheet();
  const propsStore = new Map(Object.entries(options.initialProps || {}));
  const logs = [];
  const sleeps = [];
  let lockHeld = false;
  let forceLockBusy = Boolean(options.forceLockBusy);
  let fetchHandler = options.fetchHandler || (() => {
    throw new Error('Unexpected UrlFetchApp.fetch call');
  });

  const sandbox = {
    console,
    Math,
    Date,
    Object,
    Array,
    String,
    Number,
    Boolean,
    RegExp,
    JSON,
    Map,
    Set,
    Error,
    parseInt,
    parseFloat,
    isNaN,
    encodeURIComponent,
    SpreadsheetApp: {
      getActiveSpreadsheet: () => spreadsheet,
      openById: () => spreadsheet,
      getUi: () => { throw new Error('No UI context in test harness'); },
    },
    PropertiesService: {
      getScriptProperties: () => ({
        getProperty: (k) => (propsStore.has(k) ? propsStore.get(k) : null),
        setProperty: (k, v) => { propsStore.set(k, String(v)); },
        deleteProperty: (k) => { propsStore.delete(k); },
      }),
    },
    LockService: {
      getScriptLock: () => ({
        tryLock: () => {
          if (forceLockBusy) return false;
          lockHeld = true;
          return true;
        },
        hasLock: () => lockHeld,
        releaseLock: () => { lockHeld = false; },
      }),
    },
    UrlFetchApp: {
      fetch: (url, opts) => fetchHandler(url, opts),
    },
    Utilities: {
      DigestAlgorithm: { SHA_256: 'SHA_256' },
      Charset: { UTF_8: 'UTF_8' },
      computeDigest: (_algo, input) => {
        const buf = crypto.createHash('sha256').update(String(input), 'utf8').digest();
        return Array.from(buf, (b) => (b > 127 ? b - 256 : b));
      },
      formatDate: (dateObj, _tz, pattern) => {
        // Shift UTC -> IST (+05:30) for accurate Asia/Kolkata formatting
        const shifted = new Date(dateObj.getTime() + 5.5 * 60 * 60 * 1000);
        const yyyy = String(shifted.getUTCFullYear());
        const MM = String(shifted.getUTCMonth() + 1).padStart(2, '0');
        const dd = String(shifted.getUTCDate()).padStart(2, '0');
        const HH = String(shifted.getUTCHours()).padStart(2, '0');
        const mm = String(shifted.getUTCMinutes()).padStart(2, '0');
        const ss = String(shifted.getUTCSeconds()).padStart(2, '0');
        if (pattern === 'yyyy-MM-dd') return `${yyyy}-${MM}-${dd}`;
        if (pattern === 'yyyyMMdd-HHmmss') return `${yyyy}${MM}${dd}-${HH}${mm}${ss}`;
        return `${yyyy}-${MM}-${dd}T${HH}:${mm}:${ss}+05:30`;
      },
      sleep: (ms) => { sleeps.push(ms); },
    },
    Logger: {
      log: (msg) => { logs.push(String(msg)); },
    },
  };

  const targetFile = process.argv[2] || 'workflow.gs';
  const gsPath = path.join(__dirname, '..', targetFile);
  const code = fs.readFileSync(gsPath, 'utf8');
  const context = vm.createContext(sandbox);
  vm.runInContext(code, context, { filename: targetFile });

  return {
    ctx: context,
    spreadsheet,
    propsStore,
    logs,
    sleeps,
    setForceLockBusy: (v) => { forceLockBusy = v; },
    setFetchHandler: (fn) => { fetchHandler = fn; },
    isLockHeld: () => lockHeld,
  };
}

function sheetToObjects(sheet) {
  const rows = sheet.grid;
  if (!rows || rows.length < 2) return [];
  const headers = rows[0];
  return rows.slice(1).map((r) => {
    const obj = {};
    headers.forEach((h, i) => { obj[h] = r[i]; });
    return obj;
  });
}

function runSuite() {
  let passed = 0;
  function test(name, fn) {
    fn();
    passed += 1;
    console.log(`PASS: ${name}`);
  }

  // Test 1: Normalization & multi-part TLD root domain extraction
  test('Data hygiene, smart casing, email validation, and multi-part TLDs', () => {
    const { ctx } = createGasContext();
    assert.strictEqual(ctx.normalizeWhitespace('  hello   world \t '), 'hello world');
    assert.strictEqual(ctx.toSmartTitleCase('eduskill ai saas pvt ltd'), 'Eduskill AI SaaS Pvt Ltd');
    assert.strictEqual(ctx.toSmartTitleCase('MetricPulse ai'), 'MetricPulse AI');
    assert.strictEqual(ctx.toSmartTitleCase('OpsPilot Labs'), 'OpsPilot Labs');
    assert.strictEqual(ctx.toSmartTitleCase('dr. rajesh verma'), 'Dr. Rajesh Verma');
    assert.strictEqual(ctx.extractRootDomain('https://www.eduskillacademy.co.in/workshops?ref=b2b'), 'eduskillacademy.co.in');
    assert.strictEqual(ctx.extractRootDomain('r.verma@deccanpoly.ac.in'), 'deccanpoly.ac.in');
    assert.strictEqual(ctx.extractRootDomain('https://app.metricpulse.ai/pricing'), 'metricpulse.ai');
    assert.strictEqual(ctx.extractRootDomain('https://brightflow.co.uk'), 'brightflow.co.uk');

    const badEmail = ctx.normalizeEmail('pooja.nair@@broken-domain');
    assert.strictEqual(badEmail.valid, false);
    assert.strictEqual(badEmail.reason, 'INVALID_EMAIL');

    const freeEmail = ctx.normalizeEmail('  AMIT.Sharma@gmail.com ');
    assert.strictEqual(freeEmail.valid, true);
    assert.strictEqual(freeEmail.email, 'amit.sharma@gmail.com');
    assert.strictEqual(freeEmail.isFreeMail, true);
    assert.strictEqual(freeEmail.domain, 'gmail.com');

    assert.strictEqual(
      ctx.buildCompanyDomainKey('EduSkill Academy Pvt Ltd', 'https://www.eduskillacademy.co.in'),
      'eduskillacademy.co.in::eduskill-academy'
    );
  });

  // Test 2: Full end-to-end runTestPipeline() against 20 synthetic rows
  let e2eSummary;
  let e2eClean;
  let e2eReview;
  let e2eFunnel;
  test('Full runTestPipeline() routes 20 synthetic rows accurately', () => {
    const env = createGasContext();
    e2eSummary = env.ctx.runTestPipeline();

    assert.strictEqual(e2eSummary.status, 'SUCCESS');
    assert.strictEqual(e2eSummary.rows_read, 20);
    assert.strictEqual(e2eSummary.clean_added, 11);
    assert.strictEqual(e2eSummary.review_routed, 9);
    assert.strictEqual(e2eSummary.duplicates_skipped, 3); // SYN-12, SYN-13, SYN-16
    assert.strictEqual(e2eSummary.conflicts_flagged, 2);  // SYN-14, SYN-15
    assert.strictEqual(e2eSummary.invalid_or_incomplete, 4); // SYN-17, SYN-18, SYN-19, SYN-20
    assert.strictEqual(env.isLockHeld(), false, 'Lock must be released in finally');

    e2eClean = sheetToObjects(env.spreadsheet.getSheetByName('Clean_Leads'));
    e2eReview = sheetToObjects(env.spreadsheet.getSheetByName('Review_Needed'));
    e2eFunnel = sheetToObjects(env.spreadsheet.getSheetByName('Funnel_Mapping_Preview'));
    const runLogs = sheetToObjects(env.spreadsheet.getSheetByName('Run_Logs'));

    assert.strictEqual(e2eClean.length, 11);
    assert.strictEqual(e2eReview.length, 9);
    assert.strictEqual(e2eFunnel.length, 11);
    assert.strictEqual(runLogs.length, 1);

    // Verify Outreach_Pitch_Template has 5 rows
    const pitchRows = sheetToObjects(env.spreadsheet.getSheetByName('Outreach_Pitch_Template'));
    assert.strictEqual(pitchRows.length, 5);

    // Verify specific reason codes
    const byId = Object.fromEntries(e2eReview.map((r) => [r.source_lead_id, r.reason_code]));
    assert.strictEqual(byId['SYN-12'], 'DUPLICATE_EMAIL_MASTER');
    assert.strictEqual(byId['SYN-13'], 'DUPLICATE_COMPANY_KEY_MASTER');
    assert.strictEqual(byId['SYN-14'], 'EMAIL_COMPANY_CONFLICT');
    assert.strictEqual(byId['SYN-15'], 'DOMAIN_CONFLICT_REVIEW');
    assert.strictEqual(byId['SYN-16'], 'DUPLICATE_IN_BATCH');
    assert.strictEqual(byId['SYN-17'], 'FREEMAIL_NO_CORP_DOMAIN');
    assert.strictEqual(byId['SYN-18'], 'INVALID_EMAIL');
    assert.strictEqual(byId['SYN-19'], 'MISSING_EMAIL');
    assert.strictEqual(byId['SYN-20'], 'MISSING_COMPANY');

    // Verify deterministic scoring bounds & expected tiers
    const tiers = new Set();
    for (const row of e2eClean) {
      assert.ok(row.fit_score >= 0 && row.fit_score <= 100, `Score out of bounds: ${row.fit_score}`);
      tiers.add(row.tier);
    }
    assert.ok(tiers.has('Workshop_Sponsor'));
    assert.ok(tiers.has('Partner_Referral'));
    assert.ok(tiers.has('Workflow_Audit'));
    assert.ok(tiers.has('Low_Fit_Archive'));

    // Verify free-mail with corp website (SYN-08) is accepted with explicit warning
    const syn08 = e2eClean.find((r) => r.source_lead_id === 'SYN-08');
    assert.ok(syn08, 'SYN-08 should route to Clean_Leads');
    assert.strictEqual(syn08.email_is_freemail, true);
    assert.strictEqual(syn08.root_domain, 'kaverirobotics.in');
    assert.ok(syn08.warnings.includes('FREEMAIL_WITH_CORP_SITE'));

    // Verify zero PII in Funnel_Mapping_Preview
    for (const f of e2eFunnel) {
      assert.strictEqual(f.pii_redacted, true);
      assert.match(f.partner_ref_token, /^PTR-[A-F0-9]{12}$/);
      assert.match(f.funnel_event_id, /^FNL-\d{8}-[A-F0-9]{10}$/);
      const serialized = JSON.stringify(f);
      assert.ok(!/@/.test(serialized), 'No email allowed in funnel preview');
      assert.ok(!/priya|rajesh|kavya|arjun|sneha/i.test(serialized), 'No contact names allowed in funnel preview');
    }
  });

  // Test 3: Exponential backoff (429 + Retry-After, 503 recovery, and non-retryable 404)
  test('Exponential backoff retries 429/503 and stops immediately on 404', () => {
    let calls = 0;
    const env = createGasContext({
      fetchHandler: () => {
        calls += 1;
        if (calls === 1) {
          return {
            getResponseCode: () => 429,
            getContentText: () => 'rate limited',
            getHeaders: () => ({ 'Retry-After': '1' }),
          };
        }
        if (calls === 2) {
          return {
            getResponseCode: () => 503,
            getContentText: () => 'service unavailable',
            getHeaders: () => ({}),
          };
        }
        return {
          getResponseCode: () => 200,
          getContentText: () => JSON.stringify({ employee_count: 150 }),
          getHeaders: () => ({}),
        };
      },
    });

    const okRes = env.ctx.fetchWithExponentialBackoff_('https://example.invalid/api', { method: 'get' }, 3);
    assert.strictEqual(okRes.ok, true);
    assert.strictEqual(okRes.attempts, 3);
    assert.strictEqual(okRes.retries, 2);
    assert.strictEqual(env.sleeps.length, 2);
    assert.strictEqual(env.sleeps[0], 1000, 'Retry-After: 1 should sleep 1000ms');

    // Non-retryable 404
    let fourOhFourCalls = 0;
    env.setFetchHandler(() => {
      fourOhFourCalls += 1;
      return {
        getResponseCode: () => 404,
        getContentText: () => 'not found',
        getHeaders: () => ({}),
      };
    });
    const nfRes = env.ctx.fetchWithExponentialBackoff_('https://example.invalid/missing', { method: 'get' }, 3);
    assert.strictEqual(nfRes.ok, false);
    assert.strictEqual(fourOhFourCalls, 1, '404 must not retry');
    assert.strictEqual(nfRes.error, 'NON_RETRYABLE_HTTP_404');
  });

  // Test 4: Quota exceeded fails gracefully
  test('Daily quota cap stops run gracefully without crashing', () => {
    const env = createGasContext({ initialProps: { MAX_DAILY_RUNS: '1' } });
    const first = env.ctx.runTestPipeline();
    assert.strictEqual(first.status, 'SUCCESS');
    const second = env.ctx.runTestPipeline();
    assert.strictEqual(second.status, 'QUOTA_EXCEEDED');
    assert.strictEqual(second.rows_read, 0);
  });

  // Test 5: Lock contention fails gracefully
  test('LockService contention skips run cleanly with LOCK_BUSY status', () => {
    const env = createGasContext({ forceLockBusy: true });
    const res = env.ctx.runTestPipeline();
    assert.strictEqual(res.status, 'LOCK_BUSY');
    assert.strictEqual(env.isLockHeld(), false);
  });

  // Test 6: PII boundary assertion throws if email/PII sneaks in
  test('assertNoPublicPii_ rejects forbidden keys and email-like strings', () => {
    const { ctx } = createGasContext();
    assert.throws(() => ctx.assertNoPublicPii_({ email: 'a@b.com' }), /PII_BOUNDARY_VIOLATION/);
    assert.throws(() => ctx.assertNoPublicPii_({ note: 'reach test@example.org' }), /PII_BOUNDARY_VIOLATION/);
    assert.doesNotThrow(() => ctx.assertNoPublicPii_({ partner_ref_token: 'PTR-123456ABCDEF' }));
  });

  console.log(`\nAll ${passed} test suites PASSED.`);
  console.log('\n=== Sample Clean_Leads Summary ===');
  for (const row of e2eClean) {
    console.log(
      `  ${row.source_lead_id} | score=${String(row.fit_score).padStart(2, ' ')} | ${row.tier.padEnd(16)} | ${row.company_name} (${row.root_domain}) | ${row.partner_ref_token}`
    );
  }
  console.log('\n=== Sample Review_Needed Routing ===');
  for (const row of e2eReview) {
    console.log(`  ${row.source_lead_id} | ${row.reason_code.padEnd(28)} | ${row.raw_company_name || '(blank)'}`);
  }
}

runSuite();
