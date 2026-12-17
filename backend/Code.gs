/**
 * Spotify Split — Google Apps Script Backend
 *
 * Persistence: Bound Google Sheet (Settings, Months, Ledger, Payments)
 * Automation:  Reads Gmail for Mercado Pago Spotify debit emails and creates monthly charges
 * API:         CORS-friendly JSON POST endpoint for the iOS PWA frontend
 */

var TIMEZONE = 'America/Argentina/Buenos_Aires';
var MONTHS_ES = [
  'enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio',
  'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'
];

// ---------------------------------------------------------------------------
// One-time Setup & Diagnostics (run from the Apps Script editor)
// ---------------------------------------------------------------------------

/**
 * Initializes the spreadsheet tabs, default settings, and a random API token.
 * Safe to re-run: preserves existing data and token.
 */
function setupSpreadsheet() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  ensureSheets_(ss);
  var settings = readSettings_(ss);
  Logger.log('=== Spotify Split Setup Complete ===');
  Logger.log('API Token: ' + settings.apiToken);
  Logger.log('Members: ' + settings.members.join(', '));
  Logger.log('Split Divisor: ' + settings.splitDivisor);
  Logger.log('Gmail Query: ' + settings.gmailQuery);
}

/**
 * Installs an hourly trigger to automatically import Mercado Pago Spotify debit emails.
 * Safe to re-run: replaces any existing trigger for syncSpotifyEmails.
 */
function installTrigger() {
  var triggers = ScriptApp.getProjectTriggers();
  for (var i = 0; i < triggers.length; i++) {
    if (triggers[i].getHandlerFunction() === 'syncSpotifyEmails') {
      ScriptApp.deleteTrigger(triggers[i]);
    }
  }
  ScriptApp.newTrigger('syncSpotifyEmails')
    .timeBased()
    .everyHours(1)
    .create();
  Logger.log('Installed hourly trigger for syncSpotifyEmails.');
}

/**
 * Dry-run test: inspects up to 10 recent matching Gmail messages and logs
 * what amount and month would be extracted without modifying the spreadsheet.
 */
function testGmailParser() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  ensureSheets_(ss);
  var settings = readSettings_(ss);
  var threads = GmailApp.search(settings.gmailQuery, 0, 10);
  Logger.log('Query: ' + settings.gmailQuery + ' -> ' + threads.length + ' threads');

  for (var i = 0; i < threads.length; i++) {
    var messages = threads[i].getMessages();
    for (var j = 0; j < messages.length; j++) {
      var msg = messages[j];
      var subject = msg.getSubject();
      var body = msg.getPlainBody() || stripHtml_(msg.getBody());
      var date = msg.getDate();
      var monthKey = Utilities.formatDate(date, TIMEZONE, 'yyyy-MM');
      var dateStr = Utilities.formatDate(date, TIMEZONE, 'yyyy-MM-dd');
      var amount = extractSpotifyAmountFromEmail_(subject, body);
      Logger.log(
        '[' + dateStr + ' | ' + monthKey + '] amount=' + amount +
        ' | id=' + msg.getId() + ' | subject="' + subject + '"'
      );
    }
  }
}

// ---------------------------------------------------------------------------
// Web App HTTP Handlers
// ---------------------------------------------------------------------------

function doGet() {
  return jsonResponse_({
    ok: true,
    service: 'Spotify Split API',
    status: 'ready'
  });
}

