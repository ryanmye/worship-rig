// PANELS (Rig 2.2, plugin API 1.1; rigbuild/playnotes/PANEL.md): a plugin's own tab in Perform's sidebar, as a
// sidebar module (`plugin:<id>`, sidebar.js treats it as a late module). The plugin never draws: it sends a list of
// items (shared/plugin-panel.js checks and cleans them again) and this draws them with Rig's own sidebar parts, so a
// panel looks like the rest of the sidebar in every theme and keeps its 44 px targets:
//   heading / text / status   plain text (status: one live line, announced politely)
//   button                    lib.js button() (aria-pressed when it has `pressed`: the toggle look)
//   toggle                    the components' toggle look (LED, aria-pressed)
//   choice                    ≤ 5 options: the components' segmented buttons; more: the components' <select>
//                             (UI-26, views/v6/edit/choice.js SEG_MAX); never a popover or overlay (PANIC stays clear)
//   slider                    the components' fader (relative drag, as the other sidebar faders), throttled to 20
//                             inputs a second while it moves, the value it was let go at always sent
//   row                       up to 4 buttons / toggles side by side
//   surround                  (2.5) Rig's own Surround switch for the audio output in use (views/surround-switch.js)
// Rules (PANEL.md "Rules"): under Perform Lock the buttons, toggles, segmented choices and Start need the 600 ms hold
// the drone's key grid needs (perform-lib.js holdGate); sliders and long choices are frozen, as the drone's
// Brightness is. A pointer never leaves a control focused (Space stays the pedal, Esc Panic: the UI-11 rule);
// nothing here listens for Space or Esc. The header line names the plugin, so the tab is never taken for Rig's own.
// While the plugin isn't running the tab stays: "<Name> isn't running", why, and Start when Settings › Plugins could
// start it. WINDOW (API 1.2): a running plugin with a window of its own has Open window beside its name (the Mac opens
// it, never the plugin). Only the open tab is mounted (sidebar.js): mounting tells the plugin the panel shows
// (panel.shown).
import { h, setText, disposer } from '../../components/util.js';
import { segmented, select } from '../../components/buttons.js';
import { fader } from '../../components/fader.js';
import { button } from '../lib.js';
import { holdGate } from '../perform-lib.js';
import { SEG_MAX } from '../edit/choice.js';
import { PANEL_LIMITS, panelModuleId } from '../../../shared/plugin-panel.js';
import { surroundSwitch } from '../../surround-switch.js';

/** The rail / customize icon of every plugin tab (a puzzle piece: "an add-on", never one of Rig's own). */
export const PANEL_ICON = '<path d="M10 3.5a2 2 0 0 1 4 0V5h4v4h1.5a2 2 0 0 1 0 4H18v6h-5v-1.5a2 2 0 0 0-4 0V19H4v-6'
  + 'h1.5a2 2 0 0 0 0-4H4V5h6z"/>';

/**
 * The sidebar module for one plugin's panel.
 * @param {object} src  plugin-panels.js's live entry: {id, tab, items, subscribe(fn) → unsub, input(item, value),
 *   start() → Promise, openWindow(), shown(on)}; `tab` is the Mac's tab entry (shared/plugin-panel.js cleanPanelTab)
 * @returns {object} a sidebar module
 */
export function pluginPanelModule(src) {
  return {
    id: panelModuleId(src.id),
    label: src.tab.title,
    blurb: `${src.tab.name}: a plugin’s panel`,
    icon: PANEL_ICON,
    plugin: src.id,
    badge: () => null,
    mount: (el, ctx) => mountPanel(el, ctx, src),
  };
}

const testid = (s) => `v6-plp-${s}`;

