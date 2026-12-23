// PHONECARD (Rig 2.7, D92): the controls of a plugin that plays by itself, as a module of the full remote (a tab on a
// phone, a rail button on a tablet or laptop): the same card as the Mac's menu bar and the basic remote have, at most four
// items of the plugin's panel, drawn here from its description with plain text. main.js loads this file only once the Mac
// has a plugin that could play.
//   from the Mac   {t:'plugins', ack, asleep?, list:[{id, title, name, state, canStart, why, play, items?}]}: only while a
//                  plugin plays or a phone has its card open (then with `items`); an empty list once when that ends
//   to the Mac     {t:'plugin', do:'list'} → ret.plugins (what could play); {do:'open', plugin} ('' = closed);
//                  {do:'input', plugin, item, value?, seen?}, {do:'start'|'stop', plugin} → ret.n: until a list says
//                  `ack` ≥ n the control keeps what the user did
// The Mac decides (remote_v2.cpp gate, RigPluginPanels.phone): Control and Charts & notes press while the Mac isn't locked,
// Full access also then, as with the drone.
import { h, disposer, relativeDrag } from '../../js/views/components/util.js';
import { cleanCards, stepOption, sliderValue, LIST_FROM } from '../../js/shared/plugin-card.js';
import { cleanPanelTab } from '../../js/shared/plugin-panel.js';

/** A control keeps what the user did at most this long without a word from the Mac. */
export const HOLD_MS = 4000;
/** A slider sends at most this often while it moves, and always where it is let go. */
export const SLIDE_MS = 125;
const OPEN_AGAIN_MS = 3000;

/** What Rig says for a plugin whose card has no words of its own (the phone's `you` isn't the player). */
export function phoneWords(c) {
  if (c.state === 'starting') return `${c.name} is starting…`;
  if (c.state !== 'running') return `${c.name} isn’t running`;
  return { playing: 'Playing', paused: 'Paused while the keys are played' }[c.play] || 'Not playing';
}

/**
 * The plugins to choose from: the Mac's cards, then what could play (its answer to `list`), at most three.
 * @param {{list?:object[]}|null} msg the last {t:'plugins'}
 * @param {object[]} can
 * @returns {object[]} cleaned cards; `open`: the Mac sent its items
 */
export function plugList(msg, can) {
  const raw = Array.isArray(msg?.list) ? msg.list : [];
  const list = cleanCards({ list: raw })?.list || [];
  const gone = new Set(raw.filter((x) => x?.state === 'gone').map((x) => x.id));
  const out = list.map((c) => ({ ...c, open: Array.isArray(raw.find((x) => x?.id === c.id)?.items) }));
  for (const c of can) {
    if (out.length === 3) break;
    if (gone.has(c?.id) || out.some((x) => x.id === c?.id)) continue;
    const t = cleanPanelTab({ ...c, state: 'running', canStart: false, why: '' });
    if (t) out.push({ ...t, play: 'stopped', items: [], open: false });
  }
  return out;
}

/**
 * @param {object} o
 * @param {object} o.shell shell.js (els.panels, toast, onRender)
 * @param {object} o.transport
 * @param {object} o.layout layout.js (module, select, setPlugin)
 * @param {() => string|null} o.tier
 * @param {() => boolean} o.locked the Mac's Perform Lock or screen lock
 * @returns {{can(list:object[]):void, message(m:object):void, destroy():void}}
 */
