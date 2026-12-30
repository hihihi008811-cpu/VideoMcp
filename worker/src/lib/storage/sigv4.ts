// AWS Signature Version 4, which S3-compatible APIs require. WebCrypto only.

const encoder = new TextEncoder();

const hex = (bytes: ArrayBuffer) =>
  Array.from(new Uint8Array(bytes), (byte) => byte.toString(16).padStart(2, '0')).join('');

/** Lets a body be streamed without hashing it first. HTTPS still protects it on the way. */
export const UNSIGNED_PAYLOAD = 'UNSIGNED-PAYLOAD';

export const sha256Hex = async (text: string) =>
  hex(await crypto.subtle.digest('SHA-256', encoder.encode(text)));

async function hmac(key: ArrayBuffer | ArrayBufferView, data: string): Promise<ArrayBuffer> {
  const imported = await crypto.subtle.importKey(
    'raw',
    key,
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  return crypto.subtle.sign('HMAC', imported, encoder.encode(data));
}

/** URI encoding as S3 wants it: everything but A-Z a-z 0-9 - . _ ~ */
export const encode = (value: string) =>
  encodeURIComponent(value).replace(
    /[!'()*]/g,
    (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`,
  );

export const encodePath = (path: string) => path.split('/').map(encode).join('/');

const byCode = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

export const queryString = (query: [string, string][]) =>
  query
    .map(([name, value]) => [encode(name), encode(value)] as const)
    .sort(([a, x], [b, y]) => byCode(a, b) || byCode(x, y))
    .map(([name, value]) => `${name}=${value}`)
    .join('&');

export interface SignInput {
  method: string;
  host: string;
  /** Already encoded, starting with "/". */
  path: string;
  query: [string, string][];
  /** Further headers to sign. host, x-amz-date and x-amz-content-sha256 are added. */
  headers: Record<string, string>;
  payloadHash: string;
  keyId: string;
  secret: string;
  region: string;
  at: Date;
}

/** The headers to send with the request, Authorization among them. */
export async function sign(input: SignInput): Promise<Record<string, string>> {
  const date = input.at.toISOString().replace(/[-:]|\.\d{3}/g, '');
  const day = date.slice(0, 8);
  const headers: Record<string, string> = {
    ...input.headers,
    'x-amz-content-sha256': input.payloadHash,
    'x-amz-date': date,
  };
  const signed = Object.entries({ ...headers, host: input.host })
    .map(([name, value]) => [name.toLowerCase(), value.trim().replace(/\s+/g, ' ')] as const)
    .sort(([a], [b]) => byCode(a, b));
  const names = signed.map(([name]) => name).join(';');
  const canonical = [
    input.method,
    input.path,
    queryString(input.query),
    signed.map(([name, value]) => `${name}:${value}\n`).join(''),
    names,
    input.payloadHash,
  ].join('\n');
  const scope = `${day}/${input.region}/s3/aws4_request`;
  const toSign = ['AWS4-HMAC-SHA256', date, scope, await sha256Hex(canonical)].join('\n');
  let key = await hmac(encoder.encode(`AWS4${input.secret}`), day);
  for (const step of [input.region, 's3', 'aws4_request']) key = await hmac(key, step);
  return {
    ...headers,
    authorization: `AWS4-HMAC-SHA256 Credential=${input.keyId}/${scope}, SignedHeaders=${names}, Signature=${hex(await hmac(key, toSign))}`,
  };
}
