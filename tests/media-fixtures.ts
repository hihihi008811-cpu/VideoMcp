// Stand-ins for the R2 bucket and the speech model, held in memory.

const read = async (value: unknown) =>
  new Uint8Array(await new Response(value as BodyInit).arrayBuffer());

export function fakeBucket() {
  const objects = new Map<string, Uint8Array>();
  const types = new Map<string, string>();
  const uploads = new Map<string, { key: string; type?: string; parts: Map<number, Uint8Array> }>();
  const failures = { put: false };

  const upload = (uploadId: string) => {
    const found = uploads.get(uploadId);
    if (!found) throw new Error('NoSuchUpload');
    return found;
  };

  const bucket = {
    async createMultipartUpload(key: string, options?: { httpMetadata?: { contentType?: string } }) {
      const uploadId = crypto.randomUUID();
      uploads.set(uploadId, { key, type: options?.httpMetadata?.contentType, parts: new Map() });
      return { uploadId };
    },
    resumeMultipartUpload(_key: string, uploadId: string) {
      return {
        async uploadPart(partNumber: number, body: unknown) {
          const target = upload(uploadId);
          target.parts.set(partNumber, await read(body));
          return { partNumber, etag: `etag-${partNumber}` };
        },
        async complete(parts: { partNumber: number }[]) {
          const target = upload(uploadId);
          const whole = Buffer.concat(parts.map((part) => target.parts.get(part.partNumber)!));
          objects.set(target.key, new Uint8Array(whole));
          if (target.type) types.set(target.key, target.type);
          uploads.delete(uploadId);
          return { key: target.key, size: whole.length };
        },
        async abort() {
          uploads.delete(uploadId);
        },
      };
    },
    async get(key: string, options?: { range?: { offset: number; length: number } }) {
      const data = objects.get(key);
      if (!data) return null;
      const range = options?.range;
      const slice = range ? data.slice(range.offset, range.offset + range.length) : data.slice();
      return {
        key,
        size: data.length,
        httpMetadata: { contentType: types.get(key) },
        body: new Blob([slice]).stream(),
        arrayBuffer: async () => slice.slice().buffer,
      };
    },
    async put(key: string, value: unknown, options?: { httpMetadata?: { contentType?: string } }) {
      if (failures.put) throw new Error('R2 is down');
      objects.set(key, await read(value));
      if (options?.httpMetadata?.contentType) types.set(key, options.httpMetadata.contentType);
    },
    async delete(keys: string | string[]) {
      for (const key of [keys].flat()) objects.delete(key);
    },
  };

  return { bucket, objects, uploads, failures };
}

export function fakeSpeech() {
  const calls: Record<string, unknown>[] = [];
  const state: { error: string | null } = { error: null };
  const ai = {
    async run(_model: string, inputs: Record<string, unknown>) {
      calls.push(inputs);
      if (state.error) throw new Error(state.error);
      return {
        text: 'xin chào các bạn',
        segments: [{ start: 0.5, end: 2, text: ' xin chào các bạn ' }],
        transcription_info: { language: 'vi' },
      };
    },
  };
  return { ai, calls, state };
}
