// The VPS acquisition policy (PROJECT_MANIFEST.md). This code only reports figures and
// records a person's decision. It has no way to buy, rent or provision anything.
import type { VpsMonth, VpsReport, VpsSettings } from '../../../shared/vps';
import { renderingEnabled } from './credits';
import { ApiError, now } from './http';
import { vietnamDay } from './vietnamTime';

/** A reserve figure older than this no longer counts. */
const RESERVE_MAX_AGE = 45 * 86_400;
/** SQL for the Vietnam month (UTC+7) of a Unix time column. */
const monthOf = (column: string) => `strftime('%Y-%m', ${column} + 25200, 'unixepoch')`;

/** 'YYYY-MM' the given number of months before the Vietnam month of `at`. */
export function monthsBefore(at: number, count: number): string {
  const [year, month] = vietnamDay(at).split('-').map(Number) as [number, number];
  return new Date(Date.UTC(year, month - 1 - count, 1)).toISOString().slice(0, 7);
}

const dong = (amount: number) => `${Math.round(amount).toLocaleString('en-US')} VND`;
const average = (values: number[]) => values.reduce((sum, v) => sum + v, 0) / values.length;

async function getSettings(db: D1Database): Promise<VpsSettings> {
  const { results } = await db
    .prepare(`SELECT key, value FROM app_settings WHERE key LIKE 'vps\\_%' ESCAPE '\\'`)
    .all<{ key: string; value: number }>();
  const value = (key: string) => {
    const row = results.find((item) => item.key === key);
    if (!row) throw new Error(`missing setting ${key}`);
    return row.value;
  };
  // The policy's bounds hold even if a stored value was edited by hand.
  return {
    monthlyCostVnd: value('vps_monthly_cost_vnd'),
    requiredMonths: Math.min(5, Math.max(4, value('vps_required_months'))),
    reserveMonths: Math.min(3, Math.max(2, value('vps_reserve_months'))),
    minAverageCustomers: Math.max(20, value('vps_min_average_customers')),
    minMonthCustomers: value('vps_min_month_customers'),
    minReturningPercent: value('vps_min_returning_percent'),
    minRenderMinutes: value('vps_min_render_minutes'),
  };
}

/** One row per month from `first` to the current one. Admin accounts are not counted. */
async function getMonths(db: D1Database, at: number, count: number): Promise<VpsMonth[]> {
  const first = monthsBefore(at, count);
  const [sales, demand, expenses] = await Promise.all([
    db
      .prepare(
        `SELECT ${monthOf('p.paid_at')} AS month,
           COUNT(DISTINCT p.user_id) AS customers,
           COUNT(DISTINCT CASE WHEN EXISTS (
             SELECT 1 FROM payment_orders q WHERE q.user_id = p.user_id AND q.status = 'paid'
               AND ${monthOf('q.paid_at')} < ${monthOf('p.paid_at')}
           ) THEN p.user_id END) AS repeatCustomers,
           SUM(p.amount_vnd) AS revenue
         FROM payment_orders p JOIN users u ON u.id = p.user_id
         WHERE p.status = 'paid' AND u.role <> 'admin' AND ${monthOf('p.paid_at')} >= ?1
         GROUP BY 1`,
      )
      .bind(first)
      .all<{ month: string; customers: number; repeatCustomers: number; revenue: number }>(),
    db
      .prepare(
        `SELECT substr(d.day, 1, 7) AS month, SUM(d.minutes) AS minutes,
           COUNT(DISTINCT d.user_id) AS people,
           SUM(CASE WHEN EXISTS (SELECT 1 FROM payment_orders p
             WHERE p.user_id = d.user_id AND p.status = 'paid') THEN d.minutes ELSE 0 END) AS paying
         FROM render_demand d JOIN users u ON u.id = d.user_id
         WHERE u.role <> 'admin' AND substr(d.day, 1, 7) >= ?1
         GROUP BY 1`,
      )
      .bind(first)
      .all<{ month: string; minutes: number; people: number; paying: number }>(),
    db
      .prepare('SELECT month, amount_vnd AS amount FROM monthly_expenses WHERE month >= ?1')
      .bind(first)
      .all<{ month: string; amount: number }>(),
  ]);

  return Array.from({ length: count + 1 }, (_, index) => {
    const month = monthsBefore(at, count - index);
    const sale = sales.results.find((row) => row.month === month);
    const wanted = demand.results.find((row) => row.month === month);
    return {
      month,
      payingCustomers: sale?.customers ?? 0,
      returningCustomers: sale?.repeatCustomers ?? 0,
      revenueVnd: sale?.revenue ?? 0,
      expensesVnd: expenses.results.find((row) => row.month === month)?.amount ?? null,
      renderMinutes: wanted?.minutes ?? 0,
      payingRenderMinutes: wanted?.paying ?? 0,
      renderPeople: wanted?.people ?? 0,
    };
  });
}

