import test from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as wait } from 'node:timers/promises';
import { DevelopQueue, CameraError, type SessionHandle } from '../src/core/develop-queue.js';

const A = { id: 'A' };
const B = { id: 'B' };
interface TestPhoto { id: string }
interface Info { photo: string }
interface Handle extends SessionHandle<Info> { end: (error?: CameraError) => void }

/** A camera that notes what happens and complains about anything at the same time. */
function camera({ failOpen, failClose }: { failOpen?: (photo: TestPhoto) => CameraError | false | undefined; failClose?: CameraError } = {}) {
  const log: string[] = [];
  let active = 0;
  let open = 0;
  const work = async (name: string, ms = 5) => {
    assert.equal(active++, 0, `${name} while something else runs`);
    log.push(name);
    await wait(ms);
    active--;
  };
  const queue = new DevelopQueue<TestPhoto, Info, Handle>((photo) => {
    assert.equal(open++, 0, 'two sessions');
    let end!: Handle['end'];
    let closing = false;
    let over: { error: CameraError | undefined } | null = null;
    const ended = new Promise<CameraError | null>((resolve) => { end = (error) => { open--; over = { error }; resolve(error || null); }; });
    const error = failOpen?.(photo);
    const ready = work(`open ${photo.id}`).then(() => {
      if (error) end(error);
      if (error || closing) throw error || new CameraError('lost');
      return { photo: photo.id };
    });
    ready.catch(() => {});
    return { ready, ended, end, close };
    async function close() {
      closing = true;
      while (active && !over) await wait(1);
      if (!over) {
        await work(`close ${photo.id}`);
        end(failClose);
      }
      if (over!.error) throw over!.error;
    }
  });
  const run = (name: string, error?: CameraError) => async (_handle: Handle, info: Info) => {
    await work(`${name} ${info.photo}`);
    if (error) throw error;
    return name;
  };
  return { log, queue, run };
}

test('only the newest preview is developed, never two at once', async () => {
  const { log, queue, run } = camera();
  const all: Promise<unknown>[] = [queue.latest('preview', A, run('p1'))];
  await wait(8); // p1 has begun
  for (const name of ['p2', 'p3', 'p4']) all.push(queue.latest('preview', A, run(name)));
  const detail = queue.latest('detail', A, run('d'));
  assert.deepEqual(await Promise.all(all), ['p1', { superseded: true }, { superseded: true }, 'p4']);
  assert.equal(await detail, 'd');
  assert.deepEqual(log, ['open A', 'p1 A', 'p4 A', 'd A']);
});

test('a new preview makes a waiting detail pointless', async () => {
  const { log, queue, run } = camera();
  const detail = queue.latest('detail', A, run('d'));
  const preview = queue.latest('preview', A, run('p'));
  assert.deepEqual(await Promise.all([detail, preview]), [{ superseded: true }, 'p']);
  assert.deepEqual(log, ['open A', 'p A']);
});

test('another photo gets a session of its own, after the old one is closed', async () => {
  const { log, queue, run } = camera();
  await queue.latest('preview', A, run('p'));
  await Promise.all([queue.latest('preview', B, run('p')), queue.latest('detail', B, run('d'))]);
  await queue.close();
  assert.deepEqual(log, ['open A', 'p A', 'close A', 'open B', 'p B', 'd B', 'close B']);
});

test('files to be saved keep their order and go first', async () => {
  const { log, queue, run } = camera();
  await Promise.all([queue.latest('preview', A, run('p')), queue.add(A, run('e1')), queue.add(B, run('e2')), queue.add(B, run('e3'))]);
  assert.deepEqual(log, ['open A', 'e1 A', 'close A', 'open B', 'e2 B', 'e3 B', 'close B', 'open A', 'p A']);
});

test('after an unexpected answer nothing more is sent until the camera was restarted', async () => {
  const { log, queue, run } = camera();
  const broken = new CameraError('timeout', 'no answer', true);
  const results = await Promise.allSettled([queue.add(A, run('e1', broken)), queue.add(A, run('e2')), queue.add(B, run('e3')), queue.latest('preview', A, run('p'))]);
  assert.deepEqual(results.map((r) => (r as PromiseRejectedResult).reason), [broken, broken, broken, broken]);
  await assert.rejects(queue.latest('preview', A, run('again')), broken);
  assert.deepEqual(log, ['open A', 'e1 A']);
  queue.reset();
  assert.equal(await queue.latest('preview', A, run('p')), 'p');
});

