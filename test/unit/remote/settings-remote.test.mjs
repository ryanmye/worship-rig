// Full remote, step 8 (REMOTE-FULL §4.10 / §4.15; busv2-review S2, round 2 S2-1 / N2-4): Settings › Mac › Remote
// (app/js/views/settings-remote.js) over the REAL native-shell/40-bus.js and a fake RigBus that answers as
// rig_remote_info_json does: the Full remote switch, the request cards in both Allow variants, the 1 s decision lock,
// the devices and basic-page lists, names as text. The DOM is test/unit/remote/mini-dom.mjs (Playwright: the
// native-shell suite).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  mountRemote, requestCards, deviceRows, basicRows, pickChoices, usedAgo, tierLabel, ALLOW_VARIANT, DECISION_LOCK_MS,
  phoneAdmissions,
  FULL_REMOTE_HINT, ago, inTime, deviceTimes, TIMES_REFRESH_MS,
} from '../../../app/js/views/settings-remote.js';
import { loadShell, plain } from '../native-shell/fake-shell.mjs';
import { helpers, El } from './mini-dom.mjs';

const EVIL = 'Ryan’s <img src=x onerror=alert(1)> iPhone';

/** A fake RigBus + rig_remote: the registry, the 1 s decision gap and the check number as the C++ keeps them. */
function fakeServer(clock) {
  const st = {
    on: true, v2: true, fullRemote: true, screenLocked: false, port: 8450, code: '123456', paired: 3, pausedSec: 0,
    pairingSec: 0, addresses: [{ name: 'en0', ip: '192.168.1.20' }], url: 'http://192.168.1.20:8450/', qr: null,
    devices: [
      { id: 'd1', name: EVIL, tier: 'control', address: '192.168.1.30', check: 47, pendingSec: 100,
        lastSeenSec: 5, trustedSinceSec: null, trustEndsSec: null },
      { id: 'd2', name: 'iPad', tier: 'trusted', address: '192.168.1.31', check: null, pendingSec: 0,
        lastSeenSec: 125, trustedSinceSec: 7300, trustEndsSec: 35900 },
      { id: 'd3', name: 'Laptop', tier: 'control', address: '192.168.1.32', check: null, pendingSec: 0,
        lastSeenSec: 4000, trustedSinceSec: null, trustEndsSec: null },
    ],
    basic: [{ id: 'p7', address: '192.168.1.40', usedSec: 125 }],
  };
  let decidedAt = -Infinity;
  const requests = () => st.devices.filter((d) => d.check !== null)
    .map((d) => ({ device: d.id, name: d.name, address: d.address, check: d.check, sec: d.pendingSec,
      scope: d.want || 'full', ...(d.picks ? { picks: d.picks } : {}) }));
  // D52: devices[] carry a pending request's scope, as the C++ does
  const devices = () => st.devices.map((d) => ({ ...d, scope: d.check !== null ? d.want || 'full' : null }));
  const info = (extra = {}) => ({ ...st, devices: devices(), requests: requests(), pending: requests()[0] || null,
    ...extra });
  const dev = (id) => st.devices.find((d) => d.id === id);
  const handlers = {
    remoteInfo: () => info(),
    remoteSetEnabled: (b) => ((st.on = b.on), info()),
    remoteSetFull: (b) => ((st.fullRemote = b.on), (st.v2 = b.on && st.on), info()),
    remoteAllow: (b) => {
      const d = dev(b.device);
      if (!d || d.check === null || d.check !== b.check || clock.t - decidedAt < 1000) return info({ ok: false });
      decidedAt = clock.t;
      d.tier = d.want === 'charts' ? 'charts' : 'trusted'; // D52: grants what was asked
      d.check = null;
      return info({ ok: true });
    },
    // D52
    remoteAllowScope: (b) => {
      const d = dev(b.device);
      if (!d || d.check === null || d.check !== b.check || clock.t - decidedAt < 1000) return info({ ok: false });
      if (b.scope === 'full' && d.want === 'charts') return info({ ok: false }); // never more than asked
      decidedAt = clock.t;
      d.tier = b.scope === 'charts' ? 'charts' : 'trusted';
      d.check = null;
      return info({ ok: true });
    },
    remoteSetCharts: (b) => {
      const d = dev(b.device);
      if (!d || d.tier !== 'trusted') return info({ ok: false });
      d.tier = 'charts';
      return info({ ok: true });
    },
    remoteSetPhonesCanApprove: (b) => ((st.phonesCanApprove = b.on), info()),
    remoteDeny: (b) => {
      const d = dev(b.device);
      if (!d || d.check === null) return info({ ok: false });
      decidedAt = clock.t;
      d.check = null;
      return info({ ok: true });
    },
    remoteSetControl: (b) => {
      const d = dev(b.device);
      if (!d) return info({ ok: false });
      d.tier = 'control';
      return info({ ok: true });
    },
    remoteRemove: (b) => {
      const n = st.devices.length;
      st.devices = st.devices.filter((d) => d.id !== b.device);
      return info({ ok: st.devices.length < n });
    },
    remoteRemovePairing: (b) => {
      const n = st.basic.length;
      st.basic = st.basic.filter((p) => p.id !== b.id);
      return info({ ok: st.basic.length < n });
    },
  };
  return { st, info, handlers };
}