function doPost(e) {
  var lock = LockService.getScriptLock();
  try {
    lock.waitLock(15000);
  } catch (err) {
    return jsonResponse_({ ok: false, error: 'Server busy. Please try again.' });
  }

  try {
    if (!e || !e.postData || !e.postData.contents) {
      return jsonResponse_({ ok: false, error: 'Missing request body.' });
    }
    var payload = JSON.parse(e.postData.contents);
    var ss = SpreadsheetApp.getActiveSpreadsheet();
    ensureSheets_(ss);
    var settings = readSettings_(ss);

    if (!payload.token || payload.token !== settings.apiToken) {
      return jsonResponse_({ ok: false, error: 'Unauthorized: invalid API token.' });
    }

    var action = payload.action;
    var result = {};

    if (action === 'getState') {
      result = { state: readFullState_(ss) };
    } else if (action === 'syncGmail') {
      var added = syncSpotifyEmailsInternal_(ss);
      result = { added: added, state: readFullState_(ss) };
    } else if (action === 'addMonth') {
      var state = readFullState_(ss);
      var out = addMonth_(state, payload);
      writeFullState_(ss, state);
      result = { month: out.month, message: out.message, state: state };
    } else if (action === 'updateMonthTotal') {
      var stateUpd = readFullState_(ss);
      var outUpd = updateMonthTotal_(stateUpd, payload.monthKey, payload.total);
      writeFullState_(ss, stateUpd);
      result = { month: outUpd.month, message: outUpd.message, state: stateUpd };
    } else if (action === 'deleteMonth') {
      var stateDel = readFullState_(ss);
      deleteMonth_(stateDel, payload.monthKey);
      writeFullState_(ss, stateDel);
      result = { state: stateDel };
    } else if (action === 'recordMonthsPayment') {
      var statePm = readFullState_(ss);
      var paymentM = recordMonthsPayment_(statePm, payload.member, payload.monthKeys);
      writeFullState_(ss, statePm);
      result = { payment: paymentM, state: statePm };
    } else if (action === 'recordAmountPayment') {
      var statePa = readFullState_(ss);
      var paymentA = recordAmountPayment_(statePa, payload.member, payload.amount);
      writeFullState_(ss, statePa);
      result = { payment: paymentA, state: statePa };
    } else if (action === 'toggleMonthCell') {
      var stateTg = readFullState_(ss);
      var toggleRes = toggleMonthCell_(stateTg, payload.member, payload.monthKey);
      writeFullState_(ss, stateTg);
      result = { toggleAction: toggleRes.action, payment: toggleRes.payment, state: stateTg };
    } else if (action === 'updateSettings') {
      var stateSet = readFullState_(ss);
      updateSettings_(stateSet, payload);
      writeFullState_(ss, stateSet);
      result = { state: stateSet };
    } else {
      return jsonResponse_({ ok: false, error: 'Unknown action: ' + action });
    }

    result.ok = true;
    return jsonResponse_(result);
  } catch (err) {
    return jsonResponse_({ ok: false, error: err && err.message ? err.message : String(err) });
  } finally {
    lock.releaseLock();
  }
}

function jsonResponse_(obj) {
  return ContentService
    .createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}

// ---------------------------------------------------------------------------
// Gmail Sync (runs on hourly trigger or via syncGmail API action)
// ---------------------------------------------------------------------------

function syncSpotifyEmails() {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(15000)) return;
  try {
    var ss = SpreadsheetApp.getActiveSpreadsheet();
    ensureSheets_(ss);
    syncSpotifyEmailsInternal_(ss);
  } finally {
    lock.releaseLock();
  }
}

function syncSpotifyEmailsInternal_(ss) {
  var state = readFullState_(ss);
  var query = state.settings.gmailQuery || 'from:mercadopago spotify';
  var threads = GmailApp.search(query, 0, 25);

  var existingEmailIds = {};
  var existingMonthKeys = {};
  for (var i = 0; i < state.months.length; i++) {
    if (state.months[i].emailId) existingEmailIds[state.months[i].emailId] = true;
    existingMonthKeys[state.months[i].monthKey] = true;
  }

  var candidates = [];
  for (var t = 0; t < threads.length; t++) {
    var messages = threads[t].getMessages();
    for (var m = 0; m < messages.length; m++) {
      var msg = messages[m];
      var emailId = msg.getId();
      if (existingEmailIds[emailId]) continue;

      var subject = msg.getSubject();
      var body = msg.getPlainBody() || stripHtml_(msg.getBody());
      var amount = extractSpotifyAmountFromEmail_(subject, body);
      if (!amount) continue;

      var date = msg.getDate();
      var monthKey = Utilities.formatDate(date, TIMEZONE, 'yyyy-MM');
      var dateStr = Utilities.formatDate(date, TIMEZONE, 'yyyy-MM-dd');
      candidates.push({
        emailId: emailId,
        monthKey: monthKey,
        date: dateStr,
        total: amount,
        timestamp: date.getTime()
      });
    }
  }

  // Sort oldest first so ledger order stays chronological
  candidates.sort(function (a, b) { return a.timestamp - b.timestamp; });

  var added = [];
  for (var c = 0; c < candidates.length; c++) {
    var item = candidates[c];
    if (existingMonthKeys[item.monthKey]) continue;
    var created = addMonth_(state, {
      monthKey: item.monthKey,
      total: item.total,
      date: item.date,
      source: 'gmail',
      emailId: item.emailId
    });
    existingMonthKeys[item.monthKey] = true;
    existingEmailIds[item.emailId] = true;
    added.push(created.month);
  }

  state.settings.lastSync = new Date().toISOString();
  writeFullState_(ss, state);
  return added;
}

