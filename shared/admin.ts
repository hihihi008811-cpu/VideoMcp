export interface AdminOverview {
  active: number;
  suspended: number;
  newThisWeek: number;
  /** Bought Credits that nobody has spent yet. */
  purchasedHeld: number;
  paymentsWaiting: number;
  vndThisMonth: number;
}

export interface AdminUser {
  id: string;
  email: string;
  displayName: string;
  role: 'user' | 'admin';
  status: 'active' | 'suspended';
  createdAt: number;
  purchased: number;
  videos: number;
}

export interface AdminAction {
  id: string;
  action: 'suspend' | 'restore' | 'reset_link' | 'reset_used' | 'credits';
  detail: string;
  adminEmail: string;
  userEmail: string;
  createdAt: number;
}

export interface AdminPeople {
  overview: AdminOverview;
  users: AdminUser[];
  actions: AdminAction[];
}

export const REASON_MIN = 3;
export const REASON_MAX = 200;
export const MAX_ADJUSTMENT = 1_000_000;
export const RESET_MINUTES = 60;
