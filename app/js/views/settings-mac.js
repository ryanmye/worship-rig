// Settings parts that only exist in the Mac app (v11-electron): global shortcuts in Settings › Menu bar and the
// "update available" line in Settings › About. Both are quiet by default: shortcuts are off until switched on, and
// the update line only says something when there is something to say. Nothing here ever opens a dialog over Perform.
// Writes go through store.set (settings.hotkeys / settings.updateCheck; shell-mirror.js passes them to Electron main);
// the rest is window.rig (main's registration results, "Check now", opening the download in the browser).
import {
  HOTKEY_ACTIONS, MASTER_STEP_DB, acceleratorError, acceleratorFromEvent, formatAccelerator, hotkeyConflict, hotkeysOf,
  DEFAULT_HOTKEYS, HOTKEY_TEST_MS, hotkeyTestInit, hotkeyTestStep, hotkeyTestPhase,
} from '../shared/hotkeys.js';
import { isWindows, os } from '../shared/platform.js';
import { say } from './components/voice.js';

/** Plain words for main.js's per-shortcut state (HotkeyStatus.keys[id].state). */
export const HOTKEY_STATE_TEXT = Object.freeze({
  taken: 'Another app already uses this. Pick another.',
  invalid: 'This combination can’t be used. Pick another.',
});
/** Plain words for a failed "Check now" (UpdateStatus.error). An automatic check never shows its error. */
export const UPDATE_ERROR_TEXT = Object.freeze({
  offline: 'Couldn’t reach GitHub. Check the internet connection and try again.',
  'rate-limited': 'GitHub is busy right now. Try again in an hour.',
  'bad-response': 'GitHub sent an unexpected answer. Try again later.',
});
/**
 * AUTOUPDATE (2.0.2): why "Update and restart" can't run from where this copy is (UpdateStatus.install.reason,
 * RigUpdateLocation in Swift). Download stays as the way to update.
 */
export const INSTALL_PLACE_TEXT = Object.freeze({
  translocated: 'To update in one click, move Worship Rig to the Applications folder and open it from there.',
  'read-only': 'Worship Rig is running from the disk image. Drag it to Applications and open it from there to '
    + 'update in one click.',
  'not-writable': os('This Mac account can’t change the Worship Rig app in its folder, so it can’t update itself.'),
  // Windows (src/update/update.h)
  zip: 'This copy came from the zip, so it can’t update itself. Download gets the setup, which can: it installs beside this '
    + 'copy and finds your songs.',
});
/** AUTOUPDATE (2.0.2): a failed "Update and restart" (UpdateStatus.install.error). Nothing was installed. */
export const INSTALL_ERROR_TEXT = Object.freeze({
  offline: 'Couldn’t reach GitHub. Check the internet connection and try again.',
  download: 'The download didn’t finish. Try again, or use Download.',
  checksum: 'The download didn’t match its checksum, so nothing was installed. Try again, or use Download.',
  unzip: 'The download couldn’t be opened, so nothing was installed. Try again, or use Download.',
  bundle: 'The download isn’t an update this Mac can use, so nothing was installed. Use Download instead.',
  'no-release': 'That version isn’t available any more. Check again later.',
  'no-asset': 'This version can’t be installed in one click. Use Download instead.',
  'bad-response': 'GitHub sent an unexpected answer. Try again later.',
  'quit-cancelled': 'Restart cancelled. Nothing was installed.',
  disk: 'There isn’t enough room on the disk for the update, so nothing was installed.',
});
const INSTALL_FALLBACK_TEXT = 'The update didn’t work, so nothing was installed. Use Download instead.';
const INSTALL_WORKING = Object.freeze({ checking: true, downloading: true, verifying: true, restarting: true });

/**
 * Is this window.rig the Mac's? Electron reports process.platform ('darwin'), the native Mac shell 'macos'
 * (n0-skeptic O2: only 'darwin' counted, so the native app showed Ctrl+Alt+Super words and no "macOS can't tell"
 * hint). No platform at all counts as the Mac, as before: only the Mac apps have setHotkeys.
 * @param {*} platform window.rig.platform
 * @returns {boolean}
 */
export function isMacPlatform(platform) {
  return !platform || platform === 'darwin' || platform === 'macos';
}

