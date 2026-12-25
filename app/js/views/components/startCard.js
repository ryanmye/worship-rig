// startCard(): the first-run "Start here" card (onboarding.md "The first 60 seconds"). Perform puts it at the top of the
// Notes panel. It stays until the player closes it (×) or first changes song, and never shows again on this machine
// (localStorage). No README needed: what to play without a keyboard, how to change song and room, how Lock works.
import { h, disposer } from './util.js';
import { midiListen } from '../../midi.js';

/** localStorage key; the value 'done' means the card was dismissed on this machine. */
export const START_CARD_KEY = 'worship-rig.start-card';

/**
 * MIDIFB: the native iPad app (native-shell/00-core.js: rig.shell 'native', rig.platform 'ipados'), told apart from the
 * Mac the way Settings does. Its Start here card offers no computer keys.
 * @param {object|null|undefined} rig  window.rig (ctx.rig)
 * @returns {boolean}
 */
export const isIpadShell = (rig) => !!(rig && rig.shell === 'native' && rig.platform === 'ipados');

const readDone = () => {
  try {
    return globalThis.localStorage?.getItem(START_CARD_KEY) === 'done';
  } catch {
    return false; // storage blocked: show it for this session
  }
};

/**
 * CHECK (D111): `onCheck` adds its button to the last line.
 * @param {{onCheck?:()=>void, onDismiss?:(why:'close'|'next'|'api')=>void, songBar?:boolean, ipad?:boolean}} [o]  songBar (UI v6 U8a):
 *   the v6 Perform's words for where song change and the room are (NEXT in the Setlist, Space in the song bar; no
 *   Space row). ipad (MIDIFB): the native iPad app, which has no computer keys to suggest
 * @returns {{el:HTMLElement, readonly shown:boolean, setMidi(midi:boolean|object|null):void, dismiss(why?:string):void,
 *            reset():void, destroy():void}}  setMidi takes status.midi (or a boolean: connected keyboard or not)
 */
export function startCard(o = {}) {
  const d = disposer();
  const b = (t) => h('b', { text: t });
  const ipad = !!o.ipad;
  const kbLine = h('li.sc-kb');
  const check = h('button.btn.sc-check', { type: 'button', 'data-testid': 'start-check' }, 'Ready for Sunday?');
  d.listen(check, 'click', () => o.onCheck?.());
  const close = h('button.sc-x', { type: 'button', 'aria-label': 'Close the start card', title: 'Got it (don’t show again)' }, '×');
  const el = h(
    'section.start-card',
    { 'aria-label': 'Start here', 'data-testid': 'start-card' },
    h('div.sc-head', {}, h('span.sc-title', { text: 'Start here' }), close),
    h(
      'ul.sc-list',
      {},
      kbLine,
      o.songBar
        // UI-4: the reverb is "Room" (it was "Space", the same word as the sustain key in the line above)
        ? h('li', {}, b('→'), ' or ', b('NEXT'), ' in the Setlist = next song. ', b('Room'),
          ' in the song bar picks the reverb.')
        : h('li', {}, b('→'), ' or ', b('NEXT'), ' = next song. The ', b('Room'), ' row picks the reverb.'),
      h('li', {}, 'Before the service tap ', b('Lock'), '. To unlock, hold it until it lets go.',
        ...(o.onCheck ? [' ', check] : [])),
    ),
  );
  let shown = !readDone();
  el.hidden = !shown;
  let midiKey = null;
  // MIDIFB: three states, the same reading as the MIDI lamp (midi.js midiListen). The all-ports fallback is not a
  // connected keyboard: it names the port and lets the player decide. The iPad has no computer keys to offer.
  const setMidi = (m) => {
    const listen = typeof m === 'boolean' || m == null
      ? { state: m ? 'keyboard' : 'none', label: null }
      : midiListen(m);
    const key = `${listen.state}|${listen.label || ''}`;
    if (key === midiKey) return;
    midiKey = key;
    if (listen.state === 'keyboard') {
      if (ipad) kbLine.replaceChildren('Your keyboard is connected: just play.');
      else {
        kbLine.replaceChildren('Your keyboard is connected: just play. The ', b('spacebar'), ' on the computer is a',
          ' sustain pedal too.');
      }
    } else if (listen.state === 'listening') {
      kbLine.replaceChildren(
        'No keyboard picked yet: Worship Rig is listening on ', b(listen.label), '. ',
        'Play it if that’s your keyboard, or plug one in.',
        ...(ipad ? [] : [' Meanwhile ', b('A S D F G H J K'), ' play too.']),
      );
    } else if (ipad) {
      kbLine.replaceChildren('No keyboard yet? Plug a MIDI keyboard into the iPad any time: it connects by itself.');
    } else {
      kbLine.replaceChildren(
        'No keyboard yet? Play ', b('A S D F G H J K'), ' on your computer (', b('spacebar'), ' = sustain). ',
        'Plug a USB keyboard in any time: it connects by itself.',
      );
    }
  };
  setMidi(false);
  const dismiss = (why = 'api') => {
    if (!shown) return;
    shown = false;
    el.hidden = true;
    try {
      globalThis.localStorage?.setItem(START_CARD_KEY, 'done');
    } catch {
      /* storage blocked: gone for this session only */
    }
    if (typeof o.onDismiss === 'function') o.onDismiss(why);
  };
  d.listen(close, 'click', () => dismiss('close'));
  return {
    el,
    get shown() {
      return shown;
    },
    setMidi,
    dismiss,
    /** Test hook: forget the dismissal and show the card again. */
    reset() {
      try {
        globalThis.localStorage?.removeItem(START_CARD_KEY);
      } catch {
        /* ignore */
      }
      shown = true;
      el.hidden = false;
    },
    destroy() {
      d.dispose();
      el.remove();
    },
  };
}
