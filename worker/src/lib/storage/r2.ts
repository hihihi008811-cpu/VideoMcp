// Cloudflare R2 through the Worker binding.

import type { ObjectStorage } from './types';

export function r2Storage(bucket: R2Bucket): ObjectStorage {
  return {
    async createMultipart(key, contentType) {
      const upload = await bucket.createMultipartUpload(key, { httpMetadata: { contentType } });
      return upload.uploadId;
    },
    uploadPart: (key, uploadId, partNumber, body) =>
      bucket.resumeMultipartUpload(key, uploadId).uploadPart(partNumber, body),
    async completeMultipart(key, uploadId, parts) {
      await bucket.resumeMultipartUpload(key, uploadId).complete(parts);
    },
    async abortMultipart(key, uploadId) {
      await bucket.resumeMultipartUpload(key, uploadId).abort();
    },
    async get(key, range) {
      const object = await bucket.get(key, range ? { range } : undefined);
      if (!object) return null;
      return {
        size: object.size,
        contentType: object.httpMetadata?.contentType ?? null,
        body: object.body,
        arrayBuffer: () => object.arrayBuffer(),
      };
    },
    async put(key, bytes, contentType) {
      await bucket.put(key, bytes, { httpMetadata: { contentType } });
    },
    async delete(keys) {
      for (let at = 0; at < keys.length; at += 1000) await bucket.delete(keys.slice(at, at + 1000));
    },
    // R2's default lifecycle rule already drops unfinished uploads.
    async abortUnfinished() {},
  };
}