function clockTimers() {
  const c = { t: 1000, q: new Map(), iv: new Map(), id: 0 };
  c.tickIntervals = (ms) => [...c.iv.values()].filter((v) => !ms || v.ms === ms).forEach((v) => v.fn());
  c.timers = {
    setTimeout: (fn, ms) => (c.q.set(++c.id, { fn, at: c.t + (ms || 0) }), c.id),
    clearTimeout: (i) => c.q.delete(i),
    // intervals: kept in `c.iv` (the pairing countdown and the times refresh); `c.tickIntervals()` runs each once
    setInterval: (fn, ms) => (c.iv.set(++c.id, { fn, ms }), c.id),
    clearInterval: (i) => c.iv.delete(i),
  };
  c.advance = (ms) => {
    c.t += ms;
    for (const [i, e] of [...c.q.entries()].sort((a, b) => a[1].at - b[1].at)) {
      if (e.at <= c.t) {
        c.q.delete(i);
        e.fn();
      }
    }
  };
  return c;
}

const settle = () => new Promise((r) => setTimeout(r, 0));

async function setup(o = {}) {
  const clock = clockTimers();
  const server = fakeServer(clock);
  if (o.edit) o.edit(server.st);
  const shell = loadShell({ handlers: server.handlers });
  if (o.noFull) delete shell.win.rig.remote.setFullRemote;
  const view = mountRemote({ rig: shell.win.rig, ...helpers(), allowVariant: o.variant, now: () => clock.t,
    random: o.random, timers: clock.timers });
  await settle();
  await settle();
  const q = (id) => view.el.querySelector(`[data-testid="${id}"]`);
  const qa = (id) => view.el.querySelectorAll(`[data-testid="${id}"]`);
  const calls = () => shell.handler.calls.filter((c) => c.m !== 'remoteInfo').map((c) => plain(c));
  const push = () => shell.win.__rigShell.remoteInfo(JSON.stringify(server.info()));
  return { clock, server, shell, view, q, qa, calls, push };
}