function stripHtml_(html) {
  return String(html || '')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/\s+/g, ' ');
}

function parseArgentineAmount_(raw) {
  if (!raw) return null;
  var cleaned = String(raw).trim().replace(/\s+/g, '');
  if (/^\d{1,3}(\.\d{3})+(,\d{1,2})?$/.test(cleaned)) {
    return Math.round(parseFloat(cleaned.replace(/\./g, '').replace(',', '.')));
  }
  if (/^\d+(,\d{1,2})?$/.test(cleaned)) {
    return Math.round(parseFloat(cleaned.replace(',', '.')));
  }
  if (/^\d+(\.\d{1,2})?$/.test(cleaned)) {
    return Math.round(parseFloat(cleaned));
  }
  return null;
}

function extractSpotifyAmountFromEmail_(subject, body) {
  var combined = (String(subject || '') + '\n' + String(body || '')).replace(/\u00a0/g, ' ');
  var lower = combined.toLowerCase();
  if (lower.indexOf('spotify') === -1) return null;

  var rejectPatterns = [
    'rechazad', 'no pudimos', 'cancelad', 'devoluc',
    'reembols', 'fallid', 'sin fondos', 'saldo insuficiente'
  ];
  for (var i = 0; i < rejectPatterns.length; i++) {
    if (lower.indexOf(rejectPatterns[i]) !== -1) return null;
  }

  var regex = /(?:ARS|\$)\s*(\d{1,3}(?:\.\d{3})+(?:,\d{1,2})?|\d+(?:[.,]\d{1,2})?)/gi;
  var match;
  while ((match = regex.exec(combined)) !== null) {
    var parsed = parseArgentineAmount_(match[1]);
    if (parsed && parsed > 0) return parsed;
  }
  return null;
}

// ---------------------------------------------------------------------------
// Spreadsheet Storage Layer
// ---------------------------------------------------------------------------

function ensureSheets_(ss) {
  var settingsSheet = ss.getSheetByName('Settings');
  if (!settingsSheet) {
    settingsSheet = ss.insertSheet('Settings');
    settingsSheet.getRange(1, 1, 6, 2).setValues([
      ['key', 'value'],
      ['members', 'Amigo 1, Amigo 2, Amigo 3, Amigo 4'],
      ['split_divisor', '5'],
      ['gmail_query', 'from:mercadopago spotify'],
      ['api_token', Utilities.getUuid()],
      ['last_sync', '']
    ]);
  }

  var monthsSheet = ss.getSheetByName('Months');
  if (!monthsSheet) {
    monthsSheet = ss.insertSheet('Months');
    monthsSheet.getRange(1, 1, 1, 7).setValues([
      ['month_key', 'label', 'total', 'share', 'date', 'source', 'email_id']
    ]);
  }

  var ledgerSheet = ss.getSheetByName('Ledger');
  if (!ledgerSheet) {
    ledgerSheet = ss.insertSheet('Ledger');
    ledgerSheet.getRange(1, 1, 1, 4).setValues([
      ['month_key', 'member', 'charged', 'paid']
    ]);
  }

  var paymentsSheet = ss.getSheetByName('Payments');
  if (!paymentsSheet) {
    paymentsSheet = ss.insertSheet('Payments');
    paymentsSheet.getRange(1, 1, 1, 6).setValues([
      ['id', 'timestamp', 'member', 'amount', 'months_covered', 'message']
    ]);
  }
}

