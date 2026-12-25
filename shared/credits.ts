// Credit types and the pricing rule shared by the website and the Worker.

export type RateUnit = 'job' | 'minute' | '1000_chars';

export interface Rate {
  operation: string;
  label: string;
  credits: number;
  unit: RateUnit;
  /** 0 when only Purchased Credits can pay for it. */
  dailyAllowed: number;
  /** 1 when the operation needs the render server. */
  needsServer: number;
}

export interface Wallet {
  daily: number;
  purchased: number;
  dailyAllowance: number;
  spentToday: number;
  spendingLimit: number | null;
  resetsInSeconds: number;
  /** 0 until the account qualifies for Daily Credits. */
  eligible: number;
  /** Daily Credits still spendable today across all users. */
  freeLeft: number;
}

export interface LedgerEntry {
  seq: number;
  bucket: 'daily' | 'purchased';
  amount: number;
  balanceAfter: number;
  type: 'daily_reset' | 'purchase' | 'reserve' | 'release' | 'adjustment';
  createdAt: number;
}

export interface UsageEntry {
  seq: number;
  label: string;
  source: 'web' | 'mcp' | 'system';
  credits: number;
  createdAt: number;
}

export interface Estimate {
  lines: { operation: string; label: string; credits: number }[];
  total: number;
  fromDaily: number;
  fromPurchased: number;
  /** null when the job can run, otherwise why it cannot. */
  blockedBy:
    | 'rendering_disabled'
    | 'insufficient_credits'
    | 'needs_purchased'
    | 'spending_limit'
    | null;
}

export const MAX_SECONDS = 24 * 60 * 60;
export const MAX_CHARACTERS = 1_000_000;
export const MAX_SPENDING_LIMIT = 1_000_000;

/** The largest quantity accepted for a unit; job prices take no quantity. */
export function maxQuantity(unit: RateUnit): number {
  return unit === 'minute' ? MAX_SECONDS : unit === '1000_chars' ? MAX_CHARACTERS : 1;
}

/**
 * Credits for one operation. `quantity` is whole seconds for per-minute rates and
 * characters for per-1,000 rates. Partial units are charged proportionally and each
 * operation is rounded up to a whole Credit.
 */
export function priceFor(rate: Pick<Rate, 'credits' | 'unit'>, quantity = 1): number {
  if (!Number.isInteger(quantity) || quantity < 1 || quantity > maxQuantity(rate.unit)) {
    throw new RangeError('quantity out of range');
  }
  if (rate.unit === 'job') return rate.credits;
  return Math.ceil((quantity * rate.credits) / (rate.unit === 'minute' ? 60 : 1000));
}