test('pure parts: the lists from info, tier words, pickChoices, usedAgo', () => {
  assert.equal(ALLOW_VARIANT, 'pick', 'Ryan, 2026-11-29 (N2-4)');
  assert.equal(DECISION_LOCK_MS, 1000);
  assert.deepEqual(requestCards({ on: false, requests: [{ device: 'd1', check: 47 }] }), []);
  assert.deepEqual(requestCards({ on: true, requests: [
    { device: 'd1', name: 'A', address: '1.2.3.4', check: 47, sec: 9.6 },
    { device: '', check: 1 }, { device: 'd2', check: '47' }, null] }),
  [{ device: 'd1', name: 'A', address: '1.2.3.4', check: 47, sec: 10, scope: 'full', picks: null }]);
  assert.deepEqual(deviceRows({ on: true, devices: [{ id: 'd1', name: '', tier: 'trusted', check: null },
    { id: 'd2', tier: 'admin' }, { id: 'd3', name: 'x', tier: 'control', check: 12, address: 'a' }] }),
  [{ id: 'd1', name: 'A device', tier: 'trusted', address: '', pending: false, lastSeenSec: null,
    trustedSinceSec: null, trustEndsSec: null, scope: null, approvedBy: null, approvedByName: null, admitted: [],
    admittedNames: [], macLimited: false },
  { id: 'd3', name: 'x', tier: 'control', address: 'a', pending: true, lastSeenSec: null, trustedSinceSec: null,
    trustEndsSec: null, scope: 'full', approvedBy: null, approvedByName: null, admitted: [], admittedNames: [],
    macLimited: false }]);
  assert.deepEqual(basicRows({ on: true, basic: [{ id: 'p1', address: 'b', usedSec: 3.2 }, { id: 3 }] }),
    [{ id: 'p1', address: 'b', usedSec: 3 }]);
  assert.equal(tierLabel('trusted'), 'Full access');
  assert.equal(tierLabel('control'), 'Control');
  for (let seed = 0; seed < 50; seed++) {
    let x = seed / 50;
    const rnd = () => ((x = (x * 9301 + 0.49297) % 1));
    const c = pickChoices(47, rnd);
    assert.equal(c.length, 3);
    assert.ok(c.includes(47));
    assert.equal(new Set(c).size, 3, 'three different numbers');
    for (const n of c) assert.ok(n >= 10 && n <= 99, 'two digits, like the check');
  }
  assert.deepEqual(pickChoices(47, () => 0).sort(), [10, 11, 47], 'a broken random() still gives three');
  assert.equal(usedAgo(5), 'used just now');
  assert.equal(usedAgo(125), 'used 2 min ago');
  assert.equal(usedAgo(7300), 'used 2 h ago');
});

test('Full remote switch: shown with setFullRemote, follows info.fullRemote, restarts through remoteSetFull',
  async () => {
    const s = await setup({ edit: (st) => Object.assign(st, { fullRemote: false, v2: false }) });
    const sw = s.q('setting-remote-full');
    assert.ok(sw, 'the switch');
    assert.equal(sw.getAttribute('aria-pressed'), 'false');
    assert.ok(s.view.el.textContent.includes(FULL_REMOTE_HINT));
    assert.equal(s.q('remote-full').hidden, true, 'no full-remote lists while v2 is off');
    sw.click();
    await settle();
    assert.deepEqual(s.calls(), [{ on: true, m: 'remoteSetFull' }]);
    assert.equal(sw.getAttribute('aria-pressed'), 'true');
    assert.equal(s.q('remote-full').hidden, false);
    const old = await setup({ noFull: true });
    assert.equal(old.q('setting-remote-full'), null, 'a shell without it: no switch');
    assert.equal(old.q('remote-full').hidden, true);
  });

test('request card (confirm): name and address as text, the check number, Allow passes it; 1 s lock', async () => {
  const s = await setup({ variant: 'confirm' });
  const cards = s.qa('remote-request');
  assert.equal(cards.length, 1);
  const card = cards[0];
  assert.equal(card.dataset.device, 'd1');
  assert.equal(card.querySelector('[data-testid="remote-req-check"]').textContent, 'Check number 47');
  assert.ok(card.textContent.includes(`${EVIL} asks for full access.`), 'the name verbatim, as text');
  assert.ok(card.textContent.includes('From 192.168.1.30.'));
  assert.ok(card.textContent.includes('Does the phone show this number?'));
  assert.equal(card.all().filter((e) => e.tagName === 'IMG').length, 0, 'no element from the name');
  const allow = () => s.q('remote-req-allow');
  assert.equal(allow().disabled, true, 'S2: a new request waits 1 s');
  assert.equal(s.q('remote-req-deny').disabled, true);
  assert.equal(allow().click(), false);
  s.clock.advance(DECISION_LOCK_MS - 1);
  assert.equal(allow().disabled, true);
  s.clock.advance(30);
  assert.equal(allow().disabled, false, 'pressable after the lock (the view re-rendered itself)');
  const btn = allow();
  btn.click();
  btn.click(); // a double click: the second one is refused here (and by the server's 1 s gap)
  await settle();
  assert.deepEqual(s.calls(), [{ device: 'd1', check: 47, m: 'remoteAllow' }]);
  assert.equal(s.qa('remote-request').length, 0, 'allowed: the card is gone');
  assert.match(s.q('remote-status').textContent, /has full access until the remote goes off/);
  const d1 = s.qa('remote-device').find((r) => r.dataset.device === 'd1');
  assert.equal(d1.dataset.tier, 'trusted');
});