export function mountPlugins(o) {
  const { shell, transport, layout } = o;
  const d = disposer();
  let can = [];
  let msg = null;
  let cur = ''; // the plugin whose card this panel shows
  let openSent = ''; // what the Mac was last told is open
  let openAt = -Infinity;
  let held = new Map(); // item id → {v, n, at}
  let built = null; // {sig, d, controls}
  let switchSig = '';

  const title = h('h2', { 'data-testid': 'rfp-title' });
  const sw = h('div.rfp-switch', { role: 'group', 'aria-label': 'Plugin', hidden: true });
  const card = h('div.rfp-card', { 'data-testid': 'rfp-card' });
  const el = h('section.rf-card.rf-panel.rfp', { 'data-panel': 'plugins', 'data-testid': 'rf-panel-plugins' },
    title, sw, card);
  shell.els.panels.append(el);

  const live = () => transport.state === 'live';
  const seen = () => layout.module === 'plugins' && document.visibilityState !== 'hidden';
  const send = (what, more = {}) => transport.request({ t: 'plugin', do: what, ...more });

  /** The user's act on an item: drawn at once; the Mac's cards count again once they have seen it. */
  async function act(it, value, was) {
    const x = { v: value, n: 0, at: Date.now() };
    held.set(it.id, x);
    setTimeout(render, HOLD_MS + 50); // not seen by then: what the Mac says stands
    render();
    const a = await send('input', { plugin: cur, item: it.id, ...(value === undefined ? {} : { value }),
      ...(was === undefined ? {} : { seen: was }) });
    if (a.ok && a.ret) x.n = a.ret.n;
    else if (held.get(it.id) === x) {
      held.delete(it.id);
      shell.refused(a.error || 'failed', 'plugin');
    }
    render();
  }
  async function run(what) {
    const a = await send(what, { plugin: cur });
    if (!a.ok) shell.refused(a.error || 'failed', 'plugin');
  }
  /** The item as it shows: the user's own value until the cards have seen it. */
  function current(it) {
    const x = held.get(it.id);
    if (!x) return it;
    if (Date.now() - x.at > HOLD_MS || (x.n && (msg?.ack ?? 0) >= x.n)) {
      held.delete(it.id);
      return it;
    }
    return x.v === undefined ? it : { ...it, value: x.v, valueText: undefined };
  }

  const build = {
    choice(it, bd) {
      let now = it;
      const name = h('div.rfp-name', { 'data-testid': `rfp-${it.id}`, 'aria-live': 'polite' });
      const label = h('div.rfp-label');
      const nav = (by, text) => {
        const b = h('button.rf-btn.rfp-nav', { type: 'button', 'data-testid': `rfp-${it.id}-${by < 0 ? 'prev' : 'next'}`,
          'aria-label': `${by < 0 ? 'Previous' : 'Next'}: ${it.label || title.textContent}`, text });
        bd.listen(b, 'click', () => act(it, stepOption(now, by).value));
        return b;
      };
      const prev = nav(-1, '◀︎');
      const next = nav(1, '▶︎');
      // LEAN (D95): a long choice: the phone's own list, over the name
      const list = it.options.length >= LIST_FROM ? h('select.rfp-list', { 'data-testid': `rfp-${it.id}-list`,
        'aria-label': it.label || title.textContent },
      ...it.options.map((o, i) => h('option', { value: String(i), text: o.label }))) : null;
      if (list) {
        bd.listen(list, 'change', () => {
          const o = now.options[Number(list.value)];
          if (o && o.value !== now.value) act(it, o.value);
        });
      }
      const mid = h(`div.rfp-mid${list ? '.has-list' : ''}`, {}, name, label, list);
      return { el: h('div.rfp-choice', {}, prev, mid, next), update(x, off) {
        now = x;
        if (list) {
          list.selectedIndex = x.options.findIndex((o) => o.value === x.value);
          list.disabled = off;
        }
        const t = x.options.find((y) => y.value === x.value)?.label || '—';
        if (name.textContent !== t) name.textContent = t;
        label.textContent = x.label || '';
        prev.disabled = next.disabled = off;
      } };
    },
    text(it) {
      const e = h('p.rfp-words', { 'data-testid': `rfp-${it.id || 'words'}`,
        ...(it.type === 'text' ? {} : { role: 'status' }) });
      return { el: e, words: true, update(x) {
        if (e.textContent !== x.text) e.textContent = x.text;
        e.dataset.tone = x.tone || 'plain';
      } };
    },
    button(it, bd) {
      let now = it;
      const b = h('button.rf-btn.rfp-btn', { type: 'button', 'data-testid': `rfp-${it.id}` });
      // what the button showed goes with the press: a Stop that is a Start by now does nothing at the Mac
      bd.listen(b, 'click', () => act(it, undefined, typeof now.pressed === 'boolean' ? now.pressed : now.label));
      return { el: b, row: true, update(x, off) {
        now = x;
        b.textContent = x.label;
        b.disabled = off;
        b.classList.toggle('primary', x.style === 'primary');
        b.classList.toggle('on', x.pressed === true);
        if (typeof x.pressed === 'boolean') b.setAttribute('aria-pressed', String(x.pressed));
        else b.removeAttribute('aria-pressed');
      } };
    },
    toggle(it, bd) {
      let now = it;
      const b = h('button.rf-btn.rfp-btn', { type: 'button', 'data-testid': `rfp-${it.id}` });
      bd.listen(b, 'click', () => act(it, !now.value));
      return { el: b, row: true, update(x, off) {
        now = x;
        b.textContent = `${x.label}: ${x.value ? 'on' : 'off'}`;
        b.disabled = off;
        b.classList.toggle('on', x.value);
        b.setAttribute('aria-pressed', String(x.value));
      } };
    },
    slider(it, bd) {
      let now = it;
      let pos = 0;
      let timer = 0;
      let last = 0;
      const val = h('span');
      const lab = h('span');
      const input = h('input.rfp-range', { type: 'range', min: '0', max: '1', step: 'any',
        'data-testid': `rfp-${it.id}` });
      const draw = () => {
        const t = now.valueText || String(Math.round(now.value * 100) / 100);
        input.value = String(pos);
        input.style.setProperty('--pos', `${(pos * 100).toFixed(2)}%`);
        input.setAttribute('aria-label', now.label);
        input.setAttribute('aria-valuetext', t);
        lab.textContent = now.label;
        val.textContent = t;
      };
      const flush = () => {
        clearTimeout(timer);
        timer = 0;
        last = Date.now();
        act(it, now.value);
      };
      const move = (p) => {
        pos = p;
        const v = sliderValue(it, p);
        if (v !== now.value) {
          now = { ...now, value: v, valueText: undefined };
          const wait = SLIDE_MS - (Date.now() - last);
          if (wait <= 0) flush();
          else if (!timer) timer = setTimeout(flush, wait);
        }
        draw();
      };
      const drag = relativeDrag(input, { vertical: false, d: bd, getPos: () => pos, setPos: move,
        onEnd: () => (timer ? flush() : render()) });
      bd.listen(input, 'input', () => { // the keyboard's arrows (a pointer never sets the value: relativeDrag)
        const p = Number(input.value);
        const step = Math.max(0.02, it.step ? it.step / (it.max - it.min) : 0);
        move(Math.min(1, Math.max(0, pos + Math.sign(p - pos) * step)));
      });
      bd.add(() => clearTimeout(timer));
      return { el: h('div.rfp-slide', {}, input, h('div.rfp-slide-t', { 'aria-hidden': 'true' }, lab, val)),
        update(x, off) {
          input.disabled = off;
          if (off) drag.cancel();
          if (drag.active || timer) return;
          now = x;
          pos = (x.value - x.min) / (x.max - x.min);
          draw();
        } };
    },
  };
  build.status = build.text;

  function buildCard(c, sig) {
    const bd = disposer();
    const parts = [];
    let row = null;
    const controls = c.items.map((it) => {
      const x = build[it.type](it, bd);
      if (x.row) {
        if (!row) parts.push(row = h('div.rfp-row'));
        row.append(x.el);
      } else {
        parts.push(x.el);
        row = null;
      }
      return x;
    });
    let own = null;
    if (!controls.some((x) => x.words)) {
      own = build.text({ type: 'status' });
      parts.unshift(own.el);
    }
    if (c.state === 'stopped' && c.why) parts.push(h('p.rfp-words', { 'data-tone': 'muted', text: c.why }));
    const verb = c.items.length || !c.open ? '' : c.state === 'running' && c.play !== 'stopped' ? 'stop'
      : c.canStart ? 'start' : '';
    let btn = null;
    if (verb) {
      btn = h('button.rf-btn.rfp-btn.primary', { type: 'button', 'data-testid': `rfp-${verb}`,
        text: verb === 'stop' ? 'Stop' : 'Start' });
      bd.listen(btn, 'click', () => run(verb));
      parts.push(h('div.rfp-row', {}, btn));
    }
    card.replaceChildren(...parts);
    return { sig, d: bd, controls, own, btn };
  }

  function render() {
    const list = plugList(msg, can);
    const playing = list.find((x) => x.play !== 'stopped');
    layout.setPlugin(list.length ? { title: list.length > 1 ? 'Plugins' : list[0].title,
      play: (list.some((x) => x.play === 'playing') && 'playing') || playing?.play || 'stopped' } : null);
    if (!list.length) cur = '';
    else if (!list.some((x) => x.id === cur)) cur = (playing || list[0]).id;
    const c = list.find((x) => x.id === cur);
    // which card is open is the Mac's to know: only then it sends the items (and tells the plugin that its panel shows)
    const want = seen() && c ? cur : '';
    if (live() && (want !== openSent || (want && !c.open && Date.now() - openAt > OPEN_AGAIN_MS))) {
      openSent = want;
      openAt = Date.now();
      send('open', { plugin: want });
    }
    if (!c) {
      built?.d.dispose();
      built = null;
      return;
    }
    title.textContent = c.title;
    const s = JSON.stringify(list.map((x) => [x.id, x.title]));
    if (s !== switchSig) {
      switchSig = s;
      sw.replaceChildren(...list.map((x) => h('button.rf-btn', { type: 'button', 'data-plugin': x.id, text: x.title })));
    }
    sw.hidden = list.length < 2;
    for (const b of sw.children) b.setAttribute('aria-pressed', String(b.dataset.plugin === cur));
    // built again only when what is on the card changes, not its values (a slider in the hand stays there)
    const sig = JSON.stringify([c.id, c.state, c.open, c.items.length ? '' : [c.why, c.canStart, c.play],
      c.items.map((it) => [it.type, it.id, it.options, it.min, it.max, it.step])]);
    if (built?.sig !== sig) {
      built?.d.dispose();
      built = buildCard(c, sig);
    }
    const locked = o.locked() && o.tier() !== 'trusted';
    const asleep = msg?.asleep === true;
    const cut = asleep ? 'The Mac is asleep.' : live() ? ''
      : 'No connection to the Mac. What plays there may still be playing.';
    const off = !!cut || locked;
    const warn = (x) => (cut || locked ? { ...x, text: cut || 'The Mac is locked: only PANIC works from here.',
      tone: 'warn' } : x);
    c.items.forEach((it, i) => {
      const x = built.controls[i];
      x.update(x.words ? warn(it) : current(it), off || !!it.disabled);
    });
    built.own?.update(warn({ text: phoneWords(c) }));
    if (built.btn) built.btn.disabled = off;
  }

  d.listen(sw, 'click', (e) => {
    const id = e.target.closest?.('button')?.dataset.plugin;
    if (!id || id === cur) return;
    cur = id;
    held = new Map();
    render();
  });
  d.listen(document, 'visibilitychange', render);
  const onState = () => {
    if (!live()) openSent = ''; // a new socket: the Mac may have let the card go
    render();
  };
  transport.addEventListener('state', onState);
  d.add(() => transport.removeEventListener('state', onState));
  d.add(shell.onRender(render));
  d.add(layout.onModule(render));

  return {
    can(list) {
      can = Array.isArray(list) ? list : [];
      render();
    },
    message(m) {
      msg = m;
      const gone = (Array.isArray(m.list) ? m.list : []).filter((x) => x?.state === 'gone').map((x) => x.id);
      if (gone.length) can = can.filter((x) => !gone.includes(x.id));
      render();
    },
    destroy() {
      built?.d.dispose();
      d.dispose();
      el.remove();
    },
  };
}