function mountPanel(el, ctx, src) {
  const d = disposer();
  const isLocked = () => !!ctx.store?.get()?.settings?.performLock;
  const name = h('b', { text: src.tab.name });
  const head = h('div.v6-plp-h', { 'data-testid': testid('head') }, name, h('span', { text: ' · plugin' }));
  const lockLine = h('div.v6-plp-lockline', { 'data-testid': testid('lockline') }, h('span.hold-tag', { text: 'HOLD' }),
    h('span', { text: 'a button to use it while locked' }));
  // WINDOW (API 1.2): the user's own way to open the plugin's window; held under Perform Lock like every button here
  const winBtn = button(d, '.v6-plp-btn.v6-plp-hold.v6-plp-win', 'Open window', {
    'data-act': 'window', 'data-testid': testid('window'), hidden: true });
  const body = h('div.v6-plp-items', { 'data-testid': testid('items') });
  const root = h('div.v6-plp', { 'data-testid': testid('panel'), 'data-plugin': src.id, role: 'group',
    'aria-label': `${src.tab.name} (plugin)` }, h('div.v6-plp-top', {}, head, winBtn), lockLine, body);
  el.append(root);

  let hintTimer = 0;
  const hint = () => {
    lockLine.classList.remove('hint');
    void lockLine.offsetWidth;
    lockLine.classList.add('hint');
    clearTimeout(hintTimer);
    hintTimer = setTimeout(() => lockLine.classList.remove('hint'), 1600);
  };
  d.add(() => clearTimeout(hintTimer));

  // ---- controls: id → {el, update(item)}; rebuilt on panel.set, changed in place on panel.update
  let controls = new Map();
  let surround = null;
  let cd = disposer(); // the controls' own listeners (a rebuild drops them)
  /** Locked taps on hold-gated controls run here after a 600 ms hold (data-act / data-item / data-value). */
  const act = (b) => {
    if (b.dataset.act === 'start') return startNow();
    if (b.dataset.act === 'window') return src.openWindow();
    if (b.dataset.act === 'surround') return surround?.pick(b._value);
    const id = b.dataset.item;
    const c = controls.get(id);
    if (!c) return undefined;
    return c.press(b);
  };
  const gate = holdGate(root, { selector: '.v6-plp-hold', enabled: isLocked, run: act, onHint: hint, d });
  /** A click on a hold-gated control: under Lock only a completed hold counts (and the hold already ran it). */
  const unlockedOr = (fn) => (e) => {
    if (isLocked()) {
      if (!gate.justHeld()) hint();
      e?.preventDefault?.();
      return;
    }
    fn(e);
  };

  const send = (id, value) => src.input(id, value);
  d.listen(winBtn, 'click', unlockedOr(() => src.openWindow()));

  function buildButton(it) {
    const b = button(cd, '.v6-plp-btn.v6-plp-hold', it.label, {
      'data-item': it.id, 'data-testid': testid(`i-${it.id}`),
    });
    const update = (x) => {
      if (b.textContent !== x.label) setText(b, x.label);
      b.disabled = !!x.disabled;
      b.classList.toggle('primary', x.style === 'primary');
      if (typeof x.pressed === 'boolean') {
        b.setAttribute('aria-pressed', String(x.pressed));
        b.classList.toggle('on', x.pressed);
      } else {
        b.removeAttribute('aria-pressed');
        b.classList.remove('on');
      }
    };
    cd.listen(b, 'click', unlockedOr(() => send(it.id)));
    update(it);
    return { el: b, update, press: () => send(it.id) };
  }

  function buildToggle(it) {
    let cur = it;
    const txt = h('span.toggle-text');
    const b = button(cd, '.toggle.v6-plp-tg.v6-plp-hold', [h('span.toggle-led', { 'aria-hidden': 'true' }), txt], {
      'data-item': it.id, 'data-testid': testid(`i-${it.id}`), 'aria-pressed': 'false',
    });
    const update = (x) => {
      cur = x;
      if (txt.textContent !== x.label) setText(txt, x.label);
      b.setAttribute('aria-pressed', String(!!x.value));
      b.classList.toggle('on', !!x.value);
      b.disabled = !!x.disabled;
    };
    const flip = () => {
      if (cur.disabled) return;
      update({ ...cur, value: !cur.value }); // drawn at once (PANEL.md); the plugin confirms or corrects it
      send(it.id, cur.value);
    };
    cd.listen(b, 'click', unlockedOr(flip));
    update(it);
    return { el: b, update, press: flip };
  }

  function buildChoice(it) {
    let cur = it;
    const seg = it.options.length <= Math.min(SEG_MAX, PANEL_LIMITS.segMax);
    const opts = it.options.map((o) => ({ value: o.value, label: o.label }));
    const cap = it.label ? h('span.v6-cap.v6-plp-cap', { text: it.label }) : null;
    let c;
    const pick = (v) => {
      if (cur.disabled) return;
      cur = { ...cur, value: v };
      send(it.id, v);
    };
    if (seg) {
      c = segmented({
        label: it.label || src.tab.title, options: opts, value: it.value, className: 'v6-plp-seg',
        onChange: (v) => {
          if (isLocked()) {
            if (!gate.justHeld()) hint();
            c.set(cur.value); // the tap didn't count: back to what the plugin has
            return;
          }
          pick(v);
        },
      });
      for (const b of c.el.querySelectorAll('button')) {
        b.classList.add('v6-plp-hold');
        b.dataset.item = it.id;
        b.dataset.testid = testid(`i-${it.id}-${String(b._value)}`);
      }
    } else {
      // a long list: the components' native select (its own system list; no overlay of ours), frozen under Lock
      c = select({ label: it.label || undefined, options: opts.map((o) => ({ value: String(o.value), label: o.label })),
        value: it.value === null ? undefined : String(it.value), className: 'v6-plp-sel',
        onChange: (s) => {
          const o = it.options.find((x) => String(x.value) === s);
          if (o && !isLocked()) pick(o.value);
          queueMicrotask(() => c.input.blur()); // Space stays the pedal
        } });
      c.input.dataset.testid = testid(`i-${it.id}`);
      if (it.value === null) c.input.selectedIndex = -1;
    }
    const wrap = h('div.v6-plp-choice', { 'data-item': it.id, 'data-testid': testid(`c-${it.id}`) },
      seg ? cap : null, c.el);
    const update = (x) => {
      cur = x;
      if (seg) {
        c.set(x.value);
        c.setDisabled(!!x.disabled);
      } else {
        c.set(x.value === null ? undefined : String(x.value));
        if (x.value === null) c.input.selectedIndex = -1;
        c.setDisabled(!!x.disabled || isLocked());
      }
    };
    update(it);
    cd.add(() => c.destroy());
    return {
      el: wrap, update, seg,
      /** a locked hold on one of the segments */
      press: (b) => {
        const o = it.options.find((x) => x.value === b._value);
        if (!o || cur.disabled) return;
        c.set(o.value);
        pick(o.value);
      },
      /** the options changed: rebuild (the segmented / list form may change too) */
      same: (x) => JSON.stringify(x.options) === JSON.stringify(cur.options) && x.label === cur.label,
    };
  }

  function buildSlider(it) {
    let cur = it;
    let last = 0;
    let trailing = 0;
    const gap = 1000 / PANEL_LIMITS.sliderPerSecond;
    const flush = (v) => {
      clearTimeout(trailing);
      trailing = 0;
      last = performance.now();
      send(it.id, v);
    };
    const fmt = (v) => cur.valueText || String(Math.round(v * 100) / 100);
    const f = fader({
      label: it.label, min: it.min, max: it.max, step: it.step, value: it.value, compact: true, relative: true,
      resetOnDoubleClick: false, format: fmt, color: 'var(--accent)',
      onChange: (v) => {
        if (isLocked() || cur.disabled) return;
        cur = { ...cur, value: v, valueText: undefined };
        // ≤ 20 a second while it moves; the value it ends on always goes (the trailing send)
        const wait = gap - (performance.now() - last);
        if (wait <= 0) flush(v);
        else {
          clearTimeout(trailing);
          trailing = setTimeout(() => flush(cur.value), wait);
        }
      },
    });
    f.el.dataset.testid = testid(`i-${it.id}`);
    f.el.dataset.item = it.id;
    cd.add(() => {
      clearTimeout(trailing);
      f.destroy();
    });
    const update = (x) => {
      cur = x;
      f.setLabel(x.label);
      f.set(x.value);
      f.setDisabled(!!x.disabled || isLocked());
    };
    update(it);
    const same = (x) => x.min === cur.min && x.max === cur.max && x.step === cur.step;
    return { el: f.el, update, press: () => {}, same };
  }

  function buildText(it) {
    const tag = it.type === 'heading' ? 'h3.v6-plp-head' : it.type === 'status' ? 'div.v6-plp-status' : 'p.v6-plp-text';
    const attrs = { 'data-testid': testid(it.id ? `i-${it.id}` : it.type) };
    if (it.type === 'status') Object.assign(attrs, { role: 'status', 'aria-live': 'polite' });
    const e = h(tag, attrs);
    const update = (x) => {
      if (e.textContent !== x.text) setText(e, x.text);
      e.dataset.tone = x.tone || 'plain';
    };
    update(it);
    return { el: e, update, press: () => {} };
  }

  /** SURROUND (D75): the switch is Rig's: the choice goes to Rig's setting, never to the plugin as input. */
  function buildSurround() {
    const s = surroundSwitch(ctx.controller, {
      className: 'v6-plp-seg',
      gate: (b) => {
        b.classList.add('v6-plp-hold');
        b.dataset.act = 'surround';
      },
      allow: () => {
        if (!isLocked()) return true;
        if (!gate.justHeld()) hint();
        return false;
      },
    });
    cd.add(() => s.destroy());
    surround = s;
    return { el: h('div.v6-plp-choice', { 'data-testid': testid('surround') },
      h('span.v6-cap.v6-plp-cap', { text: 'Surround' }), s.el), update: () => {} };
  }

  function build(it) {
    switch (it.type) {
      case 'surround': return buildSurround();
      case 'button': return buildButton(it);
      case 'toggle': return buildToggle(it);
      case 'choice': return buildChoice(it);
      case 'slider': return buildSlider(it);
      case 'row': {
        const members = it.items.map((m) => {
          const c = build(m);
          if (m.id) controls.set(m.id, c);
          return c.el;
        });
        return { el: h('div.v6-plp-row', { 'data-n': String(members.length) }, ...members), update: () => {} };
      }
      default: return buildText(it);
    }
  }

  // ---- what shows: not running / waiting / the items
  let shownFor = '';
  function render(change) {
    const tab = src.tab;
    if (name.textContent !== tab.name) setText(name, tab.name);
    const locked = isLocked();
    root.classList.toggle('locked', locked);
    winBtn.hidden = !(tab.window && tab.state === 'running');
    if (tab.window) winBtn.title = `Open ${tab.name}’s own window: ${tab.window}`;
    const items = tab.state === 'running' ? src.items : null;
    const mode = tab.state !== 'running' ? `off:${tab.state}:${tab.canStart}:${tab.why}` : items ? 'items' : 'wait';
    if (mode === 'items' && shownFor === 'items' && change && change.op === 'update') {
      const c = controls.get(change.item.id);
      if (c && (!c.same || c.same(change.item))) {
        c.update(change.item);
        return;
      }
    }
    if (mode === 'items' && shownFor === 'items' && change && change.op === 'lock') {
      for (const it of flatten(items)) controls.get(it.id)?.update(it);
      return;
    }
    shownFor = mode;
    cd.dispose();
    cd = disposer();
    controls = new Map();
    if (mode === 'items') {
      body.replaceChildren(...items.map((it) => {
        const c = build(it);
        if (it.id) controls.set(it.id, c);
        return c.el;
      }));
      if (!items.length) body.append(h('p.v6-plp-text', { 'data-tone': 'muted', text: 'Nothing here yet.' }));
    } else if (mode === 'wait') {
      body.replaceChildren(h('p.v6-plp-text', { 'data-tone': 'muted', 'data-testid': testid('wait'),
        text: `Waiting for ${tab.name}…` }));
    } else {
      const start = tab.canStart ? button(cd, '.v6-plp-btn.primary.v6-plp-hold.v6-plp-start', 'Start', {
        'data-act': 'start', 'data-testid': testid('start'), title: `Start ${tab.name}` }) : null;
      if (start) cd.listen(start, 'click', unlockedOr(() => startNow()));
      body.replaceChildren(h('div.v6-plp-off', { 'data-testid': testid('off') },
        h('p.v6-plp-offt', {
          text: tab.state === 'starting' ? `${tab.name} is starting…` : `${tab.name} isn’t running`,
        }),
        tab.why ? h('p.v6-plp-text', { 'data-tone': 'muted', text: tab.why }) : null, start));
    }
  }
  const flatten = (items) => items.flatMap((it) => [it, ...(it.items || [])]);
  let starting = false;
  function startNow() {
    if (starting) return;
    starting = true;
    Promise.resolve(src.start()).catch(() => {}).finally(() => { starting = false; });
  }

  d.add(src.subscribe((change) => render(change)));
  let wasLocked = isLocked();
  if (ctx.store?.subscribe) {
    d.add(ctx.store.subscribe(() => {
      const l = isLocked();
      if (l === wasLocked) return;
      wasLocked = l;
      render({ op: 'lock' });
    }));
  }
  render();
  src.shown(true);
  return {
    destroy() {
      src.shown(false);
      cd.dispose();
      d.dispose();
      root.remove();
    },
  };
}
