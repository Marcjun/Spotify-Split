(function () {
  'use strict';

  const Core = window.SpotifySplitCore;
  const STORAGE_STATE_KEY = 'spotify_split_state_v1';
  const STORAGE_CLOUD_KEY = 'spotify_split_cloud_v1';

  let state = loadLocalState();
  let cloudConfig = loadCloudConfig();
  let busy = false;

  // Payment sheet UI state
  let activeMember = null;
  let paymentTab = 'month'; // 'month' | 'amount'
  let selectedMonthKeys = new Set();
  let editingMonthKey = null;

  // DOM helpers
  const $ = (id) => document.getElementById(id);

  function escapeHtml(str) {
    return String(str == null ? '' : str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function formatPeso(n) {
    return '$' + Math.round(Number(n) || 0).toLocaleString('es-AR');
  }

  function currentMonthKey() {
    const now = new Date();
    const y = now.getFullYear();
    const m = String(now.getMonth() + 1).padStart(2, '0');
    return y + '-' + m;
  }

  function shortMonthLabel(label) {
    if (!label) return '';
    return label.charAt(0).toUpperCase() + label.slice(1, 3);
  }

  // ---------------------------------------------------------------------------
  // Toast & Clipboard
  // ---------------------------------------------------------------------------

  let toastTimer = null;
  function showToast(message, isError) {
    const el = $('toast');
    el.textContent = message;
    el.className = 'toast show' + (isError ? ' error' : '');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      el.className = 'toast';
    }, 2600);
  }

  async function copyToClipboard(text) {
    if (!text) return false;
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(text);
        return true;
      }
    } catch (_) {
      // Fallback below
    }
    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', '');
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand('copy');
      document.body.removeChild(ta);
      return ok;
    } catch (_) {
      return false;
    }
  }

  // ---------------------------------------------------------------------------
  // Storage & Cloud API
  // ---------------------------------------------------------------------------

  function loadLocalState() {
    try {
      const raw = localStorage.getItem(STORAGE_STATE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && parsed.settings && Array.isArray(parsed.months)) {
          return parsed;
        }
      }
    } catch (_) {}
    return Core.createInitialState(['Amigo 1', 'Amigo 2', 'Amigo 3', 'Amigo 4'], 5);
  }

  function saveLocalState() {
    try {
      localStorage.setItem(STORAGE_STATE_KEY, JSON.stringify(state));
    } catch (_) {}
  }

  function loadCloudConfig() {
    try {
      const raw = localStorage.getItem(STORAGE_CLOUD_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && parsed.apiUrl && parsed.apiToken) return parsed;
      }
    } catch (_) {}
    return { apiUrl: '', apiToken: '' };
  }

  function saveCloudConfig() {
    try {
      localStorage.setItem(STORAGE_CLOUD_KEY, JSON.stringify(cloudConfig));
    } catch (_) {}
  }

  function isCloudConnected() {
    return Boolean(cloudConfig.apiUrl && cloudConfig.apiToken);
  }

  async function callCloud(action, payload) {
    const body = Object.assign({ action: action, token: cloudConfig.apiToken }, payload || {});
    const res = await fetch(cloudConfig.apiUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify(body),
    });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const data = await res.json();
    if (!data || !data.ok) {
      throw new Error((data && data.error) || 'Backend error');
    }
    if (data.state) {
      state = data.state;
      saveLocalState();
    }
    return data;
  }

  async function runAction(localFn, cloudAction, cloudPayload) {
    if (busy) return null;
    busy = true;
    setSyncLoading(true);
    try {
      if (isCloudConnected()) {
        const data = await callCloud(cloudAction, cloudPayload);
        renderAll();
        return data;
      } else {
        const result = localFn();
        saveLocalState();
        renderAll();
        return result;
      }
    } catch (err) {
      showToast(err && err.message ? err.message : 'Action failed', true);
      return null;
    } finally {
      busy = false;
      setSyncLoading(false);
    }
  }

  function setSyncLoading(loading) {
    const btn = $('syncBtn');
    btn.disabled = loading;
    btn.textContent = loading ? 'Syncing...' : 'Refresh';
  }

  // ---------------------------------------------------------------------------
  // Rendering
  // ---------------------------------------------------------------------------

  function renderAll() {
    renderHeader();
    renderOverview();
    renderMatrix();
    renderHistory();
    renderSettings();
  }

  function renderHeader() {
    const badge = $('modeBadge');
    const syncBtn = $('syncBtn');
    if (isCloudConnected()) {
      badge.textContent = 'Synced';
      badge.className = 'badge cloud';
      syncBtn.style.display = 'inline-flex';
    } else {
      badge.textContent = 'Local';
      badge.className = 'badge';
      syncBtn.style.display = 'none';
    }
  }

  function renderOverview() {
    const container = $('latestMonthContainer');
    const sortedMonths = state.months.slice().sort((a, b) => b.monthKey.localeCompare(a.monthKey));

    if (sortedMonths.length === 0) {
      container.innerHTML =
        '<div class="empty-state">' +
        '<p style="margin:0 0 12px;">No billing months yet. Tap "+ Add Month" on the 16th to log Spotify\'s charge.</p>' +
        '</div>';
    } else {
      const latest = sortedMonths[0];
      const msg = Core.buildAccreditationMessage(state, latest.monthKey);
      const sourceTag = latest.source === 'gmail' ? 'Auto from Gmail' : 'Manual';
      container.innerHTML =
        '<div class="month-meta">' +
        '<div>' +
        '<div style="font-size:17px;font-weight:700;text-transform:capitalize;">' +
        escapeHtml(latest.label) + ' ' + escapeHtml(latest.monthKey.slice(0, 4)) +
        '</div>' +
        '<div class="muted">' + formatPeso(latest.share) + ' each (/' + state.settings.splitDivisor + ') · ' + sourceTag + '</div>' +
        '</div>' +
        '<div class="month-total tabular">' + formatPeso(latest.total) + '</div>' +
        '</div>' +
        '<div id="latestWaBox" class="wa-box">' + escapeHtml(msg) + '</div>' +
        '<button id="copyLatestWaBtn" class="btn btn-primary btn-full" type="button">Copy WhatsApp Message</button>';

      $('copyLatestWaBtn').addEventListener('click', async () => {
        const ok = await copyToClipboard(msg);
        showToast(ok ? 'Accreditation message copied!' : 'Could not copy message', !ok);
      });
    }

    // Friends list
    const listEl = $('friendsList');
    let grandTotal = 0;
    const html = state.settings.members
      .map((member) => {
        const owed = Core.getMemberOwed(state, member);
        grandTotal += owed;
        const unpaid = Core.getMemberUnpaidEntries(state, member);
        const pills = unpaid
          .map((u) => {
            const isPartial = u.paid > 0;
            const cls = isPartial ? 'pill partial' : 'pill';
            const text = isPartial
              ? shortMonthLabel(u.label) + ' (' + formatPeso(u.remaining) + ')'
              : shortMonthLabel(u.label);
            return '<span class="' + cls + '">' + escapeHtml(text) + '</span>';
          })
          .join('');

        return (
          '<div class="friend-card">' +
          '<div class="friend-info">' +
          '<div class="friend-name">' + escapeHtml(member) + '</div>' +
          '<div class="friend-debt tabular ' + (owed > 0 ? 'owed' : 'clear') + '">' +
          (owed > 0 ? 'Owes ' + formatPeso(owed) : 'Up to date') +
          '</div>' +
          (pills ? '<div class="pills">' + pills + '</div>' : '') +
          '</div>' +
          '<button class="btn ' + (owed > 0 ? 'btn-primary' : 'btn-secondary') + ' btn-sm" ' +
          'data-pay-member="' + escapeHtml(member) + '" ' +
          (owed === 0 ? 'disabled' : '') + ' type="button">Pay</button>' +
          '</div>'
        );
      })
      .join('');

    listEl.innerHTML = html;
    $('totalPendingLabel').textContent =
      grandTotal > 0 ? 'Total owed: ' + formatPeso(grandTotal) : 'Everyone is up to date';

    listEl.querySelectorAll('[data-pay-member]').forEach((btn) => {
      btn.addEventListener('click', () => {
        openPaymentModal(btn.getAttribute('data-pay-member'));
      });
    });
  }

  function renderMatrix() {
    const container = $('matrixContainer');
    const sortedMonths = state.months.slice().sort((a, b) => b.monthKey.localeCompare(a.monthKey));
    if (sortedMonths.length === 0) {
      container.innerHTML = '<div class="empty-state">No months recorded yet.</div>';
      return;
    }

    const members = state.settings.members;
    const ledgerMap = {};
    for (let i = 0; i < state.ledger.length; i++) {
      const e = state.ledger[i];
      ledgerMap[e.monthKey + '||' + e.member] = e;
    }

    let headerCols = '<th>Month</th>';
    for (let i = 0; i < members.length; i++) {
      headerCols += '<th>' + escapeHtml(members[i]) + '</th>';
    }

    let rowsHtml = '';
    for (let r = 0; r < sortedMonths.length; r++) {
      const m = sortedMonths[r];
      let row =
        '<td><button class="month-cell-btn" data-edit-month="' + escapeHtml(m.monthKey) + '" type="button">' +
        '<span class="month-cell-title">' + escapeHtml(m.label) + ' ' + escapeHtml(m.monthKey.slice(2, 4)) + '</span>' +
        '<span class="month-cell-sub tabular">' + formatPeso(m.total) + ' · ' + formatPeso(m.share) + '</span>' +
        '</button></td>';

      for (let c = 0; c < members.length; c++) {
        const member = members[c];
        const entry = ledgerMap[m.monthKey + '||' + member];
        if (!entry) {
          row += '<td class="muted">—</td>';
          continue;
        }
        const remaining = Math.max(0, Math.round(entry.charged) - Math.round(entry.paid));
        let cls = 'unpaid';
        let label = formatPeso(remaining);
        if (remaining === 0) {
          cls = 'paid';
          label = '✓';
        } else if (entry.paid > 0) {
          cls = 'partial';
          label = formatPeso(remaining);
        }
        row +=
          '<td><button class="status-chip tabular ' + cls + '" ' +
          'data-cell-member="' + escapeHtml(member) + '" ' +
          'data-cell-month="' + escapeHtml(m.monthKey) + '" ' +
          'data-cell-status="' + cls + '" type="button">' + escapeHtml(label) + '</button></td>';
      }
      rowsHtml += '<tr>' + row + '</tr>';
    }

    container.innerHTML =
      '<table class="matrix"><thead><tr>' + headerCols + '</tr></thead><tbody>' + rowsHtml + '</tbody></table>';

    container.querySelectorAll('[data-edit-month]').forEach((btn) => {
      btn.addEventListener('click', () => {
        openEditMonthModal(btn.getAttribute('data-edit-month'));
      });
    });

    container.querySelectorAll('[data-cell-member]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const member = btn.getAttribute('data-cell-member');
        const monthKey = btn.getAttribute('data-cell-month');
        const status = btn.getAttribute('data-cell-status');
        if (status === 'paid') {
          const ok = window.confirm('Mark ' + member + ' as unpaid for ' + Core.monthKeyToLabel(monthKey) + '?');
          if (!ok) return;
        }
        const res = await runAction(
          () => {
            const toggleRes = Core.toggleMonthCell(state, member, monthKey);
            return { toggleAction: toggleRes.action, payment: toggleRes.payment };
          },
          'toggleMonthCell',
          { member: member, monthKey: monthKey }
        );
        if (!res) return;
        if (res.payment && res.payment.message) {
          await copyToClipboard(res.payment.message);
          showToast('Saved & copied: "' + res.payment.message + '"');
        } else {
          showToast('Marked as unpaid');
        }
      });
    });
  }

  function renderHistory() {
    const listEl = $('historyList');
    const items = (state.payments || []).slice(0, 20);
    if (items.length === 0) {
      listEl.innerHTML = '<div class="empty-state">No payments recorded yet.</div>';
      return;
    }

    listEl.innerHTML = items
      .map((p, idx) => {
        const dateLabel = p.timestamp ? new Date(p.timestamp).toLocaleDateString('es-AR') : '';
        return (
          '<div class="history-item">' +
          '<div style="min-width:0;">' +
          '<div class="history-msg">' + escapeHtml(p.message) + '</div>' +
          '<div class="muted tabular">' + formatPeso(p.amount) + (dateLabel ? ' · ' + escapeHtml(dateLabel) : '') + '</div>' +
          '</div>' +
          '<button class="btn btn-secondary btn-sm" data-copy-history="' + idx + '" type="button">Copy</button>' +
          '</div>'
        );
      })
      .join('');

    listEl.querySelectorAll('[data-copy-history]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const p = items[Number(btn.getAttribute('data-copy-history'))];
        if (!p) return;
        const ok = await copyToClipboard(p.message);
        showToast(ok ? 'Copied: "' + p.message + '"' : 'Copy failed', !ok);
      });
    });
  }

  function renderSettings() {
    $('apiUrlInput').value = cloudConfig.apiUrl || '';
    $('apiTokenInput').value = cloudConfig.apiToken || '';
    $('lastSyncLabel').textContent = state.settings.lastSync
      ? 'Last sync: ' + new Date(state.settings.lastSync).toLocaleTimeString('es-AR', { hour: '2-digit', minute: '2-digit' })
      : '';

    $('splitDivisorInput').value = state.settings.splitDivisor || 5;

    const editor = $('membersEditor');
    editor.innerHTML = '';
    state.settings.members.forEach((name) => addMemberRow(name, name));
  }

  function addMemberRow(value, originalName) {
    const editor = $('membersEditor');
    const row = document.createElement('div');
    row.className = 'member-row';
    row.innerHTML =
      '<input class="input" type="text" value="' + escapeHtml(value || '') + '" ' +
      'data-original-name="' + escapeHtml(originalName || '') + '" placeholder="Friend name" />' +
      '<button class="btn btn-danger btn-sm" type="button" title="Remove">✕</button>';
    row.querySelector('button').addEventListener('click', () => {
      if (editor.querySelectorAll('.member-row').length <= 1) {
        showToast('At least one friend is required.', true);
        return;
      }
      row.remove();
    });
    editor.appendChild(row);
  }

  // ---------------------------------------------------------------------------
  // Payment Modal
  // ---------------------------------------------------------------------------

  function openPaymentModal(member) {
    activeMember = member;
    paymentTab = 'month';
    selectedMonthKeys = new Set();

    const unpaid = Core.getMemberUnpaidEntries(state, member);
    const owed = Core.getMemberOwed(state, member);

    $('paymentSheetTitle').textContent = 'Payment · ' + member;
    $('maxOwedSpan').textContent = formatPeso(owed);
    $('paymentAmountInput').value = '';
    $('paymentAmountInput').max = String(owed);

    // Quick amount chips
    const chipsEl = $('quickAmountChips');
    chipsEl.innerHTML = '';
    if (unpaid.length > 0) {
      const oldest = unpaid[0];
      const chip1 = document.createElement('button');
      chip1.type = 'button';
      chip1.className = 'btn btn-secondary btn-sm tabular';
      chip1.textContent = oldest.label + ' (' + formatPeso(oldest.remaining) + ')';
      chip1.addEventListener('click', () => {
        $('paymentAmountInput').value = String(oldest.remaining);
        updatePaymentPreview();
      });
      chipsEl.appendChild(chip1);

      if (owed > oldest.remaining) {
        const chipAll = document.createElement('button');
        chipAll.type = 'button';
        chipAll.className = 'btn btn-secondary btn-sm tabular';
        chipAll.textContent = 'Full balance (' + formatPeso(owed) + ')';
        chipAll.addEventListener('click', () => {
          $('paymentAmountInput').value = String(owed);
          updatePaymentPreview();
        });
        chipsEl.appendChild(chipAll);
      }
    }

    // Default-select oldest unpaid month for fast 1-tap payment
    if (unpaid.length > 0) {
      selectedMonthKeys.add(unpaid[0].monthKey);
    }

    switchPaymentTab('month');
    renderUnpaidMonthsChecklist();
    updatePaymentPreview();
    $('paymentModal').classList.add('open');
  }

  function switchPaymentTab(tab) {
    paymentTab = tab;
    $('tabByMonth').classList.toggle('active', tab === 'month');
    $('tabByAmount').classList.toggle('active', tab === 'amount');
    $('paymentByMonthPane').style.display = tab === 'month' ? 'block' : 'none';
    $('paymentByAmountPane').style.display = tab === 'amount' ? 'block' : 'none';
    updatePaymentPreview();
  }

  function renderUnpaidMonthsChecklist() {
    const listEl = $('unpaidMonthsList');
    const unpaid = Core.getMemberUnpaidEntries(state, activeMember);
    listEl.innerHTML = unpaid
      .map((u) => {
        const selected = selectedMonthKeys.has(u.monthKey);
        const sub = u.paid > 0 ? 'Partial · remaining ' + formatPeso(u.remaining) : formatPeso(u.remaining);
        return (
          '<div class="check-row ' + (selected ? 'selected' : '') + '" data-toggle-key="' + escapeHtml(u.monthKey) + '">' +
          '<div class="check-left">' +
          '<div class="check-box">' + (selected ? '✓' : '') + '</div>' +
          '<span style="font-weight:600;text-transform:capitalize;">' + escapeHtml(u.label) + ' ' + escapeHtml(u.monthKey.slice(0, 4)) + '</span>' +
          '</div>' +
          '<span class="tabular muted">' + escapeHtml(sub) + '</span>' +
          '</div>'
        );
      })
      .join('');

    listEl.querySelectorAll('[data-toggle-key]').forEach((row) => {
      row.addEventListener('click', () => {
        const key = row.getAttribute('data-toggle-key');
        if (selectedMonthKeys.has(key)) selectedMonthKeys.delete(key);
        else selectedMonthKeys.add(key);
        renderUnpaidMonthsChecklist();
        updatePaymentPreview();
      });
    });
  }

  function updatePaymentPreview() {
    const errEl = $('paymentError');
    const wrapEl = $('paymentPreviewWrap');
    const boxEl = $('paymentPreviewBox');
    const confirmBtn = $('confirmPaymentBtn');

    let preview;
    if (paymentTab === 'month') {
      preview = Core.previewMonthsPayment(state, activeMember, Array.from(selectedMonthKeys));
    } else {
      const raw = $('paymentAmountInput').value;
      if (!raw) {
        errEl.style.display = 'none';
        wrapEl.style.display = 'none';
        confirmBtn.disabled = true;
        return;
      }
      preview = Core.previewAmountPayment(state, activeMember, Number(raw));
    }

    if (!preview.valid) {
      errEl.textContent = preview.error;
      errEl.style.display = 'block';
      wrapEl.style.display = 'none';
      confirmBtn.disabled = true;
    } else {
      errEl.style.display = 'none';
      wrapEl.style.display = 'block';
      boxEl.textContent = preview.message;
      confirmBtn.disabled = false;
    }
  }

  async function submitPayment() {
    let res;
    if (paymentTab === 'month') {
      const keys = Array.from(selectedMonthKeys);
      res = await runAction(
        () => ({ payment: Core.recordMonthsPayment(state, activeMember, keys) }),
        'recordMonthsPayment',
        { member: activeMember, monthKeys: keys }
      );
    } else {
      const amount = Number($('paymentAmountInput').value);
      res = await runAction(
        () => ({ payment: Core.recordAmountPayment(state, activeMember, amount) }),
        'recordAmountPayment',
        { member: activeMember, amount: amount }
      );
    }

    if (!res) return;
    $('paymentModal').classList.remove('open');
    if (res.payment && res.payment.message) {
      await copyToClipboard(res.payment.message);
      showToast('Copied: "' + res.payment.message + '"');
    } else {
      showToast('Payment recorded');
    }
  }

  // ---------------------------------------------------------------------------
  // Add / Edit Month Modal
  // ---------------------------------------------------------------------------

  function openAddMonthModal() {
    editingMonthKey = null;
    $('monthSheetTitle').textContent = 'Add Billing Month';
    $('monthKeyInput').value = currentMonthKey();
    $('monthKeyInput').disabled = false;
    const latest = state.months[0];
    $('monthTotalInput').value = latest ? String(latest.total) : '';
    $('saveMonthBtn').textContent = 'Save & Copy Accreditation';
    $('monthEditActions').style.display = 'none';
    updateMonthShareHint();
    $('monthModal').classList.add('open');
  }

  function openEditMonthModal(monthKey) {
    const month = state.months.find((m) => m.monthKey === monthKey);
    if (!month) return;
    editingMonthKey = monthKey;
    $('monthSheetTitle').textContent = 'Edit ' + month.label.charAt(0).toUpperCase() + month.label.slice(1);
    $('monthKeyInput').value = month.monthKey;
    $('monthKeyInput').disabled = true;
    $('monthTotalInput').value = String(month.total);
    $('saveMonthBtn').textContent = 'Update Total';
    $('monthEditActions').style.display = 'flex';
    updateMonthShareHint();
    $('monthModal').classList.add('open');
  }

  function updateMonthShareHint() {
    const total = Number($('monthTotalInput').value);
    const div = state.settings.splitDivisor || 5;
    if (total > 0) {
      $('monthShareHint').textContent =
        'Each friend will be charged ' + formatPeso(Math.round(total / div)) + ' (total / ' + div + ').';
    } else {
      $('monthShareHint').textContent = 'Divided by ' + div + ' people.';
    }
  }

  // ---------------------------------------------------------------------------
  // Event Wiring
  // ---------------------------------------------------------------------------

  function bindEvents() {
    // Bottom nav
    document.querySelectorAll('.nav-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const view = btn.getAttribute('data-view');
        document.querySelectorAll('.nav-btn').forEach((b) => b.classList.toggle('active', b === btn));
        document.querySelectorAll('.view').forEach((v) => v.classList.toggle('active', v.id === 'view-' + view));
      });
    });

    // Modal close buttons & backdrop click
    document.querySelectorAll('[data-close-modal]').forEach((btn) => {
      btn.addEventListener('click', () => {
        $(btn.getAttribute('data-close-modal')).classList.remove('open');
      });
    });
    document.querySelectorAll('.modal-backdrop').forEach((bg) => {
      bg.addEventListener('click', (e) => {
        if (e.target === bg) bg.classList.remove('open');
      });
    });

    // Refresh from Google Sheets
    $('syncBtn').addEventListener('click', async () => {
      if (!isCloudConnected()) {
        showToast('Connect Google Apps Script in Settings first.', true);
        return;
      }
      const data = await runAction(() => ({}), 'getState', {});
      if (data) showToast('Synced with Google Sheets');
    });

    // Payment sheet tabs & submit
    $('tabByMonth').addEventListener('click', () => switchPaymentTab('month'));
    $('tabByAmount').addEventListener('click', () => switchPaymentTab('amount'));
    $('paymentAmountInput').addEventListener('input', updatePaymentPreview);
    $('confirmPaymentBtn').addEventListener('click', submitPayment);

    // Month sheet
    $('openAddMonthBtn').addEventListener('click', openAddMonthModal);
    $('matrixAddMonthBtn').addEventListener('click', openAddMonthModal);
    $('monthTotalInput').addEventListener('input', updateMonthShareHint);

    $('monthForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const monthKey = $('monthKeyInput').value;
      const total = Number($('monthTotalInput').value);
      if (!monthKey || !(total > 0)) return;

      if (editingMonthKey) {
        const res = await runAction(
          () => Core.updateMonthTotal(state, editingMonthKey, total),
          'updateMonthTotal',
          { monthKey: editingMonthKey, total: total }
        );
        if (!res) return;
        $('monthModal').classList.remove('open');
        showToast('Month updated');
      } else {
        const res = await runAction(
          () => Core.addMonth(state, { monthKey: monthKey, total: total, source: 'manual' }),
          'addMonth',
          { monthKey: monthKey, total: total, source: 'manual' }
        );
        if (!res) return;
        $('monthModal').classList.remove('open');
        const msg = Core.buildAccreditationMessage(state, monthKey);
        await copyToClipboard(msg);
        showToast('Month added & WhatsApp message copied!');
      }
    });

    $('copyMonthMsgBtn').addEventListener('click', async () => {
      if (!editingMonthKey) return;
      const msg = Core.buildAccreditationMessage(state, editingMonthKey);
      const ok = await copyToClipboard(msg);
      showToast(ok ? 'Message copied!' : 'Copy failed', !ok);
    });

    $('deleteMonthBtn').addEventListener('click', async () => {
      if (!editingMonthKey) return;
      const ok = window.confirm('Delete ' + Core.monthKeyToLabel(editingMonthKey) + ' and its charges?');
      if (!ok) return;
      const key = editingMonthKey;
      const res = await runAction(
        () => {
          Core.deleteMonth(state, key);
          return {};
        },
        'deleteMonth',
        { monthKey: key }
      );
      if (!res) return;
      $('monthModal').classList.remove('open');
      showToast('Month deleted');
    });

    // Settings form
    $('addMemberFieldBtn').addEventListener('click', () => addMemberRow('', ''));

    $('settingsForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const rows = $('membersEditor').querySelectorAll('input');
      const members = [];
      const renameMap = {};
      rows.forEach((inp) => {
        const val = inp.value.trim();
        const orig = inp.getAttribute('data-original-name');
        if (!val) return;
        members.push(val);
        if (orig && orig !== val) renameMap[orig] = val;
      });
      const payload = {
        splitDivisor: Number($('splitDivisorInput').value),
        members: members,
        renameMap: renameMap,
      };
      const res = await runAction(
        () => ({ settings: Core.updateSettings(state, payload) }),
        'updateSettings',
        payload
      );
      if (res) showToast('Settings saved');
    });

    // Cloud config form
    $('cloudForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const apiUrl = $('apiUrlInput').value.trim();
      const apiToken = $('apiTokenInput').value.trim();
      if (!apiUrl || !apiToken) {
        showToast('Enter both the Web App URL and API Token.', true);
        return;
      }
      cloudConfig = { apiUrl: apiUrl, apiToken: apiToken };
      saveCloudConfig();
      const data = await runAction(() => ({}), 'getState', {});
      if (data) {
        showToast('Connected to Google Sheets!');
      }
    });

    $('disconnectCloudBtn').addEventListener('click', () => {
      cloudConfig = { apiUrl: '', apiToken: '' };
      saveCloudConfig();
      renderAll();
      showToast('Switched to Local Mode');
    });

    // Export / Import JSON
    $('exportJsonBtn').addEventListener('click', () => {
      const blob = new Blob([JSON.stringify(state, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'spotify-split-backup.json';
      a.click();
      URL.revokeObjectURL(url);
    });

    $('importJsonBtn').addEventListener('click', () => $('importFileInput').click());
    $('importFileInput').addEventListener('change', (e) => {
      const file = e.target.files && e.target.files[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = () => {
        try {
          const parsed = JSON.parse(String(reader.result));
          if (!parsed || !parsed.settings || !Array.isArray(parsed.months)) {
            throw new Error('Invalid backup file.');
          }
          state = parsed;
          saveLocalState();
          renderAll();
          showToast('Backup imported (local)');
        } catch (err) {
          showToast(err.message || 'Import failed', true);
        }
      };
      reader.readAsText(file);
      e.target.value = '';
    });
  }

  // ---------------------------------------------------------------------------
  // Boot
  // ---------------------------------------------------------------------------

  async function init() {
    bindEvents();
    renderAll();

    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.register('./sw.js').catch(() => {});
    }

    if (isCloudConnected()) {
      await runAction(() => ({}), 'getState', {});
    }
  }

  init();
})();
