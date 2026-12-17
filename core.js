/**
 * Core accounting, FIFO payment allocation, and Spanish WhatsApp message formatting
 * for Spotify Split. Designed to run in both browser (ESM/global) and Node.js tests.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.SpotifySplitCore = factory();
  }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const MONTHS_ES = [
    'enero',
    'febrero',
    'marzo',
    'abril',
    'mayo',
    'junio',
    'julio',
    'agosto',
    'septiembre',
    'octubre',
    'noviembre',
    'diciembre',
  ];

  /**
   * Convert "YYYY-MM" into lowercase Spanish month name (e.g. "2026-09" -> "septiembre").
   */
  function monthKeyToLabel(monthKey) {
    const match = /^(\d{4})-(\d{2})$/.exec(String(monthKey || '').trim());
    if (!match) throw new Error('Invalid month key. Expected YYYY-MM.');
    const monthIndex = parseInt(match[2], 10) - 1;
    if (monthIndex < 0 || monthIndex > 11) {
      throw new Error('Month out of range in key: ' + monthKey);
    }
    return MONTHS_ES[monthIndex];
  }

  /**
   * Format a Spanish list naturally: ["marzo"] -> "marzo",
   * ["marzo", "abril"] -> "marzo y abril",
   * ["marzo", "abril", "mayo"] -> "marzo, abril y mayo".
   */
  function formatSpanishList(items) {
    if (!items || items.length === 0) return '';
    if (items.length === 1) return items[0];
    if (items.length === 2) return items[0] + ' y ' + items[1];
    return items.slice(0, -1).join(', ') + ' y ' + items[items.length - 1];
  }

  /**
   * Round monetary amount to nearest integer ARS peso.
   */
  function roundPeso(value) {
    const num = Number(value);
    if (!Number.isFinite(num)) return 0;
    return Math.round(num);
  }

  /**
   * Parse Argentine currency strings like "11.000", "11.000,50", "11000", "11,50".
   */
  function parseArgentineAmount(raw) {
    if (typeof raw === 'number') return Number.isFinite(raw) ? roundPeso(raw) : null;
    if (!raw) return null;
    const cleaned = String(raw).trim().replace(/\s+/g, '');
    // Pattern 1: Argentine thousands dots + optional decimal comma (e.g. 11.000 or 11.000,50)
    if (/^\d{1,3}(\.\d{3})+(,\d{1,2})?$/.test(cleaned)) {
      const normalized = cleaned.replace(/\./g, '').replace(',', '.');
      return roundPeso(parseFloat(normalized));
    }
    // Pattern 2: Plain digits + optional decimal comma (e.g. 11000 or 11000,50)
    if (/^\d+(,\d{1,2})?$/.test(cleaned)) {
      return roundPeso(parseFloat(cleaned.replace(',', '.')));
    }
    // Pattern 3: Plain digits + decimal dot (e.g. 11000.50)
    if (/^\d+(\.\d{1,2})?$/.test(cleaned)) {
      return roundPeso(parseFloat(cleaned));
    }
    return null;
  }

  /**
   * Extract a Mercado Pago Spotify charge amount from email subject + body.
   * Returns integer ARS amount or null if email is not a valid approved debit.
   */
  function extractSpotifyAmountFromEmail(subject, body) {
    const combined = (String(subject || '') + '\n' + String(body || '')).replace(/\u00a0/g, ' ');
    const lower = combined.toLowerCase();

    if (!lower.includes('spotify')) return null;

    // Ignore rejected, cancelled, or refunded notifications
    const rejectPatterns = [
      'rechazad',
      'no pudimos',
      'cancelad',
      'devoluc',
      'reembols',
      'fallid',
      'sin fondos',
      'saldo insuficiente',
    ];
    for (let i = 0; i < rejectPatterns.length; i++) {
      if (lower.includes(rejectPatterns[i])) return null;
    }

    // Look for currency-prefixed amounts: "$ 11.000", "$11.000,00", "ARS 11.000"
    const regex = /(?:ARS|\$)\s*(\d{1,3}(?:\.\d{3})+(?:,\d{1,2})?|\d+(?:[.,]\d{1,2})?)/gi;
    let match;
    while ((match = regex.exec(combined)) !== null) {
      const parsed = parseArgentineAmount(match[1]);
      if (parsed && parsed > 0) return parsed;
    }
    return null;
  }

  /**
   * Create a fresh initial state object.
   */
  function createInitialState(members, splitDivisor) {
    const list =
      Array.isArray(members) && members.length > 0
        ? members.map(function (m) {
            return String(m).trim();
          }).filter(Boolean)
        : ['Amigo 1', 'Amigo 2', 'Amigo 3', 'Amigo 4'];
    const divisor = Number(splitDivisor) > 0 ? Math.round(Number(splitDivisor)) : 5;
    return {
      settings: {
        members: list,
        splitDivisor: divisor,
        gmailQuery: 'from:mercadopago spotify',
        lastSync: null,
      },
      months: [], // [{ monthKey, label, total, share, date, source, emailId }]
      ledger: [], // [{ monthKey, member, charged, paid }]
      payments: [], // [{ id, timestamp, member, amount, monthsCovered, message }]
    };
  }

  /**
   * Compute total owed by a member across all existing months.
   */
  function getMemberOwed(state, member) {
    let total = 0;
    for (let i = 0; i < state.ledger.length; i++) {
      const entry = state.ledger[i];
      if (entry.member === member) {
        total += Math.max(0, roundPeso(entry.charged) - roundPeso(entry.paid));
      }
    }
    return total;
  }

  /**
   * Return sorted unpaid/partially-paid ledger rows for a member (oldest month first).
   */
  function getMemberUnpaidEntries(state, member) {
    const monthMap = {};
    for (let i = 0; i < state.months.length; i++) {
      monthMap[state.months[i].monthKey] = state.months[i];
    }
    return state.ledger
      .filter(function (entry) {
        return entry.member === member && roundPeso(entry.charged) - roundPeso(entry.paid) > 0;
      })
      .map(function (entry) {
        const remaining = roundPeso(entry.charged) - roundPeso(entry.paid);
        const month = monthMap[entry.monthKey];
        return {
          monthKey: entry.monthKey,
          label: month ? month.label : monthKeyToLabel(entry.monthKey),
          charged: roundPeso(entry.charged),
          paid: roundPeso(entry.paid),
          remaining: remaining,
        };
      })
      .sort(function (a, b) {
        return a.monthKey.localeCompare(b.monthKey);
      });
  }

  /**
   * Add a new billing month and generate ledger charges for all active members.
   */
  function addMonth(state, params) {
    const monthKey = String(params.monthKey || '').trim();
    const label = params.label ? String(params.label).trim().toLowerCase() : monthKeyToLabel(monthKey);
    const total = roundPeso(params.total);
    if (total <= 0) throw new Error('Monthly total must be greater than 0.');

    const exists = state.months.some(function (m) {
      return m.monthKey === monthKey;
    });
    if (exists) throw new Error('Month ' + monthKey + ' already exists.');

    const divisor = Number(state.settings.splitDivisor) > 0 ? state.settings.splitDivisor : 5;
    const share = roundPeso(total / divisor);
    const date = params.date || monthKey + '-16';

    const monthRecord = {
      monthKey: monthKey,
      label: label,
      total: total,
      share: share,
      date: date,
      source: params.source || 'manual',
      emailId: params.emailId || '',
    };

    state.months.push(monthRecord);
    state.months.sort(function (a, b) {
      return b.monthKey.localeCompare(a.monthKey);
    });

    for (let i = 0; i < state.settings.members.length; i++) {
      state.ledger.push({
        monthKey: monthKey,
        member: state.settings.members[i],
        charged: share,
        paid: 0,
      });
    }

    return {
      month: monthRecord,
      message: buildAccreditationMessage(state, monthKey),
    };
  }

  /**
   * Update an existing month's total (recomputes share & clamps existing paid amounts).
   */
  function updateMonthTotal(state, monthKey, newTotal) {
    const total = roundPeso(newTotal);
    if (total <= 0) throw new Error('Monthly total must be greater than 0.');
    const month = state.months.find(function (m) {
      return m.monthKey === monthKey;
    });
    if (!month) throw new Error('Month ' + monthKey + ' not found.');

    const divisor = Number(state.settings.splitDivisor) > 0 ? state.settings.splitDivisor : 5;
    const share = roundPeso(total / divisor);
    month.total = total;
    month.share = share;

    for (let i = 0; i < state.ledger.length; i++) {
      const entry = state.ledger[i];
      if (entry.monthKey === monthKey) {
        entry.charged = share;
        if (entry.paid > share) entry.paid = share;
      }
    }

    return {
      month: month,
      message: buildAccreditationMessage(state, monthKey),
    };
  }

  /**
   * Delete a month and all associated ledger entries.
   */
  function deleteMonth(state, monthKey) {
    state.months = state.months.filter(function (m) {
      return m.monthKey !== monthKey;
    });
    state.ledger = state.ledger.filter(function (e) {
      return e.monthKey !== monthKey;
    });
  }

  /**
   * Build the WhatsApp accreditation message:
   * Acreditó septiembre - 11000$. Deben:
   * xx - 1700
   * yy - 2500
   */
  function buildAccreditationMessage(state, monthKey) {
    if (!state.months || state.months.length === 0) return '';
    const sorted = state.months.slice().sort(function (a, b) {
      return b.monthKey.localeCompare(a.monthKey);
    });
    const target = monthKey
      ? sorted.find(function (m) {
          return m.monthKey === monthKey;
        }) || sorted[0]
      : sorted[0];

    const debtors = [];
    for (let i = 0; i < state.settings.members.length; i++) {
      const member = state.settings.members[i];
      const owed = getMemberOwed(state, member);
      if (owed > 0) {
        debtors.push(member + ' - ' + owed);
      }
    }

    const header = 'Acreditó ' + target.label + ' - ' + roundPeso(target.total) + '$.';
    if (debtors.length === 0) {
      return header + ' Todos al día.';
    }
    return header + ' Deben:\n' + debtors.join('\n');
  }

  /**
   * Build the WhatsApp confirmation message for a recorded payment.
   */
  function buildPaymentMessage(member, completedMonths, partialMonth, remainingOwed) {
    const completed = completedMonths || [];
    const hasCompleted = completed.length > 0;
    const hasPartial = Boolean(partialMonth && partialMonth.applied > 0);

    if (hasCompleted && !hasPartial) {
      return member + ' pagó ' + formatSpanishList(completed);
    }
    if (hasCompleted && hasPartial) {
      const base =
        member +
        ' pagó ' +
        formatSpanishList(completed) +
        ' y abonó $' +
        roundPeso(partialMonth.applied) +
        ' de ' +
        partialMonth.label;
      return remainingOwed > 0 ? base + ' (debe $' + roundPeso(remainingOwed) + ')' : base;
    }
    if (!hasCompleted && hasPartial) {
      const base =
        member + ' abonó $' + roundPeso(partialMonth.applied) + ' de ' + partialMonth.label;
      return remainingOwed > 0 ? base + ' (debe $' + roundPeso(remainingOwed) + ')' : base;
    }
    return member + ' registró un pago';
  }

  /**
   * Preview FIFO allocation without mutating state.
   */
  function previewAmountPayment(state, member, rawAmount) {
    const amount = roundPeso(rawAmount);
    const owed = getMemberOwed(state, member);
    if (amount <= 0) {
      return { valid: false, error: 'Enter an amount greater than 0.' };
    }
    if (owed <= 0) {
      return { valid: false, error: member + ' has no pending balance.' };
    }
    if (amount > owed) {
      return {
        valid: false,
        error: 'Advance payments are disabled. Max owed by ' + member + ' is $' + owed + '.',
      };
    }

    const unpaid = getMemberUnpaidEntries(state, member);
    let left = amount;
    const completedMonths = [];
    let partialMonth = null;
    const allocations = [];

    for (let i = 0; i < unpaid.length && left > 0; i++) {
      const item = unpaid[i];
      const apply = Math.min(item.remaining, left);
      left -= apply;
      allocations.push({ monthKey: item.monthKey, label: item.label, apply: apply });
      if (apply === item.remaining) {
        completedMonths.push(item.label);
      } else {
        partialMonth = { monthKey: item.monthKey, label: item.label, applied: apply };
      }
    }

    const remainingOwed = owed - amount;
    const message = buildPaymentMessage(member, completedMonths, partialMonth, remainingOwed);
    return {
      valid: true,
      amount: amount,
      completedMonths: completedMonths,
      partialMonth: partialMonth,
      allocations: allocations,
      remainingOwed: remainingOwed,
      message: message,
    };
  }

  /**
   * Record a peso amount payment (FIFO, no advance payments allowed).
   */
  function recordAmountPayment(state, member, rawAmount, timestamp) {
    const preview = previewAmountPayment(state, member, rawAmount);
    if (!preview.valid) throw new Error(preview.error);

    for (let i = 0; i < preview.allocations.length; i++) {
      const alloc = preview.allocations[i];
      const entry = state.ledger.find(function (e) {
        return e.member === member && e.monthKey === alloc.monthKey;
      });
      if (entry) {
        entry.paid = roundPeso(entry.paid) + alloc.apply;
      }
    }

    const payment = {
      id: 'pay_' + Date.now() + '_' + Math.floor(Math.random() * 10000),
      timestamp: timestamp || new Date().toISOString(),
      member: member,
      amount: preview.amount,
      monthsCovered: preview.completedMonths.slice(),
      message: preview.message,
    };
    state.payments.unshift(payment);
    return payment;
  }

  /**
   * Preview paying specific unpaid months for a member.
   */
  function previewMonthsPayment(state, member, monthKeys) {
    if (!Array.isArray(monthKeys) || monthKeys.length === 0) {
      return { valid: false, error: 'Select at least one unpaid month.' };
    }
    const unpaid = getMemberUnpaidEntries(state, member);
    const unpaidByKey = {};
    for (let i = 0; i < unpaid.length; i++) {
      unpaidByKey[unpaid[i].monthKey] = unpaid[i];
    }

    const uniqueKeys = Array.from(new Set(monthKeys)).sort(function (a, b) {
      return a.localeCompare(b);
    });

    const selected = [];
    let totalAmount = 0;
    for (let i = 0; i < uniqueKeys.length; i++) {
      const item = unpaidByKey[uniqueKeys[i]];
      if (!item) {
        return { valid: false, error: 'Month ' + uniqueKeys[i] + ' is already paid or invalid.' };
      }
      selected.push(item);
      totalAmount += item.remaining;
    }

    const completedMonths = selected.map(function (s) {
      return s.label;
    });
    const remainingOwed = getMemberOwed(state, member) - totalAmount;
    const message = buildPaymentMessage(member, completedMonths, null, remainingOwed);

    return {
      valid: true,
      amount: totalAmount,
      selected: selected,
      completedMonths: completedMonths,
      remainingOwed: remainingOwed,
      message: message,
    };
  }

  /**
   * Mark one or more specific existing unpaid months as paid for a member.
   */
  function recordMonthsPayment(state, member, monthKeys, timestamp) {
    const preview = previewMonthsPayment(state, member, monthKeys);
    if (!preview.valid) throw new Error(preview.error);

    for (let i = 0; i < preview.selected.length; i++) {
      const item = preview.selected[i];
      const entry = state.ledger.find(function (e) {
        return e.member === member && e.monthKey === item.monthKey;
      });
      if (entry) {
        entry.paid = roundPeso(entry.charged);
      }
    }

    const payment = {
      id: 'pay_' + Date.now() + '_' + Math.floor(Math.random() * 10000),
      timestamp: timestamp || new Date().toISOString(),
      member: member,
      amount: preview.amount,
      monthsCovered: preview.completedMonths.slice(),
      message: preview.message,
    };
    state.payments.unshift(payment);
    return payment;
  }

  /**
   * Toggle a single month cell: if unpaid/partial -> mark paid; if fully paid -> revert to unpaid (0).
   */
  function toggleMonthCell(state, member, monthKey, timestamp) {
    const entry = state.ledger.find(function (e) {
      return e.member === member && e.monthKey === monthKey;
    });
    if (!entry) throw new Error('Ledger entry not found for ' + member + ' / ' + monthKey);

    const remaining = roundPeso(entry.charged) - roundPeso(entry.paid);
    if (remaining > 0) {
      return {
        action: 'paid',
        payment: recordMonthsPayment(state, member, [monthKey], timestamp),
      };
    } else {
      entry.paid = 0;
      return {
        action: 'unpaid',
        payment: null,
      };
    }
  }

  /**
   * Update settings (members list, split divisor, Gmail query).
   * Renaming a member via `renameMap` ({ oldName: newName }) preserves all historical ledger entries.
   */
  function updateSettings(state, params) {
    if (params.splitDivisor !== undefined) {
      const d = Math.round(Number(params.splitDivisor));
      if (!Number.isFinite(d) || d < 1) throw new Error('Split divisor must be >= 1.');
      state.settings.splitDivisor = d;
    }

    if (params.gmailQuery !== undefined) {
      state.settings.gmailQuery = String(params.gmailQuery).trim() || 'from:mercadopago spotify';
    }

    if (params.renameMap && typeof params.renameMap === 'object') {
      const oldNames = Object.keys(params.renameMap);
      for (let i = 0; i < oldNames.length; i++) {
        const oldName = oldNames[i];
        const newName = String(params.renameMap[oldName] || '').trim();
        if (!newName || oldName === newName) continue;
        for (let j = 0; j < state.ledger.length; j++) {
          if (state.ledger[j].member === oldName) state.ledger[j].member = newName;
        }
        for (let k = 0; k < state.payments.length; k++) {
          if (state.payments[k].member === oldName) state.payments[k].member = newName;
        }
      }
    }

    if (Array.isArray(params.members)) {
      const cleaned = params.members
        .map(function (m) {
          return String(m).trim();
        })
        .filter(Boolean);
      const unique = Array.from(new Set(cleaned));
      if (unique.length === 0) throw new Error('At least one friend is required.');
      state.settings.members = unique;
    }

    return state.settings;
  }

  return {
    MONTHS_ES: MONTHS_ES,
    monthKeyToLabel: monthKeyToLabel,
    formatSpanishList: formatSpanishList,
    roundPeso: roundPeso,
    parseArgentineAmount: parseArgentineAmount,
    extractSpotifyAmountFromEmail: extractSpotifyAmountFromEmail,
    createInitialState: createInitialState,
    getMemberOwed: getMemberOwed,
    getMemberUnpaidEntries: getMemberUnpaidEntries,
    addMonth: addMonth,
    updateMonthTotal: updateMonthTotal,
    deleteMonth: deleteMonth,
    buildAccreditationMessage: buildAccreditationMessage,
    buildPaymentMessage: buildPaymentMessage,
    previewAmountPayment: previewAmountPayment,
    recordAmountPayment: recordAmountPayment,
    previewMonthsPayment: previewMonthsPayment,
    recordMonthsPayment: recordMonthsPayment,
    toggleMonthCell: toggleMonthCell,
    updateSettings: updateSettings,
  };
});
