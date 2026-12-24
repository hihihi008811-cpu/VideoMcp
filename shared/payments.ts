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
  amountVnd: number;
  credits: number;
  /** 'expired' is only a label: a late transfer is still credited. */
  status: 'pending' | 'expired' | 'paid';
  createdAt: number;
  transfer: Transfer | null;
}