test('request card: a re-rendered list locks again; a refused Allow says so and shows the server\'s view',
  async () => {
    const s = await setup({ variant: 'confirm' });
    s.clock.advance(DECISION_LOCK_MS + 30);
    assert.equal(s.q('remote-req-allow').disabled, false);
    // another phone asks: the list changed, so nothing on it can be pressed for a moment
    s.server.st.devices[2].check = 63;
    s.push();
    assert.equal(s.qa('remote-request').length, 2);
    assert.ok(s.qa('remote-req-allow').every((b) => b.disabled), 'S2: the list changed');
    s.clock.advance(DECISION_LOCK_MS + 30);
    // the same list again (an info push for something else): no new lock
    s.push();
    assert.ok(s.qa('remote-req-allow').every((b) => !b.disabled));
    // the request ran out on the server between the push and the click
    s.server.st.devices[0].check = null;
    s.qa('remote-req-allow')[0].click();
    await settle();
    assert.match(s.q('remote-status').textContent, /Couldn’t allow .*: the request changed or ran out/);
    assert.equal(s.qa('remote-request').length, 1, 'the server\'s list, from the refusal\'s info');
    assert.equal(s.qa('remote-request')[0].dataset.device, 'd3');
  });

test('request card (pick): three stable numbers, the right one allows with it, a wrong one is Not now',
  async () => {
    let x = 0.3;
    const random = () => ((x = (x * 7.13 + 0.17) % 1));
    const s = await setup({ variant: 'pick', random });
    const nums = () => s.qa('remote-req-pick').map((b) => Number(b.dataset.n));
    const first = nums();
    assert.equal(first.length, 3);
    assert.ok(first.includes(47));
    assert.equal(s.q('remote-req-check'), null, 'the number is not shown');
    assert.equal(s.q('remote-req-allow'), null);
    assert.ok(s.qa('remote-request')[0].textContent.includes('Which number does the phone show?'));
    s.push();
    assert.deepEqual(nums(), first, 'the same order after a re-render');
    s.clock.advance(DECISION_LOCK_MS + 30);
    const wrong = s.qa('remote-req-pick').find((b) => Number(b.dataset.n) !== 47);
    wrong.click();
    await settle();
    assert.deepEqual(s.calls(), [{ device: 'd1', m: 'remoteDeny' }], 'never an Allow with a wrong number');
    assert.match(s.q('remote-status').textContent, /isn’t the number on .*Nothing was allowed/);
    // it asks again (a new request, the same number for the session)
    s.server.st.devices[0].check = 47;
    s.push();
    s.clock.advance(DECISION_LOCK_MS + 30);
    s.qa('remote-req-pick').find((b) => Number(b.dataset.n) === 47).click();
    await settle();
    assert.deepEqual(s.calls().at(-1), { device: 'd1', check: 47, m: 'remoteAllow' });
    assert.equal(s.qa('remote-request').length, 0);
  });