/** The Windows app's own hints: its icon has a menu, and AltGr is Ctrl+Alt there. */
export const WINDOWS_KEYS_HINT = 'Click a shortcut, then press the new keys. Esc cancels; Delete leaves that one without '
  + 'a shortcut. Next and previous song go through the setlist like → and ← in Perform. If your keyboard has an AltGr '
  + 'key, include the Windows key: Ctrl+Alt alone types characters there.';

/** v11-decisions: actions whose label is voice copy (shared/voice.js); the rest read HOTKEY_ACTIONS' label. */
const LABEL_VOICE = Object.freeze({ nextSong: 'hotkeyNextSong', prevSong: 'hotkeyPrevSong' });
const labelOf = (a) => (LABEL_VOICE[a.id] ? say(LABEL_VOICE[a.id]) : a.label);

const LABEL_HINT = Object.freeze({
  masterUp: `+${MASTER_STEP_DB} dB`,
  masterDown: `−${MASTER_STEP_DB} dB`,
});

/** "today", "yesterday", "3 days ago" (for "checked …"). */
function ago(ms, now = Date.now()) {
  const days = Math.floor((now - ms) / 86400000);
  if (!Number.isFinite(days) || days <= 0) return 'today';
  return days === 1 ? 'yesterday' : `${days} days ago`;
}

/**
 * Global shortcuts (Settings › Menu bar). Mounted only when window.rig.setHotkeys exists (the Mac app).
 * v11-hotkey-test (L11-3): a "Test" button per row, and a test right after recording, since macOS can't report a
 * combination another app holds: "Press ⌃⌥⌘] in any app…" → "Works", or after `testMs` the hint to pick another.
 * @param {{store: object, rig: object, h: Function, btn: Function, row: Function, toggle: Function,
 *   testMs?: number}} d  settings.js helpers (h, btn, row), the toggle component, and the test's wait (default
 *   HOTKEY_TEST_MS)
 * @returns {{el: HTMLElement, refresh: () => void, cancel: () => void, destroy: () => void}}
 */