function readSettings_(ss) {
  var sheet = ss.getSheetByName('Settings');
  var rows = sheet.getDataRange().getValues();
  var map = {};
  for (var i = 1; i < rows.length; i++) {
    if (rows[i][0]) map[String(rows[i][0]).trim()] = String(rows[i][1] !== undefined ? rows[i][1] : '').trim();
  }
  if (!map.api_token) {
    map.api_token = Utilities.getUuid();
    sheet.appendRow(['api_token', map.api_token]);
  }
  var members = (map.members || 'Amigo 1, Amigo 2, Amigo 3, Amigo 4')
    .split(',')
    .map(function (s) { return s.trim(); })
    .filter(Boolean);
  return {
    members: members,
    splitDivisor: Math.max(1, parseInt(map.split_divisor || '5', 10) || 5),
    gmailQuery: map.gmail_query || 'from:mercadopago spotify',
    apiToken: map.api_token,
    lastSync: map.last_sync || null
  };
}

function readFullState_(ss) {
  var rawSettings = readSettings_(ss);
  var settings = {
    members: rawSettings.members,
    splitDivisor: rawSettings.splitDivisor,
    gmailQuery: rawSettings.gmailQuery,
    lastSync: rawSettings.lastSync
  };

  var monthsRows = ss.getSheetByName('Months').getDataRange().getValues();
  var months = [];
  for (var i = 1; i < monthsRows.length; i++) {
    var r = monthsRows[i];
    if (!r[0]) continue;
    months.push({
      monthKey: String(r[0]).trim(),
      label: String(r[1]).trim(),
      total: Math.round(Number(r[2]) || 0),
      share: Math.round(Number(r[3]) || 0),
      date: formatCellDate_(r[4]),
      source: String(r[5] || 'manual'),
      emailId: String(r[6] || '')
    });
  }
  months.sort(function (a, b) { return b.monthKey.localeCompare(a.monthKey); });

  var ledgerRows = ss.getSheetByName('Ledger').getDataRange().getValues();
  var ledger = [];
  for (var j = 1; j < ledgerRows.length; j++) {
    var l = ledgerRows[j];
    if (!l[0] || !l[1]) continue;
    ledger.push({
      monthKey: String(l[0]).trim(),
      member: String(l[1]).trim(),
      charged: Math.round(Number(l[2]) || 0),
      paid: Math.round(Number(l[3]) || 0)
    });
  }

  var payRows = ss.getSheetByName('Payments').getDataRange().getValues();
  var payments = [];
  for (var k = 1; k < payRows.length; k++) {
    var p = payRows[k];
    if (!p[0]) continue;
    payments.push({
      id: String(p[0]),
      timestamp: formatCellIso_(p[1]),
      member: String(p[2]),
      amount: Math.round(Number(p[3]) || 0),
      monthsCovered: String(p[4] || '').split(',').map(function (s) { return s.trim(); }).filter(Boolean),
      message: String(p[5] || '')
    });
  }

  return {
    settings: settings,
    months: months,
    ledger: ledger,
    payments: payments
  };
}

function writeFullState_(ss, state) {
  var existingSettings = readSettings_(ss);

  var settingsSheet = ss.getSheetByName('Settings');
  settingsSheet.clearContents();
  settingsSheet.getRange(1, 1, 6, 2).setValues([
    ['key', 'value'],
    ['members', state.settings.members.join(', ')],
    ['split_divisor', String(state.settings.splitDivisor)],
    ['gmail_query', state.settings.gmailQuery || 'from:mercadopago spotify'],
    ['api_token', existingSettings.apiToken],
    ['last_sync', state.settings.lastSync || '']
  ]);

  var monthsSheet = ss.getSheetByName('Months');
  monthsSheet.clearContents();
  var monthValues = [['month_key', 'label', 'total', 'share', 'date', 'source', 'email_id']];
  for (var i = 0; i < state.months.length; i++) {
    var m = state.months[i];
    monthValues.push([m.monthKey, m.label, m.total, m.share, m.date, m.source, m.emailId || '']);
  }
  monthsSheet.getRange(1, 1, monthValues.length, 7).setValues(monthValues);
  // Keep month_key and date as plain text so Sheets never reformats them
  if (monthValues.length > 1) {
    monthsSheet.getRange(2, 1, monthValues.length - 1, 1).setNumberFormat('@');
    monthsSheet.getRange(2, 5, monthValues.length - 1, 1).setNumberFormat('@');
  }

  var ledgerSheet = ss.getSheetByName('Ledger');
  ledgerSheet.clearContents();
  var ledgerValues = [['month_key', 'member', 'charged', 'paid']];
  for (var j = 0; j < state.ledger.length; j++) {
    var l = state.ledger[j];
    ledgerValues.push([l.monthKey, l.member, l.charged, l.paid]);
  }
  ledgerSheet.getRange(1, 1, ledgerValues.length, 4).setValues(ledgerValues);
  if (ledgerValues.length > 1) {
    ledgerSheet.getRange(2, 1, ledgerValues.length - 1, 1).setNumberFormat('@');
  }

  var paymentsSheet = ss.getSheetByName('Payments');
  paymentsSheet.clearContents();
  var payValues = [['id', 'timestamp', 'member', 'amount', 'months_covered', 'message']];
  var maxPayments = Math.min(state.payments.length, 200);
  for (var k = 0; k < maxPayments; k++) {
    var p = state.payments[k];
    payValues.push([
      p.id,
      p.timestamp,
      p.member,
      p.amount,
      (p.monthsCovered || []).join(', '),
      p.message
    ]);
  }
  paymentsSheet.getRange(1, 1, payValues.length, 6).setValues(payValues);
}

