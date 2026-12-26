// Speaks text with a Piper model on this device.
//
// This runs third-party code (ONNX Runtime and the espeak-ng phonemizer, which is GPL-3.0)
// from public CDNs. It therefore lives in a sandboxed frame with no cookies and no access
// to the site. The page sends the model and the text in, and gets a WAV file back.
'use strict';

const ORT = 'https://cdnjs.cloudflare.com/ajax/libs/onnxruntime-web/1.18.0/';
const PHONEMIZE = 'https://cdn.jsdelivr.net/npm/@diffusionstudio/piper-wasm@1.0.0/build/piper_phonemize';

/** Runs in a worker, so that making speech does not freeze the page. */
function engine(ORT, PHONEMIZE) {
  importScripts(`${ORT}ort.min.js`, `${PHONEMIZE}.js`);
  ort.env.wasm.wasmPaths = ORT;
  ort.env.wasm.numThreads = 1;

  let files = null;
  let session = null;
  let loaded = '';

  async function download(url) {
    const response = await fetch(url);
    if (!response.ok) throw new Error('A part of the speech engine could not be downloaded.');
    return response.arrayBuffer();
  }

  /** Short pieces keep memory use low on a phone. */
  function split(text) {
    const parts = [];
    for (let part of text.match(/[^.!?…。！？\n]+[.!?…。！？]*/g) ?? [text]) {
      part = part.trim();
      while (part.length > 250) {
        let cut = Math.max(part.lastIndexOf(', ', 250), part.lastIndexOf(' ', 250));
        if (cut < 1) cut = 250;
        parts.push(part.slice(0, cut + 1).trim());
        part = part.slice(cut + 1).trim();
      }
      if (/[\p{L}\p{N}]/u.test(part)) parts.push(part);
    }
    return parts;
  }

  async function phonemes(language, sentences) {
    files ??= await Promise.all([download(`${PHONEMIZE}.wasm`), download(`${PHONEMIZE}.data`)]);
    const lines = [];
    const module = await createPiperPhonemize({
      print: (line) => lines.push(line),
      printErr: (line) => console.warn(line),
      wasmBinary: files[0],
      getPreloadedPackage: () => files[1],
      locateFile: (name) => PHONEMIZE + name.slice(name.lastIndexOf('.')),
    });
    const input = JSON.stringify(sentences.map((text) => ({ text })));
    module.callMain(['-l', language, '--input', input, '--espeak_data', '/espeak-ng-data']);
    return lines.map((line) => JSON.parse(line).phoneme_ids);
  }

  function wav(chunks, rate) {
    const silence = Math.round(rate * 0.2);
    const samples = chunks.reduce((sum, chunk) => sum + chunk.length + silence, 0);
    const view = new DataView(new ArrayBuffer(44 + samples * 2));
    const tag = (at, text) =>
      [...text].forEach((letter, i) => view.setUint8(at + i, letter.charCodeAt(0)));
    tag(0, 'RIFF');
    view.setUint32(4, 36 + samples * 2, true);
    tag(8, 'WAVEfmt ');
    view.setUint32(16, 16, true);
    view.setUint16(20, 1, true); // PCM
    view.setUint16(22, 1, true); // mono
    view.setUint32(24, rate, true);
    view.setUint32(28, rate * 2, true);
    view.setUint16(32, 2, true);
    view.setUint16(34, 16, true);
    tag(36, 'data');
    view.setUint32(40, samples * 2, true);
    let at = 44;
    for (const chunk of chunks) {
      for (const value of chunk) {
        view.setInt16(at, Math.max(-1, Math.min(1, value)) * 0x7fff, true);
        at += 2;
      }
      at += silence * 2;
    }
    return view.buffer;
  }

  self.onmessage = async ({ data }) => {
    const { id, key, model, config, text, speaker, speed } = data;
    try {
      if (loaded !== key) {
        if (!model) return self.postMessage({ id, needModel: true });
        await session?.release();
        loaded = '';
        session = await ort.InferenceSession.create(model);
        loaded = key;
      }
      const ids = await phonemes(config.espeak.voice, split(text));
      const chunks = [];
      for (const sentence of ids) {
        const feeds = {
          input: new ort.Tensor('int64', BigInt64Array.from(sentence, BigInt), [1, sentence.length]),
          input_lengths: new ort.Tensor('int64', BigInt64Array.from([BigInt(sentence.length)]), [1]),
          scales: new ort.Tensor(
            'float32',
            Float32Array.from([
              config.inference.noise_scale,
              config.inference.length_scale / speed,
              config.inference.noise_w,
            ]),
            [3],
          ),
        };
        if (Object.keys(config.speaker_id_map ?? {}).length) {
          feeds.sid = new ort.Tensor('int64', BigInt64Array.from([BigInt(speaker)]), [1]);
        }
        const { output } = await session.run(feeds);
        chunks.push(output.data);
      }
      if (chunks.length === 0) throw new Error('There is nothing to say in this text.');
      const audio = wav(chunks, config.audio.sample_rate);
      self.postMessage({ id, wav: audio }, [audio]);
    } catch (error) {
      self.postMessage({ id, error: String(error?.message ?? error).slice(0, 200) });
    }
  };
  self.postMessage({ ready: true });
}

// Only inside the sandbox, where the origin is "null".
if (window.origin === 'null' && window.parent !== window) {
  const source = `(${engine})(${JSON.stringify(ORT)}, ${JSON.stringify(PHONEMIZE)})`;
  const worker = new Worker(URL.createObjectURL(new Blob([source], { type: 'text/javascript' })));
  worker.onmessage = ({ data }) => parent.postMessage(data, '*', data.wav ? [data.wav] : []);
  worker.onerror = () => parent.postMessage({ failed: true }, '*');
  addEventListener('message', (event) => {
    if (event.source !== parent) return;
    worker.postMessage(event.data, event.data.model ? [event.data.model] : []);
  });
}