test('devices: name · tier · address; Make trusted only leads to a request; Make control, Remove; locked 1 s',
  async () => {
    const s = await setup({ variant: 'confirm' });
    s.clock.advance(DECISION_LOCK_MS + 30);
    const rows = s.qa('remote-device');
    assert.deepEqual(rows.map((r) => r.dataset.device), ['d1', 'd2', 'd3']);
    assert.equal(rows[0].querySelector('[data-testid="remote-device-meta"]').textContent,
      ' · Control · 192.168.1.30 · asks for full access');
    assert.ok(rows[0].textContent.startsWith(EVIL), 'the name as text');
    assert.equal(rows[1].querySelector('[data-testid="remote-device-meta"]').textContent,
      ' · Full access · 192.168.1.31');
    const trust1 = rows[0].querySelector('[data-testid="remote-device-trust"]');
    const trust3 = rows[2].querySelector('[data-testid="remote-device-trust"]');
    assert.equal(trust1.disabled, false, 'it has a request');
    assert.equal(trust3.disabled, true, 'no request: the phone has to ask first (R2)');
    trust1.click();
    assert.equal(s.calls().length, 0, 'Make trusted never raises a tier by itself');
    // remote-mac-skeptic N2: the card gets the focus (not Allow), and its buttons wait the lock
    assert.equal(El.focused, s.q('remote-request'));
    assert.equal(El.focused.getAttribute('tabindex'), '-1');
    assert.equal(s.q('remote-req-allow').disabled, true);
    s.clock.advance(DECISION_LOCK_MS + 30);
    assert.equal(rows[1].querySelector('[data-testid="remote-device-trust"]'), null, 'trusted: no Make trusted');
    s.qa('remote-device')[1].querySelector('[data-testid="remote-device-control"]').click();
    await settle();
    assert.deepEqual(s.calls(), [{ device: 'd2', m: 'remoteSetControl' }]);
    assert.equal(s.qa('remote-device')[1].dataset.tier, 'control');
    const rm = s.qa('remote-device')[2].querySelector('[data-testid="remote-device-remove"]');
    assert.equal(rm.disabled, true, 'S2: every decision locks the buttons for a moment');
    s.clock.advance(DECISION_LOCK_MS + 30);
    s.qa('remote-device')[2].querySelector('[data-testid="remote-device-remove"]').click();
    await settle();
    assert.deepEqual(s.calls().at(-1), { device: 'd3', m: 'remoteRemove' });
    assert.deepEqual(s.qa('remote-device').map((r) => r.dataset.device), ['d1', 'd2']);
  });

test('basic page pairings: listed with their address, Remove → remoteRemovePairing', async () => {
  const s = await setup();
  s.clock.advance(DECISION_LOCK_MS + 30);
  const rows = s.qa('remote-basic-row');
  assert.equal(rows.length, 1);
  assert.equal(rows[0].dataset.pairing, 'p7');
  assert.ok(rows[0].textContent.startsWith('basic page · 192.168.1.40 · used 2 min ago'));
  rows[0].querySelector('[data-testid="remote-basic-remove"]').click();
  await settle();
  assert.deepEqual(s.calls(), [{ id: 'p7', m: 'remoteRemovePairing' }]);
  assert.equal(s.qa('remote-basic-row').length, 0);
  assert.equal(s.q('remote-basic').hidden, true, 'an empty list hides');
});

test('the full-remote lists hide with the server off; destroy stops the lock timer', async () => {
  const s = await setup();
  assert.equal(s.q('remote-full').hidden, false);
  s.server.st.on = false;
  s.push();
  assert.equal(s.q('remote-full').hidden, true);
  s.view.destroy();
  assert.equal(s.clock.q.size, 0, 'no timer left');
});

test('N3: a new name on a card, or a device row changing, locks the buttons again', async () => {
  const s = await setup({ variant: 'confirm' });
  s.clock.advance(DECISION_LOCK_MS + 30);
  assert.equal(s.q('remote-req-allow').disabled, false);
  s.server.st.devices[0].name = 'Someone else';
  s.push();
  assert.equal(s.q('remote-req-allow').disabled, true, 'the same device and number, another name');
  assert.ok(s.qa('remote-request')[0].textContent.includes('Someone else asks'));
  s.clock.advance(DECISION_LOCK_MS + 30);
  assert.equal(s.qa('remote-device')[1].querySelector('[data-testid="remote-device-remove"]').disabled, false);
  s.server.st.devices.splice(2, 1); // a row goes (Remove from elsewhere): the rows under the cursor move
  s.push();
  assert.equal(s.qa('remote-device')[1].querySelector('[data-testid="remote-device-remove"]').disabled, true);
  s.clock.advance(DECISION_LOCK_MS + 30);
  s.push(); // nothing changed: no new lock
  assert.equal(s.qa('remote-device')[1].querySelector('[data-testid="remote-device-remove"]').disabled, false);
});

test('Ryan 2026-11-29: the default card is pick (three numbers, no number shown)', async () => {
  const s = await setup();
  assert.equal(s.qa('remote-req-pick').length, 3);
  assert.equal(s.q('remote-req-check'), null);
  assert.equal(s.q('remote-req-allow'), null);
});

