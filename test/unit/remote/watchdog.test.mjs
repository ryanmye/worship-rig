// test/phase2/watchdog.mjs: a suite that waits for ever ends with a report of where, and fails.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { createWatchdog } from '../../phase2/watchdog.mjs';

class Loc { click() { return Promise.resolve(); } }
class Frame { url() { return ''; } }
class Page extends EventEmitter {
  constructor() { super(); this.f = new Frame(); this.l = new Loc(); }
  url() { return 'http://mac/full/'; }
  isClosed() { return false; }
  mainFrame() { return this.f; }
  locator() { return this.l; }
  evaluate() { return new Promise(() => {}); }
  title() { return Promise.resolve('x'); }
}
class Context extends EventEmitter { newPage() { const p = new Page(); this.emit('page', p); return Promise.resolve(p); } }
class Browser extends EventEmitter { newContext() { return Promise.resolve(new Context()); } }

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

test('says which call waits, from which line, and which request has no answer; then ends the run as failed', async () => {
  const lines = [];
  const ends = [];
  const dog = createWatchdog({ suite: 's', ms: 80, log: (l) => lines.push(l), exit: (c) => ends.push(c),
    kill: () => ends.push('kill'), more: () => ['more'] });
  const b = dog.browser(new Browser());
  dog.step('one');
  const page = await (await b.newContext()).newPage();
  await page.title();
  dog.step(null);
  dog.step('two');
  page.emit('request', { url: () => 'http://mac/v/1/styles.css' });
  page.emit('console', { type: () => 'error', text: () => 'boom' });
  page.evaluate('1 + 1');
  await sleep(200);
  dog.stop();
  assert.deepEqual(ends, ['kill', 1], 'once');
  const out = lines.join('\n');
  assert.match(out, /Now in “two”; the last to end was “one”/);
  assert.match(out, /page\.evaluate\(1 \+ 1\).*watchdog\.test\.mjs:\d+/);
  assert.doesNotMatch(out, /page\.title/, 'what has answered is not listed');
  assert.match(out, /no answer for .*styles\.css/);
  assert.match(out, /error: boom/);
  assert.match(out, /more/);
});

test('a suite that goes on is left alone', async () => {
  const ends = [];
  const dog = createWatchdog({ suite: 's', ms: 100, log: () => {}, exit: (c) => ends.push(c) });
  for (let i = 0; i < 6; i++) {
    dog.step(`t${i}`);
    await sleep(40);
    dog.step(null);
  }
  dog.stop();
  assert.deepEqual(ends, []);
});
