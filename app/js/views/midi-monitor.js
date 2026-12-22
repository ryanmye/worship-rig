// MIDIMON (2.6, D79): Settings › Keyboards & MIDI › MIDI monitor, for checking keyboards and pedals on stage: what Rig
// hears, in plain words, newest on top. It listens to the events midi.js already sends the controller, only while this
// page is on show, and draws at most once a frame, so the notes' own path is untouched. A knob or wheel that moves keeps
// one line; the list stops at MAX_LINES.
import { h, setText } from './components/util.js';
import { midiWords } from '../shared/midi-words.js';

export const MAX_LINES = 100;
const TYPES = ['noteon', 'noteoff', 'cc', 'bend', 'program'];

/**
 * @param {HTMLElement} body
 * @param {{midi:EventTarget|null, store:object}} o
 * @returns {() => void} take it down
 */
export function mountMidiMonitor(body, { midi, store }) {
  let lines = []; // newest first: {text, from, ch, key, el}
  let paused = false;
  let frame = 0;
  const list = h('ol.st-mon', { 'data-testid': 'midi-monitor-list', 'aria-label': 'MIDI messages, newest first' });
  const empty = h('p.st-hint', { 'data-testid': 'midi-monitor-empty' });
  const pause = h('button.ed-btn.st-mon-btn', { type: 'button', 'aria-pressed': 'false',
    'data-testid': 'midi-monitor-pause', text: 'Pause' });
  const clear = h('button.ed-btn.st-mon-btn', { type: 'button', 'data-testid': 'midi-monitor-clear', text: 'Clear' });

  const nameOf = (id) => (midi?.inputs || []).find((x) => x.id === id)?.name || 'Keyboard';
  function draw() {
    frame = 0;
    for (const l of lines) {
      if (!l.el) {
        l.el = h('li.st-mon-line', {}, h('span.st-mon-text'), h('span.st-mon-from'));
        setText(l.el.lastChild, `${l.from} · channel ${l.ch + 1}`);
      }
      setText(l.el.firstChild, l.text);
    }
    list.replaceChildren(...lines.map((l) => l.el));
    list.hidden = !lines.length;
    empty.hidden = !!lines.length;
    setText(empty, paused ? 'Paused.' : 'Play a key, press a pedal or turn a knob on the keyboard Rig listens to.');
  }
  const later = () => {
    if (!frame) frame = requestAnimationFrame(draw);
  };
  function hear(e) {
    if (paused) return;
    const d = e.detail || {};
    const w = midiWords(e.type, d, { pedalInvert: !!store.get().settings.pedalInvert });
    if (!w) return;
    if (w.key && lines[0]?.key === w.key) lines[0].text = w.text;
    else {
      lines.unshift({ ...w, from: nameOf(d.inputId), ch: d.channel || 0, el: null });
      if (lines.length > MAX_LINES) lines.length = MAX_LINES;
    }
    later();
  }
  pause.addEventListener('click', () => {
    paused = !paused;
    pause.setAttribute('aria-pressed', String(paused));
    setText(pause, paused ? 'Go on' : 'Pause');
    later();
  });
  clear.addEventListener('click', () => {
    lines = [];
    later();
  });

  body.append(h('div.st-inline', {}, pause, clear), empty, list);
  draw();
  for (const t of TYPES) midi?.addEventListener(t, hear);
  return () => {
    for (const t of TYPES) midi?.removeEventListener(t, hear);
    if (frame) cancelAnimationFrame(frame);
    frame = 0;
    lines = [];
  };
}