test('an error about one photo does not stop the others', async () => {
  const { log, queue, run } = camera({ failOpen: (photo) => photo === A && new CameraError('photo') });
  const results = await Promise.allSettled([queue.add(A, run('e1')), queue.add(B, run('e2', new CameraError('refused'))), queue.add(B, run('e3'))]);
  assert.deepEqual(results.map((r) => r.status), ['rejected', 'rejected', 'fulfilled']);
  assert.deepEqual(log, ['open A', 'open B', 'e2 B', 'e3 B']);
});

test('an error that would hit every photo ends the batch, but can be tried again', async () => {
  const errors = [new CameraError('apps')];
  const { log, queue, run } = camera({ failOpen: () => errors.shift() });
  const results = await Promise.allSettled([queue.add(A, run('e1')), queue.add(B, run('e2'))]);
  assert.deepEqual(results.map((r) => (r as PromiseRejectedResult).reason?.code), ['apps', 'apps']);
  assert.deepEqual(log, ['open A']);
  assert.equal(await queue.add(B, run('e2')), 'e2');
});

test('cancelling completes what has begun and leaves out the rest', async () => {
  const { log, queue, run } = camera();
  const jobs = [queue.add(A, run('e1')), queue.add(A, run('e2'))];
  await wait(8);
  await queue.close();
  assert.deepEqual(await Promise.all(jobs), ['e1', { superseded: true }]);
  assert.deepEqual(log, ['open A', 'e1 A', 'close A']);
});

test('a session that ends badly while closing or idle also stops everything', async () => {
  const broken = new CameraError('lost', 'gone', true);
  const closing = camera({ failClose: broken });
  await closing.queue.latest('preview', A, closing.run('p'));
  await assert.rejects(closing.queue.latest('preview', B, closing.run('p')), broken);
  assert.deepEqual(closing.log, ['open A', 'p A', 'close A']);

  const idle = camera();
  await idle.queue.latest('preview', A, async (handle) => setTimeout(() => handle.end(broken), 1));
  await wait(5);
  await assert.rejects(idle.queue.latest('preview', A, idle.run('p')), broken);
});

test('a session that ends badly while a file is still being saved stops the photos that wait', async () => {
  const { log, queue, run } = camera();
  const broken = new CameraError('lost', 'gone', true);
  const saving = queue.add(A, async (handle) => { handle.end(broken); await wait(5); return 'saved'; });
  const results = await Promise.allSettled([saving, queue.add(B, run('e2')), queue.latest('preview', B, run('p'))]);
  assert.deepEqual(results.map((r) => (r as PromiseFulfilledResult<unknown>).value ?? (r as PromiseRejectedResult).reason), ['saved', broken, broken]);
  assert.deepEqual(log, ['open A']);
  assert.equal(queue.halted, broken);
});

test('a request made while the session closes waits and gets a new one', async () => {
  const { log, queue, run } = camera();
  await queue.latest('preview', A, run('p1'));
  const closed = queue.close();
  const again = queue.latest('preview', A, run('p2'));
  await closed;
  assert.equal(await again, 'p2');
  await wait(8);
  assert.equal(await queue.latest('preview', A, run('p3')), 'p3', 'the old close does not touch the new session');
  assert.deepEqual(log, ['open A', 'p1 A', 'close A', 'open A', 'p2 A', 'p3 A']);
});

test('closing interrupts what still waits for the camera, without an error', async () => {
  const { log, queue, run } = camera();
  const opening = queue.latest('preview', A, run('p'));
  await wait(2);
  await queue.close();
  assert.deepEqual(await opening, { superseded: true });
  assert.deepEqual(log, ['open A', 'close A']);

  await queue.latest('preview', A, run('p'));
  const next = queue.latest('preview', B, run('p')); // waits for the session of A to close
  await wait(2);
  await queue.close();
  assert.deepEqual(await next, { superseded: true });
  assert.deepEqual(log.slice(2), ['open A', 'p A', 'close A']);
});

test('requests one after the other are never lost', async () => {
  const { queue, run } = camera();
  for (let i = 0; i < 30; i++) assert.equal(await queue.latest(i % 2 ? 'preview' : 'detail', A, run(`p${i}`)), `p${i}`);
});