function formatCellDate_(val) {
  if (val instanceof Date) {
    return Utilities.formatDate(val, TIMEZONE, 'yyyy-MM-dd');
  }
  return String(val || '');
}

function formatCellIso_(val) {
  if (val instanceof Date) return val.toISOString();
  return String(val || '');
}

// ---------------------------------------------------------------------------
// Core Accounting Logic (mirrors core.js)
// ---------------------------------------------------------------------------

function monthKeyToLabel_(monthKey) {
  var match = /^(\d{4})-(\d{2})$/.exec(String(monthKey || '').trim());
  if (!match) throw new Error('Invalid month key. Expected YYYY-MM.');
  var idx = parseInt(match[2], 10) - 1;
  if (idx < 0 || idx > 11) throw new Error('Month out of range: ' + monthKey);
  return MONTHS_ES[idx];
}

function formatSpanishList_(items) {
  if (!items || items.length === 0) return '';
  if (items.length === 1) return items[0];
  if (items.length === 2) return items[0] + ' y ' + items[1];
  return items.slice(0, -1).join(', ') + ' y ' + items[items.length - 1];
}

function getMemberOwed_(state, member) {
  var total = 0;
  for (var i = 0; i < state.ledger.length; i++) {
    var e = state.ledger[i];
    if (e.member === member) {
      total += Math.max(0, Math.round(e.charged) - Math.round(e.paid));
    }
  }
  return total;
}

function getMemberUnpaidEntries_(state, member) {
  var monthMap = {};
  for (var i = 0; i < state.months.length; i++) {
    monthMap[state.months[i].monthKey] = state.months[i];
  }
  var list = [];
  for (var j = 0; j < state.ledger.length; j++) {
    var e = state.ledger[j];
    if (e.member !== member) continue;
    var remaining = Math.round(e.charged) - Math.round(e.paid);
    if (remaining > 0) {
      list.push({
        monthKey: e.monthKey,
        label: monthMap[e.monthKey] ? monthMap[e.monthKey].label : monthKeyToLabel_(e.monthKey),
        charged: Math.round(e.charged),
        paid: Math.round(e.paid),
        remaining: remaining
      });
    }
  }
  list.sort(function (a, b) { return a.monthKey.localeCompare(b.monthKey); });
  return list;
}

function buildAccreditationMessage_(state, monthKey) {
  if (!state.months.length) return '';
  var sorted = state.months.slice().sort(function (a, b) {
    return b.monthKey.localeCompare(a.monthKey);
  });
  var target = sorted[0];
  if (monthKey) {
    for (var i = 0; i < sorted.length; i++) {
      if (sorted[i].monthKey === monthKey) { target = sorted[i]; break; }
    }
  }

  var debtors = [];
  for (var j = 0; j < state.settings.members.length; j++) {
    var member = state.settings.members[j];
    var owed = getMemberOwed_(state, member);
    if (owed > 0) debtors.push(member + ' - ' + owed);
  }

  var header = 'Acreditó ' + target.label + ' - ' + Math.round(target.total) + '$.';
  if (!debtors.length) return header + ' Todos al día.';
  return header + ' Deben:\n' + debtors.join('\n');
}

