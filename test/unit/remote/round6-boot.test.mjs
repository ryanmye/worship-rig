// Full remote, round 6 S6-1 (page side): app/remote/full/boot.js reloads the page once when a module of the full page
// fails to load, guarded by a sessionStorage flag so a page that keeps failing shows a message instead of looping;
// a load that works clears the flag.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { boot, RELOAD_KEY, RETRY_MS } from '../../../app/remote/full/boot.js';
import { fakeStorage } from './full-fakes.mjs';

function env(results) {
  const storage = fakeStorage();
  const log = [];
  let n = 0;
  return {
    storage, log,
    o: {
      storage,
      load: async () => {
        const r = results[n++];
        log.push(`load:${r}`);
        if (r === 'fail') throw new TypeError('Importing a module script failed.');
      },
      reload: () => log.push('reload'),
      fail: (why) => log.push(`fail:${why}`),
    },
  };
}

test('a failed module load reloads once; failing again shows the message, never a loop', async () => {
  const e = env(['fail', 'fail', 'fail']);
  assert.equal(await boot(e.o), 'reloading');
  assert.equal(e.storage.getItem(RELOAD_KEY), '1');
  assert.equal(await boot(e.o), 'failed', 'the reloaded page failed too: no second reload');
  assert.equal(await boot(e.o), 'failed', 'and none on a further manual reload while the flag stands');
  assert.deepEqual(e.log, ['load:fail', 'reload', 'load:fail', 'fail:Importing a module script failed.', 'load:fail',
    'fail:Importing a module script failed.']);
});

test('the message page tries again by itself, slowly, until it works (a phone on a stand has nobody to tap)', async () => {
  const e = env(['fail', 'fail', 'fail', 'ok']);
  e.o.retry = (ms) => e.log.push(`retry:${ms}`);
  assert.equal(await boot(e.o), 'reloading');
  assert.equal(e.log.includes(`retry:${RETRY_MS}`), false, 'the first reload is at once');
  assert.equal(await boot(e.o), 'failed');
  assert.equal(await boot(e.o), 'failed');
  assert.equal(await boot(e.o), 'ok');
  assert.equal(e.log.filter((x) => x === `retry:${RETRY_MS}`).length, 2);
  assert.ok(RETRY_MS >= 5000, 'never a fast loop');
  assert.equal(e.storage.getItem(RELOAD_KEY), null);
});

test('a load that works clears the flag (a later failure in this tab may reload once again)', async () => {
  const e = env(['fail', 'ok', 'fail']);
  assert.equal(await boot(e.o), 'reloading');
  assert.equal(await boot(e.o), 'ok');
  assert.equal(e.storage.getItem(RELOAD_KEY), null);
  assert.equal(await boot(e.o), 'reloading');
  assert.equal(e.log.filter((x) => x === 'reload').length, 2);
});

test('no sessionStorage (blocked, private mode): no reload at all, just the message', async () => {
  const e = env(['fail']);
  e.o.storage = null;
  assert.equal(await boot(e.o), 'failed');
  assert.ok(!e.log.includes('reload'));
  const t = env(['fail']);
  t.o.storage = { getItem: () => null, setItem: () => { throw new Error('quota'); }, removeItem: () => {} };
  assert.equal(await boot(t.o), 'failed', 'a flag that cannot be written: no reload (it could loop)');
});
