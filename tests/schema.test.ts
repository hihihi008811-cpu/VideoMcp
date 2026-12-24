import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createTestDb } from './d1';

function seeded() {
  const { sqlite } = createTestDb();
  sqlite.exec(`INSERT INTO users (id, email, display_name, password_hash, password_salt,
    created_at, updated_at) VALUES ('u', 'u@example.com', 'U', 'h', 's', 1, 1)`);
  return sqlite;
}

test('all required tables exist', () => {
  const names = seeded()
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
    .all()
    .map((row) => row.name);
  for (const table of [
    'users', 'sessions', 'projects', 'assets', 'video_jobs', 'voice_providers', 'voice_models',
    'voice_profiles', 'credit_wallets', 'credit_ledger', 'credit_reservations',
    'payment_orders', 'mcp_tokens', 'usage_logs',
  ]) {
    assert.ok(names.includes(table), `missing table ${table}`);
  }
});

test('balances can never go negative', () => {
  const db = seeded();
  db.exec(`INSERT INTO credit_wallets (user_id, daily_balance, daily_date, purchased_balance,
    updated_at) VALUES ('u', 100, '2026-12-23', 0, 1)`);
  assert.throws(() => db.exec('UPDATE credit_wallets SET daily_balance = daily_balance - 101'), /CHECK/);
  assert.throws(() => db.exec('UPDATE credit_wallets SET purchased_balance = -1'), /CHECK/);
});

test('the credit ledger is append-only and idempotent', () => {
  const db = seeded();
  const insert = (id: string) =>
    db.exec(`INSERT INTO credit_ledger (id, user_id, bucket, amount, balance_after, entry_type,
      idempotency_key, created_at) VALUES ('${id}', 'u', 'daily', 100, 100, 'daily_reset', 'once', 1)`);
  insert('a');
  assert.throws(() => insert('b'), /UNIQUE/);
  assert.throws(() => db.exec('UPDATE credit_ledger SET amount = 999'), /append-only/);
  assert.throws(() => db.exec('DELETE FROM credit_ledger'), /append-only/);
});

test('a bank transaction is recorded once and pays one order', () => {
  const db = seeded();
  const record = () =>
    db.exec(`INSERT INTO bank_transactions (sepay_id, amount_vnd, content, reference, outcome,
      received_at) VALUES (9, 1, '', '', 'no_order', 1)`);
  record();
  assert.throws(record, /UNIQUE/);
  const order = (id: string) =>
    db.exec(`INSERT INTO payment_orders (id, user_id, payment_code, amount_vnd, credits,
      bank_transaction_id, created_at, expires_at) VALUES ('${id}', 'u', '${id}', 1, 1, 9, 1, 2)`);
  order('a');
  assert.throws(() => order('b'), /UNIQUE/);
});

test('one underlying voice cannot be listed twice', () => {
  const db = seeded();
  db.exec("INSERT INTO voice_providers (id, name, kind, created_at) VALUES ('p', 'P', 'api', 1)");
  db.exec("INSERT INTO voice_models (id, provider_id, name, version) VALUES ('m', 'p', 'M', '1')");
  const insert = (id: string, name: string) =>
    db.exec(`INSERT INTO voice_profiles (id, model_id, external_voice_id, display_name, language)
      VALUES ('${id}', 'm', 'same-voice', '${name}', 'vi')`);
  insert('a', 'First');
  assert.throws(() => insert('b', 'Second'), /UNIQUE/);
});
