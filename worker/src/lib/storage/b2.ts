// Backblaze B2 through its S3-compatible API.
//
// Two things differ from R2. B2 keeps every version of a file, and a plain delete only hides
// it, so files are removed version by version. And each call leaves Cloudflare: a Worker on
// the free plan may make 50 such calls per run.

import { ApiError } from '../http';
import { md5Base64 } from './md5';
import { encodePath, queryString, sha256Hex, sign, UNSIGNED_PAYLOAD } from './sigv4';
import type { ObjectStorage, StoredObject } from './types';

export interface B2Config {
  /** https://s3.<region>.backblazeb2.com */
  endpoint: string;
  region: string;
  bucket: string;
  keyId: string;
  applicationKey: string;
}

export class StorageError extends ApiError {
  constructor(
    status: 502 | 503,
    code: 'storage_error' | 'storage_denied',
    message: string,
    /** The store's own error name, such as NoSuchUpload. */
    readonly reason: string,
  ) {
    super(status, code, message);
  }
}

/** Logs the operation and the store's error name. Never headers, settings or messages. */
function failure(operation: string, status: number, reason: string): StorageError {
  console.error('b2', operation, status, reason);
  return status === 401 || status === 403
    ? new StorageError(
        503,
        'storage_denied',
        'The storage refused access. The site owner has to check its key.',
        reason,
      )
    : new StorageError(502, 'storage_error', 'The storage did not answer properly. Try again.', reason);
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const unescapeXml = (text: string) =>
  text.replace(/&(amp|lt|gt|quot|apos);/g, (_, name: string) => ENTITIES[name]!);
const escapeXml = (text: string) =>
  text.replace(/[&<>]/g, (char) => (char === '&' ? '&amp;' : char === '<' ? '&lt;' : '&gt;'));

const tag = (xml: string, name: string): string | null => {
  const found = new RegExp(`<${name}>([^<]*)</${name}>`).exec(xml);
  return found ? unescapeXml(found[1]!) : null;
};
const blocks = (xml: string, name: string): string[] =>
  Array.from(xml.matchAll(new RegExp(`<${name}>([\\s\\S]*?)</${name}>`, 'g')), (found) => found[1]!);

/** The folder a name is in, with its slash. */
const folder = (key: string) => key.slice(0, key.lastIndexOf('/') + 1);

/** Up to this many folders are listed one by one; beyond it, the person's folder they share. */
const MOST_FOLDERS = 10;
/** Old unfinished uploads cancelled per cleanup run, to stay inside the call limit. */
const ABORTS_PER_RUN = 10;
const LIST_PAGES = 3;

function listPrefixes(keys: string[]): string[] {
  const folders = [...new Set(keys.map(folder))];
  if (folders.length <= MOST_FOLDERS) return folders;
  let shared = folders[0]!;
  for (const name of folders) {
    while (!name.startsWith(shared)) shared = folder(shared.slice(0, -1));
  }
  // Never wider than one person (media/<user>/): a wider list would grow with the whole site.
  return shared.split('/').length > 2 ? [shared] : folders;
}

/** A body whose length is known, which the upload needs. */
function sized(body: ReadableStream, length: number): ReadableStream {
  // Only Workers have this; elsewhere the content-length header says it.
  if (typeof FixedLengthStream === 'undefined') return body;
  const { readable, writable } = new FixedLengthStream(length);
  // A failure shows up as the failure of the request that reads the other end.
  body.pipeTo(writable).catch(() => {});
  return readable;
}

/** `length` bytes from `offset`, for an answer that came whole although a range was asked. */
function slice(body: ReadableStream, offset: number, length: number): ReadableStream {
  let skip = offset;
  let left = length;
  return body.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        const piece = chunk.subarray(Math.min(skip, chunk.length));
        skip -= Math.min(skip, chunk.length);
        if (left > 0 && piece.length) controller.enqueue(piece.subarray(0, left));
        left -= Math.min(left, piece.length);
      },
    }),
  );
}

interface Call {
  key?: string;
  query?: [string, string][];
  /** Signed headers. */
  headers?: Record<string, string>;
  /** Sent but not signed: Cloudflare may change them on the way. */
  unsigned?: Record<string, string>;
  body?: ReadableStream | ArrayBuffer | Uint8Array | string;
  payloadHash?: string;
  /** Error names that are an answer rather than a failure. */
  expect?: string[];
}

