// MIDIOUT (2.11, D103): the external synth a place also, or only, plays (`slots.<i>.midiOut`), in v6 Edit › a sound ›
// Advanced, under Output. The row shows only where the engine can (the apps) and there is something to choose: a MIDI
// output, or a song that asks for one already. A synth that isn't there keeps its place in the song; the row says so.
import { h, setText } from './lib.js';

const int = (v, lo, hi) => {
  const n = Number(v);
  return String(v).trim() !== '' && Number.isInteger(n) && n >= lo && n <= hi ? n : null;
};

/**
 * @param {object} ctx  the panel ctx (set, subscribe, listen, controller, song, C)
 * @param {{path:string, read:(song:object) => object|undefined, testid:string}} o
 * @returns {{el:HTMLElement, destroy:() => void}} el is hidden while there is nothing to choose
 */
export function midiOutPick(ctx, { path, read, testid }) {
  const ctl = ctx.controller;
  const uid = `mo-${Math.random().toString(36).slice(2, 8)}`;
  const now = () => {
    const s = ctx.song?.();
    return (s && read(s)) || null;
  };
  const field = (key, label, el) => {
    el.id = `${uid}-${key}`;
    return h('div.select', { 'data-testid': `${testid}-${key}` }, h('label.select-label', { for: el.id, text: label }), el);
  };
  const change = (patch) => {
    const cur = now();
    if (cur) ctx.set(path, { ...cur, ...patch });
  };
  let typed = false; // a field was just left: it shows what the song took, also while it still has the focus
  const entered = (patch) => {
    typed = true;
    change(patch);
    render(true);
  };
  const port = h('select.select-input');
  const channel = h('select.select-input', {}, ...Array.from({ length: 16 }, (_, i) => h('option', {
    value: String(i + 1), text: String(i + 1) })));
  const num = (min, max, label) => h('input.select-input', { type: 'number', inputmode: 'numeric', min, max, step: '1',
    placeholder: '–', 'aria-label': label });
  const program = num('1', '128', 'Program');
  const msb = num('0', '127', 'Bank, first number');
  const lsb = num('0', '127', 'Bank, second number');
  port.addEventListener('change', () => ctx.set(path, port.value ? { channel: 1, ...now(), port: port.value } : null));
  channel.addEventListener('change', () => change({ channel: Number(channel.value) }));
  program.addEventListener('change', () => {
    entered({ program: int(program.value, 1, 128) });
  });
  const bank = () => {
    const a = int(msb.value, 0, 127);
    const b = int(lsb.value, 0, 127);
    entered({ bank: a === null && b === null ? null : (a || 0) * 128 + (b || 0) });
  };
  msb.addEventListener('change', bank);
  lsb.addEventListener('change', bank);
  const only = ctx.C.toggle({ label: 'Only the synth', title: 'Rig’s own sound of this place stays silent',
    onChange: (v) => change({ only: v }) });
  only.el.dataset.testid = `${testid}-only`;
  const banks = h('div.v6e-midi-bank', {}, msb, lsb);
  const channelRow = field('channel', 'Channel', channel);
  const programRow = field('program', 'Program', program);
  msb.id = `${uid}-bank`;
  const bankRow = h('div.select', { 'data-testid': `${testid}-bank` }, h('label.select-label', { for: msb.id, text: 'Bank' }), banks);
  const note = h('small.v6e-out-note', { 'aria-live': 'polite' });
  const row = h('div.v6e-out.v6e-midi', { 'data-testid': testid, hidden: true },
    field('port', 'MIDI out', port), channelRow, programRow, bankRow, only.el, note);
  let lastPorts = '';
  const put = (el, v, force) => {
    if (force || el !== document.activeElement) el.value = v === undefined || v === null ? '' : String(v);
  };
  function render(force = false) {
    const r = typeof ctl?.midiOutRouting === 'function' ? ctl.midiOutRouting() : null;
    const m = now();
    row.hidden = !r?.available || (!r.ports.length && !m);
    if (row.hidden) return;
    const missing = !!m && !r.ports.includes(m.port);
    const opts = [['', 'Off'], ...r.ports.map((p) => [p, p]), ...(missing ? [[m.port, `${m.port} (not connected)`]] : [])];
    const key = JSON.stringify(opts);
    if (key !== lastPorts) {
      lastPorts = key;
      port.replaceChildren(...opts.map(([value, text]) => h('option', { value, text })));
    }
    port.value = m ? m.port : '';
    for (const el of [channelRow, programRow, only.el]) el.hidden = !m;
    bankRow.hidden = !m || !m.program;
    channel.value = String(m?.channel || 1);
    put(program, m?.program, force);
    const has = Number.isInteger(m?.bank);
    put(msb, has ? m.bank >> 7 : null, force);
    put(lsb, has ? m.bank & 127 : null, force);
    only.set(!!m?.only);
    const busy = !!m && !!r.busy?.includes(m.port);
    row.classList.toggle('warn', missing || busy);
    setText(note, busy ? `Another program is using “${m.port}”. Close it there, then play a note.` : missing ? `“${m.port}” isn’t connected. The song keeps it.`
      : m?.program ? 'The program is sent when the song comes up.' : '');
  }
  render();
  const offs = [ctx.subscribe(() => {
    render(typed);
    typed = false;
  }), ctl ? ctx.listen?.(ctl, 'midi-out-routing', () => render()) : null,
    () => only.destroy()];
  return {
    el: row,
    destroy() {
      for (const off of offs.splice(0)) if (typeof off === 'function') off();
    },
  };
}

/** What the category's summary says: the synth's name, short. @param {object|undefined} m @returns {string} */
export function midiOutWord(m) {
  return m ? `${m.only ? 'Only ' : ''}MIDI ${m.port}` : '';
}