function buildPaymentMessage_(member, completedMonths, partialMonth, remainingOwed) {
  var hasCompleted = completedMonths && completedMonths.length > 0;
  var hasPartial = Boolean(partialMonth && partialMonth.applied > 0);
  if (hasCompleted && !hasPartial) {
    return member + ' pagó ' + formatSpanishList_(completedMonths);
  }
  if (hasCompleted && hasPartial) {
    var base = member + ' pagó ' + formatSpanishList_(completedMonths) +
      ' y abonó $' + Math.round(partialMonth.applied) + ' de ' + partialMonth.label;
    return remainingOwed > 0 ? base + ' (debe $' + Math.round(remainingOwed) + ')' : base;
  }
  if (!hasCompleted && hasPartial) {
    var base2 = member + ' abonó $' + Math.round(partialMonth.applied) + ' de ' + partialMonth.label;
    return remainingOwed > 0 ? base2 + ' (debe $' + Math.round(remainingOwed) + ')' : base2;
  }
  return member + ' registró un pago';
}

function addMonth_(state, params) {
  var monthKey = String(params.monthKey || '').trim();
  var label = params.label ? String(params.label).trim().toLowerCase() : monthKeyToLabel_(monthKey);
  var total = Math.round(Number(params.total));
  if (!total || total <= 0) throw new Error('Monthly total must be greater than 0.');

  for (var i = 0; i < state.months.length; i++) {
    if (state.months[i].monthKey === monthKey) {
      throw new Error('Month ' + monthKey + ' already exists.');
    }
  }

  var divisor = state.settings.splitDivisor > 0 ? state.settings.splitDivisor : 5;
  var share = Math.round(total / divisor);
  var month = {
    monthKey: monthKey,
    label: label,
    total: total,
    share: share,
    date: params.date || monthKey + '-16',
    source: params.source || 'manual',
    emailId: params.emailId || ''
  };

  state.months.push(month);
  state.months.sort(function (a, b) { return b.monthKey.localeCompare(a.monthKey); });

  for (var j = 0; j < state.settings.members.length; j++) {
    state.ledger.push({
      monthKey: monthKey,
      member: state.settings.members[j],
      charged: share,
      paid: 0
    });
  }

  return { month: month, message: buildAccreditationMessage_(state, monthKey) };
}

function updateMonthTotal_(state, monthKey, newTotal) {
  var total = Math.round(Number(newTotal));
  if (!total || total <= 0) throw new Error('Monthly total must be greater than 0.');

  var month = null;
  for (var i = 0; i < state.months.length; i++) {
    if (state.months[i].monthKey === monthKey) { month = state.months[i]; break; }
  }
  if (!month) throw new Error('Month ' + monthKey + ' not found.');

  var divisor = state.settings.splitDivisor > 0 ? state.settings.splitDivisor : 5;
  var share = Math.round(total / divisor);
  month.total = total;
  month.share = share;

  for (var j = 0; j < state.ledger.length; j++) {
    if (state.ledger[j].monthKey === monthKey) {
      state.ledger[j].charged = share;
      if (state.ledger[j].paid > share) state.ledger[j].paid = share;
    }
  }
  return { month: month, message: buildAccreditationMessage_(state, monthKey) };
}

function deleteMonth_(state, monthKey) {
  state.months = state.months.filter(function (m) { return m.monthKey !== monthKey; });
  state.ledger = state.ledger.filter(function (e) { return e.monthKey !== monthKey; });
}

function recordAmountPayment_(state, member, rawAmount) {
  var amount = Math.round(Number(rawAmount));
  var owed = getMemberOwed_(state, member);
  if (!amount || amount <= 0) throw new Error('Amount must be greater than 0.');
  if (owed <= 0) throw new Error(member + ' has no pending balance.');
  if (amount > owed) {
    throw new Error('Advance payments are disabled. Max owed by ' + member + ' is $' + owed + '.');
  }

  var unpaid = getMemberUnpaidEntries_(state, member);
  var left = amount;
  var completedMonths = [];
  var partialMonth = null;

  for (var i = 0; i < unpaid.length && left > 0; i++) {
    var item = unpaid[i];
    var apply = Math.min(item.remaining, left);
    left -= apply;
    for (var j = 0; j < state.ledger.length; j++) {
      if (state.ledger[j].member === member && state.ledger[j].monthKey === item.monthKey) {
        state.ledger[j].paid += apply;
        break;
      }
    }
    if (apply === item.remaining) {
      completedMonths.push(item.label);
    } else {
      partialMonth = { monthKey: item.monthKey, label: item.label, applied: apply };
    }
  }

  var remainingOwed = owed - amount;
  var message = buildPaymentMessage_(member, completedMonths, partialMonth, remainingOwed);
  var payment = {
    id: 'pay_' + Date.now() + '_' + Math.floor(Math.random() * 10000),
    timestamp: new Date().toISOString(),
    member: member,
    amount: amount,
    monthsCovered: completedMonths,
    message: message
  };
  state.payments.unshift(payment);
  return payment;
}