export async function vpsReport(db: D1Database, at = now()): Promise<VpsReport> {
  const settings = await getSettings(db);
  const all = await getMonths(db, at, settings.requiredMonths);
  const current = all[all.length - 1]!;
  const months = all.slice(0, -1);
  const n = months.length;

  const reserve = await db
    .prepare(
      `SELECT amount_vnd AS amountVnd, recorded_at AS recordedAt FROM cash_reserves
       ORDER BY recorded_at DESC, rowid DESC LIMIT 1`,
    )
    .first<{ amountVnd: number; recordedAt: number }>();
  const decision = await db
    .prepare(
      'SELECT decision, created_at AS at, note FROM vps_decisions ORDER BY rowid DESC LIMIT 1',
    )
    .first<NonNullable<VpsReport['decision']>>();

  const customers = average(months.map((m) => m.payingCustomers));
  const lowest = Math.min(...months.map((m) => m.payingCustomers));
  const totalCustomers = months.reduce((sum, m) => sum + m.payingCustomers, 0);
  const returning = months.reduce((sum, m) => sum + m.returningCustomers, 0);
  const returningPercent = totalCustomers ? Math.floor((100 * returning) / totalCustomers) : 0;
  const soldEveryMonth = months.every((m) => m.revenueVnd > 0);
  const missing = months.filter((m) => m.expensesVnd === null).map((m) => m.month);
  const revenue = average(months.map((m) => m.revenueVnd));
  const spending = average(months.map((m) => m.expensesVnd ?? 0));
  const minutes = average(months.map((m) => m.payingRenderMinutes));
  const askedEveryMonth = months.every((m) => m.payingRenderMinutes > 0);
  const needed = settings.monthlyCostVnd * settings.reserveMonths;
  const fresh = reserve !== null && at - reserve.recordedAt <= RESERVE_MAX_AGE;

  const checks: VpsReport['checks'] = [
    {
      id: 'average',
      label: `Average of ${settings.minAverageCustomers}+ paying customers over ${n} months`,
      passed: customers >= settings.minAverageCustomers,
      detail: `Average is ${customers.toFixed(1)}.`,
    },
    {
      id: 'stable',
      label: `Every month has ${settings.minMonthCustomers}+ paying customers`,
      passed: lowest >= settings.minMonthCustomers,
      detail: `Lowest month had ${lowest}.`,
    },
    {
      id: 'recurring',
      label: `Recurring revenue: sales every month, ${settings.minReturningPercent}%+ returning`,
      passed: soldEveryMonth && returningPercent >= settings.minReturningPercent,
      detail: `${returningPercent}% were returning customers.${
        soldEveryMonth ? '' : ' Some months had no sales.'
      }`,
    },
    {
      id: 'costs',
      label: 'Revenue covers operating costs plus the server',
      passed: missing.length === 0 && revenue >= spending + settings.monthlyCostVnd,
      detail: missing.length
        ? `Record expenses for ${missing.join(', ')}.`
        : `Average revenue ${dong(revenue)}; costs ${dong(spending)} plus server ${dong(
            settings.monthlyCostVnd,
          )}.`,
    },
    {
      id: 'demand',
      label: `Paying customers ask for ${settings.minRenderMinutes}+ render minutes a month`,
      passed: askedEveryMonth && minutes >= settings.minRenderMinutes,
      detail: `Average is ${Math.floor(minutes)} minutes.${
        askedEveryMonth ? '' : ' Some months had no requests.'
      }`,
    },
    {
      id: 'reserve',
      label: `Cash reserve covers ${settings.reserveMonths} months of server cost`,
      passed: fresh && reserve.amountVnd >= needed,
      detail: !reserve
        ? `No reserve recorded. Needs ${dong(needed)}.`
        : !fresh
          ? 'The recorded reserve is more than 45 days old. Record it again.'
          : `${dong(reserve.amountVnd)} set aside; needs ${dong(needed)}.`,
    },
  ];

  return {
    months,
    current,
    checks,
    recommended: checks.every((check) => check.passed),
    settings,
    reserve,
    decision,
    renderingEnabled: await renderingEnabled(db),
  };
}

