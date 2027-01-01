// A stand-in for Backblaze B2's S3-compatible API, held in memory. It checks each request's
// signature with its own code (node:crypto, not the app's), keeps every version of a file the
// way B2 does, and can be told to misbehave.
import { createHash, createHmac, randomUUID } from 'node:crypto';

export const B2_ENV = {
  STORAGE_PROVIDER: 'b2',
  B2_ENDPOINT: 'https://s3.us-west-004.backblazeb2.com',
  B2_REGION: 'us-west-004',
  B2_BUCKET: 'videomcp-test',
  B2_KEY_ID: '004aaaabbbbccccdddd',
  B2_APPLICATION_KEY: 'K004-not-a-real-secret-value',
};

const MIN_PART = 5 * 1024 * 1024;

interface Version {
  id: string;
  /** null: a delete marker. */
  data: Buffer | null;
  type: string;
}

interface Upload {
  key: string;
  type: string;
  parts: Map<number, { data: Buffer; etag: string }>;
  /** Milliseconds. */
  started: number;
}

const hash = (algorithm: string, data: string | Buffer) =>
  createHash(algorithm).update(data).digest('hex');
const hmac = (key: string | Buffer, data: string) => createHmac('sha256', key).update(data).digest();
const rfc3986 = (value: string) =>
  encodeURIComponent(value).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);

const xml = (body: string, status = 200) =>
  new Response(`<?xml version="1.0" encoding="UTF-8"?>\n${body}`, {
    status,
    headers: { 'content-type': 'application/xml' },
  });
const refuse = (status: number, code: string) =>
  xml(`<Error><Code>${code}</Code><Message>${code}</Message></Error>`, status);