test('Ryan 2026-11-29: devices show last seen, full access since and when it ends; read again every 30 s', async () => {
  assert.equal(ago(5), 'just now');
  assert.equal(ago(125), '2 min ago');
  assert.equal(ago(7300), '2 h ago');
  assert.equal(ago(200000), '2 days ago');
  assert.equal(inTime(30), 'in under a minute');
  assert.equal(inTime(600), 'in 10 min');
  assert.equal(inTime(36000), 'in 10 h');
  assert.equal(inTime(35900), 'in 9 h 58 min');
  assert.equal(deviceTimes({ tier: 'control', lastSeenSec: 4000, trustedSinceSec: null, trustEndsSec: null }),
    'last seen 1 h ago');
  assert.equal(deviceTimes({ tier: 'trusted', lastSeenSec: 125, trustedSinceSec: 7300, trustEndsSec: 35900 }, 60),
    'last seen 3 min ago · full access since 2 h ago · ends in 9 h 57 min');
  assert.equal(deviceTimes({ tier: 'trusted', lastSeenSec: null, trustedSinceSec: null, trustEndsSec: 10 }, 60),
    'ends in under a minute', 'never below zero');
  const s = await setup();
  const times = () => s.qa('remote-device-times').map((e) => e.textContent);
  assert.deepEqual(times(), ['last seen just now',
    'last seen 2 min ago · full access since 2 h ago · ends in 9 h 58 min', 'last seen 1 h ago']);
  assert.match(s.qa('remote-device-times')[1].getAttribute('title'), /12 h without use, or 24 h after Allow/);
  // the 30 s refresh reads info again (last seen moved without a registry change)
  const n = s.shell.handler.calls.filter((c) => c.m === 'remoteInfo').length;
  s.server.st.devices[1].lastSeenSec = 0;
  s.clock.tickIntervals(TIMES_REFRESH_MS);
  await settle();
  assert.equal(s.shell.handler.calls.filter((c) => c.m === 'remoteInfo').length, n + 1);
  assert.equal(times()[1], 'last seen just now · full access since 2 h ago · ends in 9 h 58 min');
  // no devices: no refresh timer
  s.server.st.devices = [];
  s.push();
  assert.equal([...s.clock.iv.values()].filter((v) => v.ms === TIMES_REFRESH_MS).length, 0);
  s.view.destroy();
});

// ---- D52: Charts & notes level, scopes, phone approval

test('D52: charts rows ("Charts & notes", Make control), Make charts on full access, "allowed by" a phone',
  async () => {
    const s = await setup({ edit: (st) => {
      st.devices[2].tier = 'charts';
      st.devices[2].trustedSinceSec = 60;
      st.devices[2].trustEndsSec = 43190;
      st.devices[2].approvedBy = 'd2';
    } });
    s.clock.advance(DECISION_LOCK_MS + 30);
    const rows = s.qa('remote-device');
    const meta = (r) => r.querySelector('[data-testid="remote-device-meta"]').textContent;
    assert.equal(meta(rows[2]), ' · Charts & notes · 192.168.1.32');
    assert.equal(rows[2].dataset.tier, 'charts');
    assert.equal(rows[2].querySelector('[data-testid="remote-device-times"]').textContent,
      'last seen 1 h ago · charts & notes since 1 min ago · ends in 11 h 59 min · allowed by iPad');
    assert.ok(rows[2].querySelector('[data-testid="remote-device-control"]'), 'charts: Make control');
    assert.equal(rows[2].querySelector('[data-testid="remote-device-charts"]'), null, 'charts: no Make charts');
    assert.equal(rows[2].querySelector('[data-testid="remote-device-trust"]').disabled, true, 'up only by a request');
    assert.equal(rows[0].querySelector('[data-testid="remote-device-charts"]'), null, 'control: no Make charts');
    rows[1].querySelector('[data-testid="remote-device-charts"]').click();
    await settle();
    assert.deepEqual(s.calls(), [{ device: 'd2', m: 'remoteSetCharts' }]);
    assert.equal(s.qa('remote-device')[1].dataset.tier, 'charts');
    assert.match(s.qa('remote-device')[2].querySelector('[data-testid="remote-device-times"]').textContent,
      /allowed by iPad$/, 'the approver by name');
  });