export function b2Storage(config: B2Config) {
  const host = new URL(config.endpoint).host;

  async function call(operation: string, method: string, options: Call): Promise<Response | null> {
    const path = `/${config.bucket}${options.key ? `/${encodePath(options.key)}` : ''}`;
    const query = options.query ?? [];
    const headers = await sign({
      method,
      host,
      path,
      query,
      headers: options.headers ?? {},
      payloadHash: options.payloadHash ?? (await sha256Hex((options.body as string) ?? '')),
      keyId: config.keyId,
      secret: config.applicationKey,
      region: config.region,
      at: new Date(),
    });
    let response: Response;
    try {
      response = await fetch(`${config.endpoint}${path}${query.length ? `?${queryString(query)}` : ''}`, {
        method,
        headers: { ...headers, ...options.unsigned },
        body: options.body as BodyInit | undefined,
        // Keeps Cloudflare's cache out of the way, which can turn a range into the whole file.
        cache: 'no-store',
        // Node asks for this with a streamed body; Workers ignore it.
        ...(options.body instanceof ReadableStream ? { duplex: 'half' } : {}),
      } as RequestInit);
    } catch {
      throw failure(operation, 0, 'Unreachable');
    }
    if (response.ok) return response;
    const reason = /<Code>([A-Za-z0-9]{1,64})<\/Code>/.exec(await response.text())?.[1] ?? 'Unknown';
    if (options.expect?.includes(reason)) return null;
    throw failure(operation, response.status, reason);
  }

  /** The answer's text. Reading it also frees the connection for the next call. */
  const text = async (operation: string, method: string, options: Call) =>
    (await call(operation, method, options))?.text() ?? null;

  /** Every stored version and delete marker under a prefix. */
  async function versions(prefix: string): Promise<{ key: string; versionId: string }[]> {
    const found: { key: string; versionId: string }[] = [];
    let marker: [string, string][] = [];
    for (;;) {
      const xml = (await text('list versions', 'GET', {
        query: [['versions', ''], ['prefix', prefix], ['max-keys', '1000'], ...marker],
      }))!;
      for (const entry of [...blocks(xml, 'Version'), ...blocks(xml, 'DeleteMarker')]) {
        const key = tag(entry, 'Key');
        const versionId = tag(entry, 'VersionId');
        if (key && versionId) found.push({ key, versionId });
      }
      if (tag(xml, 'IsTruncated') !== 'true') return found;
      const key = tag(xml, 'NextKeyMarker');
      const versionId = tag(xml, 'NextVersionIdMarker');
      if (!key) throw failure('list versions', 200, 'NoMarker');
      marker = [['key-marker', key]];
      if (versionId) marker.push(['version-id-marker', versionId]);
    }
  }

  const storage: ObjectStorage = {
    async createMultipart(key, contentType) {
      const xml = await text('create upload', 'POST', {
        key,
        query: [['uploads', '']],
        headers: { 'content-type': contentType },
      });
      const uploadId = tag(xml!, 'UploadId');
      if (!uploadId) throw failure('create upload', 200, 'NoUploadId');
      return uploadId;
    },

    async uploadPart(key, uploadId, partNumber, body, length) {
      const response = (await call('upload part', 'PUT', {
        key,
        query: [['partNumber', String(partNumber)], ['uploadId', uploadId]],
        unsigned: { 'content-length': String(length) },
        body: sized(body, length),
        payloadHash: UNSIGNED_PAYLOAD,
      }))!;
      await response.arrayBuffer();
      const etag = response.headers.get('etag');
      if (!etag) throw failure('upload part', 200, 'NoETag');
      return { partNumber, etag };
    },

    async completeMultipart(key, uploadId, parts) {
      const body = `<CompleteMultipartUpload>${parts
        .map((p) => `<Part><PartNumber>${p.partNumber}</PartNumber><ETag>${escapeXml(p.etag)}</ETag></Part>`)
        .join('')}</CompleteMultipartUpload>`;
      const xml = (await text('complete upload', 'POST', {
        key,
        query: [['uploadId', uploadId]],
        headers: { 'content-type': 'application/xml' },
        body,
      }))!;
      // S3 can answer 200 and report the failure in the body.
      if (xml.includes('<Error>')) throw failure('complete upload', 200, tag(xml, 'Code') ?? 'Unknown');
    },

    async abortMultipart(key, uploadId) {
      await text('abort upload', 'DELETE', {
        key,
        query: [['uploadId', uploadId]],
        expect: ['NoSuchUpload'],
      });
    },

    async get(key, range): Promise<StoredObject | null> {
      const response = await call('download', 'GET', {
        key,
        unsigned: range ? { range: `bytes=${range.offset}-${range.offset + range.length - 1}` } : {},
        expect: ['NoSuchKey'],
      });
      if (!response) return null;
      let body = response.body!;
      let size = Number(response.headers.get('content-length') ?? 0);
      if (range && response.status === 206) {
        const total = /\/(\d+)$/.exec(response.headers.get('content-range') ?? '')?.[1];
        if (!total) throw failure('download', 206, 'NoContentRange');
        size = Number(total);
      } else if (range) {
        if (!size) throw failure('download', 200, 'NoContentLength');
        body = slice(body, range.offset, range.length);
      }
      return {
        size,
        contentType: response.headers.get('content-type'),
        body,
        arrayBuffer: () => new Response(body).arrayBuffer(),
      };
    },

    async put(key, bytes, contentType) {
      await text('upload', 'PUT', {
        key,
        headers: { 'content-type': contentType },
        body: bytes,
        payloadHash: UNSIGNED_PAYLOAD,
      });
    },

    async delete(keys) {
      if (!keys.length) return;
      const wanted = new Set(keys);
      const found: { key: string; versionId: string }[] = [];
      for (const prefix of listPrefixes(keys)) {
        found.push(...(await versions(prefix)).filter((version) => wanted.has(version.key)));
      }
      for (let at = 0; at < found.length; at += 1000) {
        const body = `<Delete><Quiet>true</Quiet>${found
          .slice(at, at + 1000)
          .map((v) => `<Object><Key>${escapeXml(v.key)}</Key><VersionId>${escapeXml(v.versionId)}</VersionId></Object>`)
          .join('')}</Delete>`;
        const xml = (await text('delete', 'POST', {
          query: [['delete', '']],
          headers: {
            'content-type': 'application/xml',
            'content-md5': md5Base64(new TextEncoder().encode(body)),
          },
          body,
        }))!;
        const refused = blocks(xml, 'Error')
          .map((entry) => tag(entry, 'Code') ?? 'Unknown')
          .find((reason) => reason !== 'NoSuchKey' && reason !== 'NoSuchVersion');
        if (refused) {
          throw failure('delete', refused === 'AccessDenied' ? 403 : 200, refused);
        }
      }
    },

    async abortUnfinished(prefix, before) {
      const old: { key: string; uploadId: string }[] = [];
      let from: [string, string][] = [];
      // Newer uploads can fill a page, so read on; a few pages, as calls are limited.
      for (let page = 0; page < LIST_PAGES && old.length < ABORTS_PER_RUN; page++) {
        const xml = (await text('list uploads', 'GET', {
          query: [['uploads', ''], ['prefix', prefix], ['max-uploads', '100'], ...from],
        }))!;
        for (const entry of blocks(xml, 'Upload')) {
          const key = tag(entry, 'Key');
          const uploadId = tag(entry, 'UploadId');
          const started = Date.parse(tag(entry, 'Initiated') ?? '');
          if (key && uploadId && started < before * 1000) old.push({ key, uploadId });
        }
        if (tag(xml, 'IsTruncated') !== 'true') break;
        from = [
          ['key-marker', tag(xml, 'NextKeyMarker') ?? ''],
          ['upload-id-marker', tag(xml, 'NextUploadIdMarker') ?? ''],
        ];
      }
      for (const upload of old.slice(0, ABORTS_PER_RUN)) {
        await storage.abortMultipart(upload.key, upload.uploadId);
      }
    },
  };

  return {
    ...storage,
    /** How many versions are stored under a prefix. For the storage test. */
    countVersions: async (prefix: string) => (await versions(prefix)).length,
  };
}
