'use strict';

const assert = require('assert');
const Core = require('../core.js');

let passed = 0;

function test(name, fn) {
  fn();
  passed++;
  console.log('  PASS:', name);
}

console.log('Running Spotify Split core unit tests...\n');

test('splits monthly charge by 5 and builds exact accreditation message', () => {
  const state = Core.createInitialState(['xx', 'yy', 'zz', 'ww'], 5);
  Core.addMonth(state, { monthKey: '2026-09', total: 11000, source: 'gmail' });

  assert.strictEqual(state.months[0].share, 2200);
  assert.strictEqual(Core.getMemberOwed(state, 'xx'), 2200);

  // Simulate partial payment on xx ($500 paid -> owes 1700) and ww paid in full
  Core.recordAmountPayment(state, 'xx', 500);
  Core.recordMonthsPayment(state, 'ww', ['2026-09']);

  const msg = Core.buildAccreditationMessage(state, '2026-09');
  assert.strictEqual(
    msg,
    'Acreditó septiembre - 11000$. Deben:\nxx - 1700\nyy - 2200\nzz - 2200'
  );
});

test('formats multi-month payment messages in natural Spanish', () => {
  const state = Core.createInitialState(['Juan', 'Ana', 'Luis', 'Sofi'], 5);
  Core.addMonth(state, { monthKey: '2026-03', total: 10000 });
  Core.addMonth(state, { monthKey: '2026-04', total: 10000 });
  Core.addMonth(state, { monthKey: '2026-05', total: 11000 });

  // 3 months
  const p3 = Core.recordMonthsPayment(state, 'Juan', ['2026-05', '2026-03', '2026-04']);
  assert.strictEqual(p3.amount, 6200);
  assert.strictEqual(p3.message, 'Juan pagó marzo, abril y mayo');
  assert.strictEqual(Core.getMemberOwed(state, 'Juan'), 0);

  // 2 months
  const p2 = Core.recordMonthsPayment(state, 'Ana', ['2026-03', '2026-04']);
  assert.strictEqual(p2.message, 'Ana pagó marzo y abril');

  // 1 month
  const p1 = Core.recordMonthsPayment(state, 'Luis', ['2026-03']);
  assert.strictEqual(p1.message, 'Luis pagó marzo');
});

test('blocks advance payments above current owed balance', () => {
  const state = Core.createInitialState(['Juan', 'Ana', 'Luis', 'Sofi'], 5);
  Core.addMonth(state, { monthKey: '2026-09', total: 11000 }); // 2200 each

  const previewOver = Core.previewAmountPayment(state, 'Juan', 2201);
  assert.strictEqual(previewOver.valid, false);
  assert.ok(previewOver.error.includes('Advance payments are disabled'));

  assert.throws(() => Core.recordAmountPayment(state, 'Juan', 5000), /Advance payments are disabled/);

  Core.recordAmountPayment(state, 'Juan', 2200);
  assert.strictEqual(Core.getMemberOwed(state, 'Juan'), 0);
  assert.throws(() => Core.recordAmountPayment(state, 'Juan', 100), /no pending balance/);
});

test('allocates partial payments FIFO across months and reports remaining debt', () => {
  const state = Core.createInitialState(['Juan', 'Ana', 'Luis', 'Sofi'], 5);
  Core.addMonth(state, { monthKey: '2026-03', total: 10000 }); // 2000
  Core.addMonth(state, { monthKey: '2026-04', total: 11000 }); // 2200

  const p1 = Core.recordAmountPayment(state, 'Juan', 2500);
  assert.strictEqual(p1.message, 'Juan pagó marzo y abonó $500 de abril (debe $1700)');
  assert.strictEqual(Core.getMemberOwed(state, 'Juan'), 1700);

  const p2 = Core.recordAmountPayment(state, 'Juan', 1700);
  assert.strictEqual(p2.message, 'Juan pagó abril');
  assert.strictEqual(Core.getMemberOwed(state, 'Juan'), 0);
});

test('toggleMonthCell marks unpaid cell paid and reverts paid cell to unpaid', () => {
  const state = Core.createInitialState(['Juan', 'Ana', 'Luis', 'Sofi'], 5);
  Core.addMonth(state, { monthKey: '2026-08', total: 10000 });

  const paidRes = Core.toggleMonthCell(state, 'Juan', '2026-08');
  assert.strictEqual(paidRes.action, 'paid');
  assert.strictEqual(paidRes.payment.message, 'Juan pagó agosto');
  assert.strictEqual(Core.getMemberOwed(state, 'Juan'), 0);

  const undoRes = Core.toggleMonthCell(state, 'Juan', '2026-08');
  assert.strictEqual(undoRes.action, 'unpaid');
  assert.strictEqual(Core.getMemberOwed(state, 'Juan'), 2000);
});

test('extractSpotifyAmountFromEmail parses Mercado Pago ARS formats and rejects failures', () => {
  assert.strictEqual(
    Core.extractSpotifyAmountFromEmail('Pagaste $ 11.000 en Spotify', 'Tu pago fue aprobado.'),
    11000
  );
  assert.strictEqual(
    Core.extractSpotifyAmountFromEmail('Tu pago en Spotify', 'Monto total: ARS 12.450,00'),
    12450
  );
  assert.strictEqual(
    Core.extractSpotifyAmountFromEmail('Débito Spotify', 'Se debitó $9.850,40 de tu cuenta.'),
    9850
  );
  assert.strictEqual(
    Core.extractSpotifyAmountFromEmail('Pagaste $ 11.000 en Spotify', 'Tu pago fue rechazado por saldo insuficiente.'),
    null
  );
  assert.strictEqual(
    Core.extractSpotifyAmountFromEmail('Pagaste $ 15.000 en Rappi', 'Gracias por tu compra.'),
    null
  );
});

test('renaming a friend preserves existing ledger balances', () => {
  const state = Core.createInitialState(['Amigo 1', 'Amigo 2', 'Amigo 3', 'Amigo 4'], 5);
  Core.addMonth(state, { monthKey: '2026-09', total: 10000 });

  Core.updateSettings(state, {
    members: ['Santi', 'Amigo 2', 'Amigo 3', 'Amigo 4'],
    renameMap: { 'Amigo 1': 'Santi' },
  });

  assert.strictEqual(Core.getMemberOwed(state, 'Santi'), 2000);
  const msg = Core.buildAccreditationMessage(state, '2026-09');
  assert.ok(msg.includes('Santi - 2000'));
  assert.ok(!msg.includes('Amigo 1'));
});

test('shows Todos al día when nobody owes anything', () => {
  const state = Core.createInitialState(['Juan', 'Ana', 'Luis', 'Sofi'], 5);
  Core.addMonth(state, { monthKey: '2026-09', total: 10000 });
  ['Juan', 'Ana', 'Luis', 'Sofi'].forEach((m) => Core.recordMonthsPayment(state, m, ['2026-09']));
  assert.strictEqual(
    Core.buildAccreditationMessage(state, '2026-09'),
    'Acreditó septiembre - 10000$. Todos al día.'
  );
});

console.log('\nAll ' + passed + ' tests passed.');
