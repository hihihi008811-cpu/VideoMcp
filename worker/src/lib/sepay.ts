// SePay webhook verification and the VietQR image address.
// https://developer.sepay.vn/vi/sepay-webhooks/xac-thuc
import { constantTimeEqual, hmacHex } from './crypto';

/** SePay's sample code rejects deliveries more than five minutes old. */
const TOLERANCE_SECONDS = 300;

export const PAYMENT_PREFIX = 'VMC';
const CODE = new RegExp(`${PAYMENT_PREFIX}\\d{10}`, 'i');

export async function verifySignature(
  secret: string,
  rawBody: string,
  signature: string,
  timestamp: string,
  at: number,
): Promise<boolean> {
  if (!/^\d{1,12}$/.test(timestamp) || Math.abs(at - Number(timestamp)) > TOLERANCE_SECONDS) {
    return false;
  }
  const expected = `sha256=${await hmacHex(secret, `${timestamp}.${rawBody}`)}`;
  return constantTimeEqual(signature, expected);
}

export interface Transaction {
  id: number;
  incoming: boolean;
  amount: number;
  accounts: string[];
  content: string;
  reference: string;
  code: string | null;
}

/** Returns null when required fields are missing or have the wrong type. */
export function parseTransaction(rawBody: string): Transaction | null {
  let body: any;
  try {
    body = JSON.parse(rawBody);
  } catch {
    return null;
  }
  if (!Number.isSafeInteger(body?.id) || !Number.isSafeInteger(body?.transferAmount)) return null;
  const text = (value: unknown) => (typeof value === 'string' ? value.slice(0, 500) : '');
  const content = text(body.content);
  // Trust our own pattern over SePay's `code` setting, which may be configured differently.
  const code = CODE.exec(text(body.code)) ?? CODE.exec(content);
  return {
    id: body.id,
    incoming: body.transferType === 'in',
    amount: body.transferAmount,
    accounts: [text(body.accountNumber), text(body.subAccount)],
    content,
    reference: text(body.referenceCode),
    code: code ? code[0].toUpperCase() : null,
  };
}

/** VietinBank only reports transfers whose description contains SEVQR. */
export function transferContent(bank: string, code: string): string {
  return /vietinbank|^icb$/i.test(bank) ? `SEVQR ${code}` : code;
}

export function qrUrl(bank: string, account: string, amount: number, content: string): string {
  const query = new URLSearchParams({
    acc: account,
    bank,
    amount: String(amount),
    des: content,
    template: 'compact',
  });
  return `https://vietqr.app/img?${query.toString().replace(/\+/g, '%20')}`;
}