export function fakeB2() {
  const files = new Map<string, Version[]>();
  const uploads = new Map<string, Upload>();
  const control = {
    /** Operations answered with AccessDenied. */
    deny: new Set<string>(),
    /** Operations that fail once with a server error. */
    failOnce: new Set<string>(),
    down: false,
    /** Answer a range request with the whole file, as a cache in the way can. */
    ignoreRange: false,
    publicBucket: false,
    pageSize: 1000,
    /** Names whose versions the store refuses to delete, as under a file lock. */
    locked: new Set<string>(),
  };
  /** The operation of every request that arrived, in order. */
  const calls: string[] = [];

  const latest = (key: string) => files.get(key)?.at(-1);
  const add = (key: string, data: Buffer | null, type: string) => {
    const version = { id: `v-${randomUUID()}`, data, type };
    files.set(key, [...(files.get(key) ?? []), version]);
    return version;
  };
  /** The files a normal listing would show. */
  const visible = () => [...files.keys()].filter((key) => latest(key)?.data).sort();
  const versionCount = () => [...files.values()].reduce((sum, list) => sum + list.length, 0);

  function refusedSignature(request: Request, url: URL, body: Buffer): Response | null {
    const auth = request.headers.get('authorization');
    if (!auth) return refuse(401, 'UnauthorizedAccess');
    const parsed =
      /^AWS4-HMAC-SHA256 Credential=([^/]+)\/(\d{8})\/([^/]+)\/s3\/aws4_request, SignedHeaders=([^,]+), Signature=([0-9a-f]{64})$/.exec(
        auth,
      );
    if (!parsed) return refuse(400, 'AuthorizationHeaderMalformed');
    const [, keyId, day, region, signed, signature] = parsed as unknown as string[];
    if (keyId !== B2_ENV.B2_KEY_ID) return refuse(403, 'InvalidAccessKeyId');
    const names = signed!.split(';');
    for (const [name] of request.headers) {
      if (name.startsWith('x-amz-') && !names.includes(name)) return refuse(403, 'AccessDenied');
    }
    const payload = request.headers.get('x-amz-content-sha256')!;
    if (payload !== 'UNSIGNED-PAYLOAD' && payload !== hash('sha256', body)) {
      return refuse(400, 'XAmzContentSHA256Mismatch');
    }
    const query = url.search
      .slice(1)
      .split('&')
      .filter(Boolean)
      .map((pair) => {
        const [name, value = ''] = pair.split('=');
        return [rfc3986(decodeURIComponent(name!)), rfc3986(decodeURIComponent(value))];
      })
      .sort(([a, x], [b, y]) => (a! < b! ? -1 : a! > b! ? 1 : x! < y! ? -1 : 1))
      .map(([name, value]) => `${name}=${value}`)
      .join('&');
    const headers = names
      .map((name) => `${name}:${name === 'host' ? url.host : request.headers.get(name)!.trim()}\n`)
      .join('');
    const canonical = [request.method, url.pathname, query, headers, signed, payload].join('\n');
    const date = request.headers.get('x-amz-date')!;
    const toSign = ['AWS4-HMAC-SHA256', date, `${day}/${region}/s3/aws4_request`, hash('sha256', canonical)];
    let key = hmac(`AWS4${B2_ENV.B2_APPLICATION_KEY}`, day!);
    for (const step of [region!, 's3', 'aws4_request']) key = hmac(key, step);
    return hmac(key, toSign.join('\n')).toString('hex') === signature
      ? null
      : refuse(403, 'SignatureDoesNotMatch');
  }

  function operationOf(method: string, key: string, q: URLSearchParams): string {
    if (method === 'GET') {
      if (q.has('versions')) return 'ListObjectVersions';
      if (q.has('uploads')) return 'ListMultipartUploads';
      return 'GetObject';
    }
    if (method === 'PUT') return q.has('uploadId') ? 'UploadPart' : 'PutObject';
    if (method === 'DELETE') return q.has('uploadId') ? 'AbortMultipartUpload' : 'DeleteObject';
    if (q.has('delete')) return 'DeleteObjects';
    return q.has('uploads') ? 'CreateMultipartUpload' : 'CompleteMultipartUpload';
  }

  async function handle(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const [, bucket, ...rest] = url.pathname.split('/');
    const key = rest.map(decodeURIComponent).join('/');
    const q = url.searchParams;
    const operation = operationOf(request.method, key, q);
    calls.push(operation);
    if (control.down) throw new TypeError('fetch failed');
    if (url.host !== new URL(B2_ENV.B2_ENDPOINT).host) throw new TypeError('unknown host');
    if (bucket !== B2_ENV.B2_BUCKET) return refuse(404, 'NoSuchBucket');
    const body = Buffer.from(await request.arrayBuffer());
    const anonymous = !request.headers.get('authorization');
    if (!(anonymous && control.publicBucket && operation === 'GetObject')) {
      const refused = refusedSignature(request, url, body);
      if (refused) return refused;
    }
    if (control.deny.has(operation)) return refuse(403, 'AccessDenied');
    if (control.failOnce.delete(operation)) return refuse(500, 'InternalError');

    const type = request.headers.get('content-type') ?? 'application/octet-stream';
    if (operation === 'PutObject') {
      add(key, body, type);
      return new Response(null, { headers: { etag: `"${hash('md5', body)}"` } });
    }
    if (operation === 'GetObject') {
      const found = latest(key);
      if (!found?.data) return refuse(404, 'NoSuchKey');
      const headers: Record<string, string> = { 'content-type': found.type };
      const range = /^bytes=(\d+)-(\d+)$/.exec(request.headers.get('range') ?? '');
      if (range && !control.ignoreRange) {
        const start = Number(range[1]);
        const end = Math.min(Number(range[2]), found.data.length - 1);
        if (start >= found.data.length) return refuse(416, 'InvalidRange');
        headers['content-range'] = `bytes ${start}-${end}/${found.data.length}`;
        headers['content-length'] = String(end - start + 1);
        return new Response(found.data.subarray(start, end + 1), { status: 206, headers });
      }
      headers['content-length'] = String(found.data.length);
      return new Response(found.data, { headers });
    }
    if (operation === 'CreateMultipartUpload') {
      const uploadId = `up-${randomUUID()}`;
      uploads.set(uploadId, { key, type, parts: new Map(), started: Date.now() });
      return xml(`<InitiateMultipartUploadResult><UploadId>${uploadId}</UploadId></InitiateMultipartUploadResult>`);
    }
    if (operation === 'ListMultipartUploads') {
      const prefix = q.get('prefix') ?? '';
      const all = [...uploads].filter(([, upload]) => upload.key.startsWith(prefix));
      const from = all.findIndex(([id]) => id === q.get('upload-id-marker')) + 1;
      const page = all.slice(from, from + control.pageSize);
      const more = from + page.length < all.length;
      const next = more
        ? `<NextKeyMarker>${page.at(-1)![1].key}</NextKeyMarker><NextUploadIdMarker>${page.at(-1)![0]}</NextUploadIdMarker>`
        : '';
      const list = page
        .map(
          ([id, upload]) =>
            `<Upload><Key>${upload.key}</Key><UploadId>${id}</UploadId><Initiated>${new Date(upload.started).toISOString()}</Initiated></Upload>`,
        )
        .join('');
      return xml(`<ListMultipartUploadsResult>${list}<IsTruncated>${more}</IsTruncated>${next}</ListMultipartUploadsResult>`);
    }
    if (operation === 'ListObjectVersions') {
      const prefix = q.get('prefix') ?? '';
      const all = [...files.keys()]
        .filter((name) => name.startsWith(prefix))
        .sort()
        .flatMap((name) => files.get(name)!.map((version) => ({ name, version })).reverse());
      const marker = all.findIndex(
        (entry) => entry.name === q.get('key-marker') && entry.version.id === q.get('version-id-marker'),
      );
      const page = all.slice(marker + 1, marker + 1 + control.pageSize);
      const more = marker + 1 + control.pageSize < all.length;
      const entries = page
        .map(({ name, version }) => {
          const tag = version.data ? 'Version' : 'DeleteMarker';
          return `<${tag}><Key>${name}</Key><VersionId>${version.id}</VersionId></${tag}>`;
        })
        .join('');
      const next = more
        ? `<NextKeyMarker>${page.at(-1)!.name}</NextKeyMarker><NextVersionIdMarker>${page.at(-1)!.version.id}</NextVersionIdMarker>`
        : '';
      return xml(`<ListVersionsResult>${entries}<IsTruncated>${more}</IsTruncated>${next}</ListVersionsResult>`);
    }
    if (operation === 'DeleteObjects') {
      if (request.headers.get('content-md5') !== createHash('md5').update(body).digest('base64')) {
        return refuse(400, 'BadDigest');
      }
      let errors = '';
      for (const [, entry] of body.toString().matchAll(/<Object>(.*?)<\/Object>/g)) {
        const name = /<Key>(.*?)<\/Key>/.exec(entry!)![1]!;
        const id = /<VersionId>(.*?)<\/VersionId>/.exec(entry!)?.[1];
        if (control.locked.has(name)) errors += `<Error><Key>${name}</Key><Code>AccessDenied</Code></Error>`;
        else if (!id) add(name, null, '');
        else {
          const left = (files.get(name) ?? []).filter((version) => version.id !== id);
          if (left.length) files.set(name, left);
          else files.delete(name);
        }
      }
      return xml(`<DeleteResult>${errors}</DeleteResult>`);
    }

    const uploadId = q.get('uploadId')!;
    const upload = uploads.get(uploadId);
    if (!upload || upload.key !== key) return refuse(404, 'NoSuchUpload');
    if (operation === 'AbortMultipartUpload') {
      uploads.delete(uploadId);
      return new Response(null, { status: 204 });
    }
    if (operation === 'UploadPart') {
      if (Number(request.headers.get('content-length')) !== body.length) {
        return refuse(400, 'IncompleteBody');
      }
      const etag = `"${hash('md5', body)}"`;
      upload.parts.set(Number(q.get('partNumber')), { data: body, etag });
      return new Response(null, { headers: { etag } });
    }
    const wanted = [...body.toString().matchAll(/<PartNumber>(\d+)<\/PartNumber><ETag>(.*?)<\/ETag>/g)];
    const parts = wanted.map(([, n, etag]) => {
      const part = upload.parts.get(Number(n));
      return part && part.etag === etag ? part : null;
    });
    if (!parts.length || parts.some((part) => !part)) return refuse(400, 'InvalidPart');
    if (parts.slice(0, -1).some((part) => part!.data.length < MIN_PART)) {
      return refuse(400, 'EntityTooSmall');
    }
    add(key, Buffer.concat(parts.map((part) => part!.data)), upload.type);
    uploads.delete(uploadId);
    return xml('<CompleteMultipartUploadResult></CompleteMultipartUploadResult>');
  }

  /** Makes fetch() reach this stand-in until the returned function is called. */
  function install() {
    const real = globalThis.fetch;
    globalThis.fetch = (input, init) => handle(new Request(input, init));
    return () => {
      globalThis.fetch = real;
    };
  }

  return { files, uploads, control, calls, install, latest, visible, versionCount, add };
}