export function mountHotkeys(d) {
  const { store, rig, h, btn, row } = d;
  const mac = isMacPlatform(rig.platform);
  const canTest = typeof rig.testHotkey === 'function';
  const testMs = d.testMs > 0 ? d.testMs : HOTKEY_TEST_MS;
  let status = null; // the last HotkeyStatus from main
  let capturing = null; // action id while recording
  let message = '';
  // v11-hotkey-test: the press-to-test state (shared/hotkeys.js hotkeyTestStep); `armed` = main is in test mode for
  // the active test (or the request is on its way); the timer is this view's (no timers in the engine)
  let test = hotkeyTestInit();
  let armed = false;
  let testTimer = null;
  const cleanups = [];
  const cfg = () => hotkeysOf(store.get().settings);
  const write = (next) => store.set('settings.hotkeys', next);

  const onToggle = d.toggle({ label: 'Work in any app', onChange: (v) => write({ ...cfg(), on: !!v }) });
  onToggle.el.dataset.testid = 'setting-hotkeys-on';
  onToggle.el.dataset.bind = 'settings.hotkeys';
  const keyBtns = {};
  const stateEls = {};
  const testBtns = {};
  const testEls = {};
  const rows = HOTKEY_ACTIONS.map((a) => {
    keyBtns[a.id] = btn('', () => (capturing === a.id ? stop() : start(a.id)), {
      class: 'st-hk-key', 'data-testid': `hotkey-${a.id}`, 'aria-label': `${labelOf(a)} shortcut`,
    });
    keyBtns[a.id].addEventListener('blur', () => {
      if (capturing === a.id) stop();
    });
    stateEls[a.id] = h('span.st-hk-state', { 'data-testid': `hotkey-state-${a.id}`, role: 'status' });
    testBtns[a.id] = btn(say('hotkeyTest'), () => startTest(a.id), {
      class: 'st-hk-test', 'data-testid': `hotkey-test-${a.id}`, 'aria-label': `Test the ${labelOf(a)} shortcut`,
    });
    testEls[a.id] = h('span.st-hk-result', { 'data-testid': `hotkey-result-${a.id}`, role: 'status' });
    return h('div.st-hk-row', { 'data-hotkey': a.id },
      h('span.st-hk-label', {}, labelOf(a), LABEL_HINT[a.id] ? h('span.st-hint', { text: ` ${LABEL_HINT[a.id]}` }) : null),
      keyBtns[a.id],
      testBtns[a.id],
      stateEls[a.id],
      testEls[a.id]);
  });
  const msg = h('p.st-status.warn.st-hk-msg', { 'data-testid': 'hotkey-message', role: 'status', hidden: true });
  const reset = btn('Use the standard keys', () => {
    message = '';
    write({ ...cfg(), keys: { ...DEFAULT_HOTKEYS } });
  }, { class: 'st-hk-reset', 'data-testid': 'hotkey-reset' });
  const list = h('div.st-hk-list', { 'data-testid': 'hotkey-list', hidden: true },
    ...rows,
    h('p.st-hint', { text: isWindows(rig) ? WINDOWS_KEYS_HINT : say('hotkeysListHint') }),
    mac ? h('p.st-hint', { 'data-testid': 'hotkey-mac-taken', text: say('hotkeysMacTakenHint') }) : null,
    msg,
    h('div.st-inline', {}, reset));
  const el = h('div.st-hotkeys', { 'data-testid': 'settings-hotkeys' },
    row('Global shortcuts', onToggle.el, say('hotkeysSub')),
    list);

  function render() {
    const c = cfg();
    onToggle.set(c.on);
    list.hidden = !c.on;
    for (const a of HOTKEY_ACTIONS) {
      const acc = c.keys[a.id];
      const b = keyBtns[a.id];
      const rec = capturing === a.id;
      b.textContent = rec ? 'Press keys…' : acc ? formatAccelerator(acc, { mac }) : 'None';
      b.classList.toggle('recording', rec);
      b.setAttribute('aria-pressed', String(rec));
      b.title = acc ? acc : '';
      const st = status && status.keys && status.keys[a.id];
      // only a result for the combination shown counts (main answers asynchronously)
      const word = st && st.accelerator === acc && c.on && !rec ? HOTKEY_STATE_TEXT[st.state] || '' : '';
      stateEls[a.id].textContent = word;
      stateEls[a.id].dataset.state = st && st.accelerator === acc ? st.state : '';
      // v11-hotkey-test: Test only where main holds the combination shown (taken / invalid already say why not)
      const phase = hotkeyTestPhase(test, a.id, acc);
      const registered = !!(st && st.accelerator === acc && st.state === 'ok');
      const testable = canTest && !rec && c.on && !!acc && (registered || phase === 'testing');
      // not `hidden` (styles.css hides that with !important): the column stays, so the rows stay aligned
      testBtns[a.id].classList.toggle('off', !testable);
      testBtns[a.id].disabled = !testable;
      testBtns[a.id].setAttribute('aria-hidden', String(!testable));
      testBtns[a.id].textContent = say('hotkeyTest');
      testEls[a.id].textContent = phase === 'testing' ? say('hotkeyTesting', { keys: formatAccelerator(acc, { mac }) })
        : phase === 'works' ? say('hotkeyWorks') : phase === 'nothing' ? say('hotkeyNothing') : '';
      testEls[a.id].dataset.phase = phase || '';
      b.classList.toggle('warn', !!word || phase === 'nothing');
    }
    msg.hidden = !message;
    msg.textContent = message;
  }

  function onKey(e) {
    if (!capturing) return;
    const plain = !e.ctrlKey && !e.altKey && !e.metaKey && !e.shiftKey;
    if (plain && e.key === 'Tab') return stop(); // focus moves on
    e.preventDefault();
    e.stopPropagation(); // never a note, sustain or panic while recording
    if (plain && e.key === 'Escape') return stop();
    const id = capturing;
    if (plain && (e.key === 'Backspace' || e.key === 'Delete')) {
      message = '';
      write({ ...cfg(), keys: { ...cfg().keys, [id]: '' } });
      return stop();
    }
    const acc = acceleratorFromEvent(e);
    if (!acc) return; // a modifier on its own: keep waiting for the key
    const err = acceleratorError(acc);
    const other = err ? null : hotkeyConflict(cfg().keys, id, acc);
    if (err) message = err;
    else if (other) message = `${formatAccelerator(acc, { mac })} is already the shortcut for `
      + `${labelOf(HOTKEY_ACTIONS.find((a) => a.id === other))}.`;
    else {
      message = '';
      write({ ...cfg(), keys: { ...cfg().keys, [id]: acc } });
    }
    stop();
    // v11-hotkey-test: test the new combination right away (it arms once main reports it registered)
    if (!err && !other) startTest(id);
  }

  function start(id) {
    if (capturing) stop();
    cancelTest(); // one thing at a time: recording lets go of our shortcuts, so a test could never come through
    capturing = id;
    message = '';
    // settings.js and main.js close Settings on Esc in a window capture listener; this attribute tells them not to
    document.documentElement.setAttribute('data-hotkey-capture', id);
    window.addEventListener('keydown', onKey, true);
    // our own registered combinations would never reach the page: let go of them while recording
    Promise.resolve(rig.pauseHotkeys && rig.pauseHotkeys(true)).catch(() => {});
    render();
    keyBtns[id].focus();
  }
  function stop() {
    if (!capturing) return;
    capturing = null;
    window.removeEventListener('keydown', onKey, true);
    // removed after this keydown has finished travelling, so Settings' own Esc handler still skips it
    setTimeout(() => {
      // v11-hotkey-test: the test that follows a recording keeps the attribute (its Esc cancels the test)
      if (!capturing && !test.active) document.documentElement.removeAttribute('data-hotkey-capture');
    }, 0);
    Promise.resolve(rig.pauseHotkeys && rig.pauseHotkeys(false)).catch(() => {});
    render();
  }

  // ---- v11-hotkey-test: press it to test (one at a time; Esc, a recording or closing Settings cancels)
  function startTest(id) {
    const acc = cfg().keys[id];
    if (!canTest || !acc || capturing) return;
    if (test.active) cancelTest();
    test = hotkeyTestStep(test, { type: 'start', id, accelerator: acc });
    const { token } = test.active;
    clearTimeout(testTimer);
    testTimer = setTimeout(() => onTestTimeout(token), testMs);
    // Esc cancels the test, not Settings: settings.js / main.js leave Esc alone while this attribute is set
    document.documentElement.setAttribute('data-hotkey-capture', 'test');
    window.addEventListener('keydown', onTestKey, true);
    armed = false;
    arm();
    render();
  }
  /** Put main in test mode once it holds the combination under test (right after a recording it may not yet). */
  function arm() {
    const a = test.active;
    if (!a || armed || capturing) return;
    const st = status && status.keys && status.keys[a.id];
    if (!st || st.accelerator !== a.accelerator || status.paused) return; // wait for main's next status
    if (st.state !== 'ok') { // taken / invalid / off: the row says why; there is nothing to test
      cancelTest();
      return;
    }
    armed = true;
    Promise.resolve(rig.testHotkey(a.id, a.accelerator)).then((r) => {
      if (test.active === a && r && r.error) armed = false; // a status push on its way will try again
    }, () => {
      if (test.active === a) armed = false;
    });
  }
  function endTest() {
    clearTimeout(testTimer);
    testTimer = null;
    armed = false;
    window.removeEventListener('keydown', onTestKey, true);
    // after this keydown has finished travelling (an Esc must not reach Settings' own handler), unless recording
    setTimeout(() => {
      if (!capturing && !test.active) document.documentElement.removeAttribute('data-hotkey-capture');
    }, 0);
  }
  function cancelTest() {
    if (!test.active) return;
    const wasArmed = armed;
    test = hotkeyTestStep(test, { type: 'cancel' });
    endTest();
    if (wasArmed && typeof rig.cancelHotkeyTest === 'function') {
      Promise.resolve(rig.cancelHotkeyTest()).catch(() => {});
    }
    render();
  }
  function onTestTimeout(token) {
    if (!test.active || test.active.token !== token) return;
    test = hotkeyTestStep(test, { type: 'timeout', token });
    endTest();
    // main would swallow a late press until its own safety timeout: end its test mode now
    if (typeof rig.cancelHotkeyTest === 'function') Promise.resolve(rig.cancelHotkeyTest()).catch(() => {});
    render();
  }
  function onTestKey(e) {
    if (e.key !== 'Escape' || e.ctrlKey || e.altKey || e.metaKey || e.shiftKey) return;
    e.preventDefault();
    e.stopPropagation(); // never Panic or Settings' own Esc
    cancelTest();
  }
  /** main.js rig:hotkeyTest: {id, fired: true} for the tested press; {fired: false, reason} when main ended it */
  function onTestEvent(ev) {
    if (!ev || typeof ev !== 'object' || !test.active || ev.id !== test.active.id) return;
    if (ev.fired === true) {
      test = hotkeyTestStep(test, { type: 'fired', id: ev.id });
      endTest();
      render();
    } else if (ev.reason === 'changed') {
      armed = false; // main re-registered; the status that follows arms it again if the combination still holds
    }
  }
  if (canTest && typeof rig.onHotkeyTest === 'function') {
    const off = rig.onHotkeyTest(onTestEvent);
    if (typeof off === 'function') cleanups.push(off);
  }

  const setStatus = (s) => {
    if (s && typeof s === 'object' && !s.error && s.keys) {
      status = s;
      arm();
      render();
    }
  };
  if (typeof rig.onHotkeyStatus === 'function') {
    const off = rig.onHotkeyStatus(setStatus);
    if (typeof off === 'function') cleanups.push(off);
  }
  cleanups.push(store.subscribe((_s, paths) => {
    if (paths.some((p) => p === 'settings' || p.startsWith('settings.hotkeys'))) render();
  }));
  render();

  return {
    el,
    refresh() {
      if (typeof rig.getHotkeyStatus === 'function') Promise.resolve(rig.getHotkeyStatus()).then(setStatus, () => {});
      render();
    },
    cancel() {
      message = '';
      stop();
      cancelTest();
      test = hotkeyTestInit(); // a closed Settings forgets the results; the next visit starts quiet
      render();
    },
    destroy() {
      stop();
      cancelTest();
      for (const c of cleanups.splice(0)) c();
      onToggle.destroy?.();
    },
  };
}