test('D52: a charts request says so and grants charts; the server\'s picks are used as they are', async () => {
  const s = await setup({ edit: (st) => Object.assign(st.devices[0], { want: 'charts', picks: [80, 47, 12] }) });
  const card = s.q('remote-request');
  assert.equal(card.dataset.scope, 'charts');
  assert.ok(card.textContent.includes(`${EVIL} asks for charts & notes.`));
  assert.equal(s.q('remote-req-charts-only'), null, 'nothing less to offer');
  assert.deepEqual(s.qa('remote-req-pick').map((b) => Number(b.dataset.n)), [80, 47, 12]);
  assert.match(s.qa('remote-device')[0].querySelector('[data-testid="remote-device-meta"]').textContent,
    /asks for charts & notes$/);
  s.clock.advance(DECISION_LOCK_MS + 30);
  s.qa('remote-req-pick').find((b) => b.dataset.n === '47').click();
  await settle();
  assert.deepEqual(s.calls(), [{ device: 'd1', check: 47, m: 'remoteAllow' }], 'grants what was asked');
  assert.equal(s.qa('remote-device')[0].dataset.tier, 'charts');
  assert.match(s.q('remote-status').textContent, /has charts & notes until the remote goes off/);
});

test('D52: on a full request, "Charts & notes only" makes the pick grant charts (allowScope); confirm has a button',
  async () => {
    const s = await setup();
    const only = () => s.q('remote-req-charts-only');
    assert.equal(only().getAttribute('aria-pressed'), 'false');
    only().click(); // a choice, not a decision: no lock, nothing sent
    assert.equal(only().getAttribute('aria-pressed'), 'true');
    assert.equal(s.calls().length, 0);
    s.clock.advance(DECISION_LOCK_MS + 30);
    s.qa('remote-req-pick').find((b) => b.dataset.n === '47').click();
    await settle();
    assert.deepEqual(s.calls(), [{ device: 'd1', check: 47, scope: 'charts', m: 'remoteAllowScope' }]);
    assert.equal(s.qa('remote-device')[0].dataset.tier, 'charts');
    const c = await setup({ variant: 'confirm' });
    c.clock.advance(DECISION_LOCK_MS + 30);
    assert.equal(c.q('remote-req-charts-only').textContent, 'Allow charts & notes only');
    c.q('remote-req-charts-only').click();
    await settle();
    assert.deepEqual(c.calls(), [{ device: 'd1', check: 47, scope: 'charts', m: 'remoteAllowScope' }]);
  });

test('D52: the "Phones can approve requests" switch (on unless info says off)', async () => {
  const s = await setup();
  const sw = s.q('setting-remote-phones-approve');
  assert.ok(sw);
  assert.equal(sw.getAttribute('aria-pressed'), 'true', 'on by default (Ryan)');
  sw.click();
  await settle();
  assert.deepEqual(s.calls(), [{ on: false, m: 'remoteSetPhonesCanApprove' }]);
  assert.equal(sw.getAttribute('aria-pressed'), 'false');
});

// ---- D52 review 7

test('REVIEW-7: a phone\'s admitted devices under it ("Removing … also ends what it allowed"); "Mac: charts only"',
  async () => {
    const s = await setup({ edit: (st) => {
      st.devices[1].admitted = ['d3'];
      Object.assign(st.devices[2], { tier: 'charts', approvedBy: 'd2', trustedSinceSec: 60, trustEndsSec: 40000 });
      st.devices[0].macLimited = true;
    } });
    const rows = s.qa('remote-device');
    assert.equal(rows[1].querySelector('[data-testid="remote-device-admitted"]').textContent,
      'Allowed by this phone: Laptop. Removing iPad also ends what it allowed.');
    assert.equal(rows[0].querySelector('[data-testid="remote-device-admitted"]'), null);
    assert.match(rows[0].querySelector('[data-testid="remote-device-meta"]').textContent, / · Mac: charts only$/);
    assert.equal(phoneAdmissions(s.server.info()), 1);
  });

