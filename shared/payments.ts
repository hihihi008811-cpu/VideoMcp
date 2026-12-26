export interface CreditPackage {
  id: string;
  amountVnd: number;
  credits: number;
}

export interface Transfer {
  bank: string;
  account: string;
  accountName: string;
  /** Must be typed into the bank transfer exactly, or the payment cannot be matched. */
  content: string;
  qrUrl: string;
}

export interface Order {
  id: string;
  /** The order's own code, also shown to the admin. */
  code: string;
  amountVnd: number;
  credits: number;
  /**
   * 'expired' and 'review' are labels on a pending order: 'review' means the buyer said they
   * paid. Money that arrives late can still be approved.
   */
  status: 'pending' | 'expired' | 'review' | 'paid' | 'rejected';
  createdAt: number;
  transfer: Transfer | null;
  /** Why the admin rejected it. */
  rejectReason: string | null;
}

export interface AdminOrder {
  id: string;
  code: string;
  amountVnd: number;
  credits: number;
  status: 'pending' | 'paid' | 'rejected';
  createdAt: number;
  claimedAt: number | null;
  email: string;
  accountActive: number;
}

export interface Review {
  id: string;
  code: string;
  email: string;
  decision: 'approved' | 'rejected';
  source: 'admin' | 'sepay';
  adminEmail: string | null;
  amountVnd: number;
  receivedVnd: number | null;
  bankReference: string | null;
  note: string;
  createdAt: number;
}
