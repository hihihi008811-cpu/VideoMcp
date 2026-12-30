// What the app needs from a file store. Business code uses this and nothing provider-specific,
// so another store can be added by writing one more file in this folder.

export type Provider = 'r2' | 'b2';

export interface ByteRange {
  offset: number;
  length: number;
}

export interface UploadedPart {
  partNumber: number;
  etag: string;
}

export interface StoredObject {
  /** Size of the whole object, also when only a range was read. */
  size: number;
  /** The Content-Type the object was stored with. */
  contentType: string | null;
  body: ReadableStream;
  arrayBuffer(): Promise<ArrayBuffer>;
}

export interface ObjectStorage {
  createMultipart(key: string, contentType: string): Promise<string>;
  uploadPart(
    key: string,
    uploadId: string,
    partNumber: number,
    body: ReadableStream,
    length: number,
  ): Promise<UploadedPart>;
  completeMultipart(key: string, uploadId: string, parts: UploadedPart[]): Promise<void>;
  abortMultipart(key: string, uploadId: string): Promise<void>;
  /** null when there is no such object. */
  get(key: string, range?: ByteRange): Promise<StoredObject | null>;
  put(key: string, bytes: ArrayBuffer | Uint8Array, contentType: string): Promise<void>;
  /** Removes for good. A name that does not exist is not an error. */
  delete(keys: string[]): Promise<void>;
  /** Throws away uploads under `prefix` that were started before `before` and never finished. */
  abortUnfinished(prefix: string, before: number): Promise<void>;
}