const MAX_AMOUNT = 100_000_000_000;

function wholeAmount(value: unknown, min = 0): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > MAX_AMOUNT) {
    throw new ApiError(400, 'invalid_amount', 'Enter a whole amount in VND.');
  }
  return value;
}

export async function recordExpense(
  db: D1Database,
  adminId: string,
  input: { month: unknown; amountVnd: unknown; note: unknown },
  at = now(),
): Promise<void> {
  const { month } = input;
  if (
    typeof month !== 'string' ||
    !/^20\d\d-(0[1-9]|1[0-2])$/.test(month) ||
    month > vietnamDay(at).slice(0, 7)
  ) {
    throw new ApiError(400, 'invalid_month', 'Choose this month or an earlier one (YYYY-MM).');
  }
  await db
    .prepare(
      `INSERT INTO monthly_expenses (month, amount_vnd, note, updated_by, updated_at)
       VALUES (?1, ?2, ?3, ?4, ?5)
       ON CONFLICT (month) DO UPDATE SET amount_vnd = excluded.amount_vnd, note = excluded.note,
         updated_by = excluded.updated_by, updated_at = excluded.updated_at`,
    )
    .bind(month, wholeAmount(input.amountVnd), noteText(input.note), adminId, at)
    .run();
}

const noteText = (value: unknown) => (typeof value === 'string' ? value.trim().slice(0, 500) : '');

export async function recordReserve(
  db: D1Database,
  adminId: string,
  amountVnd: unknown,
  at = now(),
): Promise<void> {
  await db
    .prepare('INSERT INTO cash_reserves (id, amount_vnd, recorded_by, recorded_at) VALUES (?, ?, ?, ?)')
    .bind(crypto.randomUUID(), wholeAmount(amountVnd), adminId, at)
    .run();
}

export async function setVpsCost(db: D1Database, amountVnd: unknown): Promise<void> {
  await db
    .prepare(`UPDATE app_settings SET value = ? WHERE key = 'vps_monthly_cost_vnd'`)
    .bind(wholeAmount(amountVnd, 100_000))
    .run();
}

/**
 * Records that the admin approves getting a server. It buys nothing and does not switch
 * rendering on: that waits for a server that exists.
 */
export async function approveVps(
  db: D1Database,
  adminId: string,
  note: unknown,
  at = now(),
): Promise<void> {
  const report = await vpsReport(db, at);
  if (report.decision?.decision === 'approved') {
    throw new ApiError(409, 'already_approved', 'An approval is already recorded.');
  }
  if (!report.recommended) {
    throw new ApiError(409, 'not_ready', 'The policy conditions are not all met yet.');
  }
  await db
    .prepare(
      `INSERT INTO vps_decisions (id, decision, admin_id, note, snapshot_json, created_at)
       VALUES (?, 'approved', ?, ?, ?, ?)`,
    )
    .bind(crypto.randomUUID(), adminId, noteText(note), JSON.stringify(report), at)
    .run();
}

/** Withdraws the approval and switches rendering off. Always allowed. */
export async function revokeVps(
  db: D1Database,
  adminId: string,
  note: unknown,
  at = now(),
): Promise<void> {
  await db.batch([
    db
      .prepare(
        `INSERT INTO vps_decisions (id, decision, admin_id, note, snapshot_json, created_at)
         VALUES (?, 'revoked', ?, ?, '{}', ?)`,
      )
      .bind(crypto.randomUUID(), adminId, noteText(note), at),
    db.prepare(`UPDATE app_settings SET value = 0 WHERE key = 'rendering_enabled'`),
  ]);
}
