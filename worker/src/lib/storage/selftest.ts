// A real run against the chosen store, started by an admin from the website. It writes small
// files under selftest/, reads them back and removes them. No one's videos are touched.

import type { StorageCheck } from '../../../../shared/media';
import type { Env } from '../../env';
import { b2Storage, StorageError } from './b2';
import { b2Config, chosenProvider, storageFor, storageProblems } from './index';
import type { ObjectStorage } from './types';

/** The smallest part that may be followed by another. */
const FIRST_PART = 5 * 1024 * 1024;
const LAST_PART = 1024;

const text = new TextEncoder().encode('VideoMCP storage test');

/** A check that did not come out as expected. Its words are shown to the admin. */
class Wrong extends Error {}

function expect(right: boolean, words: string): void {
  if (!right) throw new Wrong(words);
}

const same = (a: ArrayBuffer, b: Uint8Array) => {
  const bytes = new Uint8Array(a);
  return bytes.length === b.length && b.every((byte, i) => bytes[i] === byte);
};

/** Only our own words and the store's error name; never anything built from the settings. */
function reasonOf(error: unknown): string {
  if (error instanceof Wrong) return error.message;
  if (error instanceof StorageError) return `The storage answered: ${error.reason}.`;
  console.error('storage test', error instanceof Error ? error.name : typeof error);
  return 'It failed for an unexpected reason. See the Worker logs.';
}

export async function testStorage(env: Env): Promise<StorageCheck[]> {
  const provider = chosenProvider(env);
  const problems = storageProblems(env);
  if (!provider || problems.length) {
    return [{ name: 'Settings', ok: false, detail: problems.join(' ') }];
  }
  const storage: ObjectStorage = storageFor(env, provider)!;
  const found = provider === 'b2' ? b2Config(env) : null;
  const b2 = found && 'config' in found ? found.config : null;

  const folder = `selftest/${crypto.randomUUID()}/`;
  const small = `${folder}small.txt`;
  const large = `${folder}parts.bin`;
  const checks: StorageCheck[] = [];
  let removed = false;
  let open: string | null = null;

  async function check(name: string, work: () => Promise<string | void>) {
    try {
      checks.push({ name, ok: true, detail: (await work()) ?? '' });
    } catch (error) {
      checks.push({ name, ok: false, detail: reasonOf(error) });
    }
  }

  try {
    await check('Upload a file', () => storage.put(small, text, 'text/plain'));

    await check('Download it, with its Content-Type', async () => {
      const object = await storage.get(small);
      expect(object !== null, 'The file is not there.');
      expect(same(await object!.arrayBuffer(), text), 'Other bytes came back.');
      expect(object!.size === text.length, 'The size is wrong.');
      expect(object!.contentType?.startsWith('text/plain') === true, 'The Content-Type was lost.');
    });

    await check('Read part of a file', async () => {
      const object = await storage.get(small, { offset: 2, length: 4 });
      expect(object !== null, 'The file is not there.');
      expect(same(await object!.arrayBuffer(), text.subarray(2, 6)), 'Other bytes came back.');
      expect(object!.size === text.length, 'The size of the whole file is wrong.');
    });

    await check('A missing file is reported as missing', async () => {
      expect((await storage.get(`${folder}missing`)) === null, 'Something was returned.');
    });

    await check('Upload a 5 MB file in two parts', async () => {
      const parts = [new Uint8Array(FIRST_PART), new Uint8Array(LAST_PART)] as const;
      // Marks on both sides of the joint, to see that the parts were put together in order.
      parts[0][FIRST_PART - 1] = 17;
      parts[1][0] = 34;
      open = await storage.createMultipart(large, 'video/mp4');
      const sent = [];
      for (const [i, part] of parts.entries()) {
        sent.push(
          await storage.uploadPart(large, open, i + 1, new Response(part).body!, part.length),
        );
      }
      await storage.completeMultipart(large, open, sent);
      open = null;
      const joint = await storage.get(large, { offset: FIRST_PART - 1, length: 2 });
      expect(joint !== null, 'The file is not there.');
      expect(joint!.size === FIRST_PART + LAST_PART, 'The size is wrong.');
      expect(same(await joint!.arrayBuffer(), new Uint8Array([17, 34])), 'Other bytes came back.');
      expect(joint!.contentType?.startsWith('video/mp4') === true, 'The Content-Type was lost.');
    });

    await check('Cancel an unfinished upload', async () => {
      const key = `${folder}cancelled.bin`;
      await storage.abortMultipart(key, await storage.createMultipart(key, 'video/mp4'));
    });

    if (b2) {
      await check('A wrong key is refused', async () => {
        const stranger = b2Storage({ ...b2, applicationKey: 'not-the-key' });
        try {
          await stranger.get(small);
        } catch (error) {
          if (error instanceof StorageError && error.reason !== 'Unreachable') return;
          throw error;
        }
        throw new Wrong('The storage answered a request signed with a wrong key.');
      });

      await check('The bucket is private', async () => {
        const answer = await fetch(`${b2.endpoint}/${b2.bucket}/${small}`);
        await answer.body?.cancel();
        expect(!answer.ok, 'The file can be read without a key. Set the bucket to Private.');
      });
    }

    await check('Delete for good', async () => {
      await storage.delete([small, large]);
      expect((await storage.get(small)) === null, 'The first file is still there.');
      expect((await storage.get(large)) === null, 'The second file is still there.');
      if (b2) {
        const left = await b2Storage(b2).countVersions(folder);
        expect(left === 0, `${left} hidden versions are left.`);
      }
      removed = true;
    });
  } finally {
    // Leave nothing behind when a check failed half way.
    if (open) await storage.abortMultipart(large, open).catch(() => {});
    if (!removed) await storage.delete([small, large]).catch(() => {});
  }
  return checks;
}