function recordMonthsPayment_(state, member, monthKeys) {
  if (!monthKeys || !monthKeys.length) throw new Error('Select at least one unpaid month.');
  var unpaid = getMemberUnpaidEntries_(state, member);
  var byKey = {};
  for (var i = 0; i < unpaid.length; i++) byKey[unpaid[i].monthKey] = unpaid[i];

  var seen = {};
  var uniqueKeys = [];
  for (var k = 0; k < monthKeys.length; k++) {
    if (!seen[monthKeys[k]]) {
      seen[monthKeys[k]] = true;
      uniqueKeys.push(monthKeys[k]);
    }
  }
  uniqueKeys.sort();

  var totalAmount = 0;
  var completedMonths = [];
  for (var u = 0; u < uniqueKeys.length; u++) {
    var item = byKey[uniqueKeys[u]];
    if (!item) throw new Error('Month ' + uniqueKeys[u] + ' is already paid or invalid.');
    totalAmount += item.remaining;
    completedMonths.push(item.label);
    for (var j = 0; j < state.ledger.length; j++) {
      if (state.ledger[j].member === member && state.ledger[j].monthKey === item.monthKey) {
        state.ledger[j].paid = state.ledger[j].charged;
        break;
      }
    }
  }

  var remainingOwed = getMemberOwed_(state, member);
  var message = buildPaymentMessage_(member, completedMonths, null, remainingOwed);
  var payment = {
    id: 'pay_' + Date.now() + '_' + Math.floor(Math.random() * 10000),
    timestamp: new Date().toISOString(),
    member: member,
    amount: totalAmount,
    monthsCovered: completedMonths,
    message: message
  };
  state.payments.unshift(payment);
  return payment;
}

function toggleMonthCell_(state, member, monthKey) {
  var entry = null;
  for (var i = 0; i < state.ledger.length; i++) {
    if (state.ledger[i].member === member && state.ledger[i].monthKey === monthKey) {
      entry = state.ledger[i];
      break;
    }
  }
  if (!entry) throw new Error('Ledger entry not found.');

  if (entry.charged - entry.paid > 0) {
    return { action: 'paid', payment: recordMonthsPayment_(state, member, [monthKey]) };
  }
  entry.paid = 0;
  return { action: 'unpaid', payment: null };
}

function updateSettings_(state, params) {
  if (params.splitDivisor !== undefined) {
    var d = Math.round(Number(params.splitDivisor));
    if (!d || d < 1) throw new Error('Split divisor must be >= 1.');
    state.settings.splitDivisor = d;
  }
  if (params.gmailQuery !== undefined) {
    state.settings.gmailQuery = String(params.gmailQuery).trim() || 'from:mercadopago spotify';
  }
  if (params.renameMap && typeof params.renameMap === 'object') {
    var keys = Object.keys(params.renameMap);
    for (var i = 0; i < keys.length; i++) {
      var oldName = keys[i];
      var newName = String(params.renameMap[oldName] || '').trim();
      if (!newName || oldName === newName) continue;
      for (var j = 0; j < state.ledger.length; j++) {
        if (state.ledger[j].member === oldName) state.ledger[j].member = newName;
      }
      for (var k = 0; k < state.payments.length; k++) {
        if (state.payments[k].member === oldName) state.payments[k].member = newName;
      }
    }
  }
  if (Array.isArray(params.members)) {
    var cleaned = [];
    var seen = {};
    for (var m = 0; m < params.members.length; m++) {
      var name = String(params.members[m] || '').trim();
      if (name && !seen[name]) {
        seen[name] = true;
        cleaned.push(name);
      }
    }
    if (!cleaned.length) throw new Error('At least one friend is required.');
    state.settings.members = cleaned;
  }
}
