// Figures behind the admin-only "VPS readiness" page.

export interface VpsMonth {
  /** Vietnam calendar month, YYYY-MM. */
  month: string;
  payingCustomers: number;
  returningCustomers: number;
  revenueVnd: number;
  /** null until the admin records it. */
  expensesVnd: number | null;
  renderMinutes: number;
  payingRenderMinutes: number;
  renderPeople: number;
}

export interface VpsCheck {
  id: 'average' | 'stable' | 'recurring' | 'costs' | 'demand' | 'reserve';
  label: string;
  passed: boolean;
  detail: string;
}

export interface VpsSettings {
  monthlyCostVnd: number;
  requiredMonths: number;
  reserveMonths: number;
  minAverageCustomers: number;
  minMonthCustomers: number;
  minReturningPercent: number;
  minRenderMinutes: number;
}

export interface VpsReport {
  /** The last complete months, oldest first. Only these are judged. */
  months: VpsMonth[];
  /** The month in progress, shown for information. */
  current: VpsMonth;
  checks: VpsCheck[];
  /** True only advises the admin to consider a server. Nothing is bought or rented. */
  recommended: boolean;
  settings: VpsSettings;
  reserve: { amountVnd: number; recordedAt: number } | null;
  decision: { decision: 'approved' | 'revoked'; at: number; note: string } | null;
  renderingEnabled: boolean;
}

/** Limits on one render request, the demand signal collected while there is no server. */
export const DEMAND_RESOLUTIONS = ['720p', '1080p'] as const;
export const DEMAND_MAX_MINUTES = 60;