/**
 * "Update available" (Settings › About). Mounted only when window.rig.setUpdateCheck exists (the Mac app).
 * @param {{store: object, rig: object, h: Function, btn: Function, row: Function, toggle: Function}} d
 * @returns {{el: HTMLElement, toggleRow: HTMLElement, refresh: () => void, destroy: () => void}}
 */
export function mountUpdates(d) {
  const { store, rig, h, btn, row } = d;
  let status = null;
  let opened = false;
  const cleanups = [];
  const onToggle = d.toggle({ label: 'Check for updates automatically',
    onChange: (v) => store.set('settings.updateCheck', !!v) });
  onToggle.el.dataset.testid = 'setting-update-check';
  onToggle.el.dataset.bind = 'settings.updateCheck';
  const line = h('p.st-status.st-update-line', { 'data-testid': 'update-status', role: 'status' });
  const open = (kind) => async () => {
    const r = await rig.openUpdate(kind);
    if (r && r.error) console.warn('[settings] openUpdate', r.error);
    else if (kind === 'download') {
      opened = true;
      render();
    }
  };
  // AUTOUPDATE (2.0.2): one click downloads, checks and restarts into the new version (Swift does the work)
  const canInstallFn = typeof rig.installUpdate === 'function';
  const install = btn('Update and restart', async () => {
    const r = await rig.installUpdate();
    if (r && typeof r.state === 'string') status = r;
    render();
  }, { class: 'st-update-install', 'data-testid': 'update-install',
    title: 'Downloads the new version, then Worship Rig quits and opens again. Your songs and settings stay.' });
  const progress = h('progress.st-update-progress', { 'data-testid': 'update-progress', max: '1', hidden: true });
  const download = btn('Download', open('download'), { class: 'st-update-download', 'data-testid': 'update-download',
    title: os('Opens the download for this Mac in your browser') });
  const notes = btn('What’s new', open('page'), { class: 'st-update-notes', 'data-testid': 'update-notes' });
  let busy = false;
  const check = btn('Check now', async () => {
    busy = true;
    render();
    try {
      const r = await rig.checkForUpdate();
      if (r && typeof r.state === 'string') status = r;
    } finally {
      busy = false;
      render();
    }
  }, { class: 'st-update-now', 'data-testid': 'update-check-now' });
  const how = h('p.st-hint.st-update-how', { 'data-testid': 'update-how', hidden: true,
    text: isWindows(rig) ? 'When the download has finished: close Worship Rig and open the file. Your songs stay.'
      : 'When the download has finished: quit Worship Rig, open the .dmg and drag Worship Rig to Applications '
      + '(replace the old one). Your songs stay.' });
  const where = h('p.st-hint.st-update-where', { 'data-testid': 'update-where', hidden: true });
  const buttons = h('div.st-inline', {}, install, download, notes, check);
  // 2.0 Settings restructure: the switch lives in Settings › Mac, the status line and its buttons in About
  // (settings.js places toggleRow; el no longer contains it)
  const toggleRow = row('Updates', onToggle.el, 'Once a day, from GitHub. Nothing installs until you click.');
  const el = h('div.st-update', { 'data-testid': 'settings-update' }, line, progress, buttons, where, how);

  /** The line while an install runs (null when none does). */
  function installText(i, s) {
    const v = i.version || s.latest || '';
    if (i.state === 'checking') return `Getting version ${v}…`;
    if (i.state === 'downloading') {
      const mb = (n) => Math.max(1, Math.round(n / 1e6)); // 2.14.2: what really has to come, which is mostly a small part
      return `Downloading version ${v}${i.total > 0 ? `: ${mb(i.received || 0)} of ${mb(i.total)} MB` : '…'}`;
    }
    if (i.state === 'verifying') return 'Checking the download…';
    if (i.state === 'restarting') return 'Restarting into the new version…';
    return null;
  }

  function render() {
    const on = store.get().settings.updateCheck !== false;
    onToggle.set(on);
    const s = status || {};
    const i = s.install || {};
    let text = '';
    const update = s.state === 'update';
    const working = !!INSTALL_WORKING[i.state];
    const failed = i.state === 'failed';
    const canInstall = canInstallFn && update && i.can === true;
    if (working) text = installText(i, s);
    else if (s.state === 'unsupported') text = os('Update checks run in the installed Mac app.');
    else if (s.state === 'checking') text = 'Checking…';
    else if (update && failed) {
      text = i.error === 'location' ? INSTALL_PLACE_TEXT[i.detail] || INSTALL_FALLBACK_TEXT
        : INSTALL_ERROR_TEXT[i.error] || INSTALL_FALLBACK_TEXT;
    } else if (update) text = `Version ${s.latest} is available. You have ${s.current}.`;
    else if (s.error && UPDATE_ERROR_TEXT[s.error]) text = UPDATE_ERROR_TEXT[s.error];
    else if (i.last && i.last.result === 'ok') text = `Updated to version ${s.current}.`;
    else if (i.last) text = `The last update didn’t finish. You still have version ${s.current}.`;
    else if (s.state === 'latest') {
      text = `You have the latest version (${s.current})${s.checkedAt ? `, checked ${ago(s.checkedAt)}` : ''}.`;
    }
    line.textContent = text;
    line.hidden = !text;
    line.dataset.state = working ? `install-${i.state}` : s.state || '';
    line.classList.toggle('st-update-new', update);
    progress.hidden = i.state !== 'downloading';
    if (Number.isFinite(i.progress)) progress.value = i.progress;
    else progress.removeAttribute('value'); // indeterminate until the size is known
    install.hidden = !canInstall || working;
    install.textContent = failed && i.error !== 'location' ? 'Try again' : 'Update and restart';
    // Download: the way when one click can't run here (or just failed); hidden while an install runs
    download.hidden = !update || working || (canInstall && !failed);
    notes.hidden = !update || working;
    check.hidden = s.state === 'unsupported' || !status || !on || working; // N9: off = no request, Check now incl.
    check.disabled = busy || s.state === 'checking';
    const placeText = update && canInstallFn && i.can === false ? INSTALL_PLACE_TEXT[i.reason] || '' : '';
    where.textContent = placeText;
    where.hidden = !placeText;
    how.hidden = !(update && opened) || download.hidden; // the manual steps go with Download only
  }
  const setStatus = (s) => {
    if (s && typeof s === 'object' && typeof s.state === 'string') { // an IPC failure is a bare {error}
      status = s;
      render();
    }
  };
  if (typeof rig.onUpdateStatus === 'function') {
    const off = rig.onUpdateStatus(setStatus);
    if (typeof off === 'function') cleanups.push(off);
  }
  cleanups.push(store.subscribe((_s, paths) => {
    if (paths.some((p) => p === 'settings' || p === 'settings.updateCheck')) render();
  }));
  render();
  return {
    el,
    toggleRow,
    refresh() {
      if (typeof rig.getUpdateStatus === 'function') Promise.resolve(rig.getUpdateStatus()).then(setStatus, () => {});
      render();
    },
    destroy() {
      for (const c of cleanups.splice(0)) c();
      onToggle.destroy?.();
    },
  };
}