test('REVIEW-7: "Phones can approve" off asks first while phone admissions exist; Keep on sends nothing', async () => {
  const s = await setup({ edit: (st) => {
    st.devices[1].admitted = ['d3'];
    Object.assign(st.devices[2], { tier: 'charts', approvedBy: 'd2' });
  } });
  const sw = s.q('setting-remote-phones-approve');
  sw.click();
  await settle();
  const ask = s.q('remote-approve-confirm');
  assert.equal(ask.hidden, false);
  assert.ok(ask.textContent.includes('This ends access given by phones (1 device).'));
  assert.equal(sw.getAttribute('aria-pressed'), 'true', 'still on until confirmed');
  assert.deepEqual(s.calls(), []);
  s.q('remote-approve-confirm-keep').click();
  assert.equal(ask.hidden, true);
  assert.deepEqual(s.calls(), []);
  sw.click();
  await settle();
  s.q('remote-approve-confirm-off').click();
  await settle();
  assert.deepEqual(s.calls(), [{ on: false, m: 'remoteSetPhonesCanApprove' }]);
  // no admissions: off at once
  const t = await setup();
  t.q('setting-remote-phones-approve').click();
  await settle();
  assert.deepEqual(t.calls(), [{ on: false, m: 'remoteSetPhonesCanApprove' }]);
  assert.equal(t.q('remote-approve-confirm').hidden, true);
});

// ---- switch-on review B (Mac side)

test('review B S2: "Charts & notes only" shows on / off, and the picks and a line say what picking grants',
  async () => {
    const s = await setup();
    const only = () => s.q('remote-req-charts-only');
    const grants = () => s.qa('remote-req-pick-grant').map((e) => e.textContent);
    assert.equal(only().textContent, '☐ Charts & notes only');
    assert.equal(only().getAttribute('aria-pressed'), 'false');
    assert.equal(only().classList.contains('on'), false);
    assert.deepEqual(grants(), ['Allow full access', 'Allow full access', 'Allow full access']);
    assert.equal(s.q('remote-req-gives').textContent, 'Picking the number gives: Full access');
    assert.match(s.qa('remote-req-pick')[0].getAttribute('aria-label'), /: allow full access$/);
    only().click();
    assert.equal(only().textContent, '☑ Charts & notes only');
    assert.equal(only().getAttribute('aria-pressed'), 'true');
    assert.equal(only().classList.contains('on'), true, 'the .ed-btn.on look');
    assert.deepEqual(grants(), ['Allow charts & notes', 'Allow charts & notes', 'Allow charts & notes']);
    assert.equal(s.q('remote-req-gives').textContent, 'Picking the number gives: Charts & notes');
    only().click();
    assert.equal(only().classList.contains('on'), false, 'and off again');
    // a charts request: nothing to choose, the picks say charts & notes
    const c = await setup({ edit: (st) => Object.assign(st.devices[0], { want: 'charts' }) });
    assert.equal(c.q('remote-req-charts-only'), null);
    assert.deepEqual(c.qa('remote-req-pick-grant').map((e) => e.textContent),
      ['Allow charts & notes', 'Allow charts & notes', 'Allow charts & notes']);
    assert.equal(c.q('remote-req-gives').textContent, 'Picking the number gives: Charts & notes');
  });

test('review B S7: the hints name every level; the requests group is not "for full access"', async () => {
  const s = await setup();
  assert.match(FULL_REMOTE_HINT, /Control .*Charts & notes .*Full access/);
  assert.equal(s.q('remote-requests').getAttribute('aria-label'), 'Requests for access');
});

test('Windows: what keeps phones out is said until one has paired; the Mac’s info never says it', async () => {
  const { networkHint } = await import('../../../app/js/views/settings-remote.js');
  const on = (x) => networkHint({ on: true, paired: 0, ...x });
  assert.equal(on({}), '');
  assert.equal(on({ firewall: 'allowed', network: 'private' }), '');
  assert.equal(on({ firewall: 'off', network: 'public' }), '');
  assert.equal(on({ firewall: 'unknown', network: 'unknown' }), '');
  assert.match(on({ firewall: 'blocked', network: 'public' }), /firewall is keeping phones out/);
  assert.match(on({ firewall: 'allowed', network: 'public' }), /Private network/);
  assert.match(on({ firewall: 'none', network: 'private' }), /If Windows asks/);
  assert.equal(on({ firewall: 'blocked', paired: 1 }), '', 'a phone got through');
  assert.equal(networkHint({ on: false, firewall: 'blocked' }), '');
  assert.equal(networkHint(null), '');
});
