// PLUGCARD (Rig 2.6, D81): what the menu-bar popover shows of a plugin that plays by itself, as the popover's page
// takes it from the Mac (RigPluginPanels.swift `cards`, pushed only while the popover is open). Pure: no DOM.
// The Mac decides which plugins are listed and which of their panel's items the card has (the ones marked `mini`, or
// the first status, choice, button and slider: RigPluginCard.pick) and checks every input against them; the page
// cleans what it is sent once more, with the panel's own rules, as the sidebar does.
import { checkPanelItems, cleanPanelTab } from './plugin-panel.js';

/** At most this many items of a panel on the card (`mini: true`), and plugins in the switch. */
export const CARD_LIMITS = Object.freeze({ items: 4, plugins: 3 });
/** The order the card has them in, whatever the panel's: what plays, what it says, start and stop, how loud. */
const RANK = Object.freeze({ choice: 0, status: 1, text: 1, button: 2, toggle: 2, slider: 3 });

/**
 * One push from the Mac, cleaned.
 * @param {*} msg  {open, ack, list: [{id, title, name, state, canStart, why, play, items}]}
 * @returns {{open:number, ack:number, list:object[]}|null}
 */
export function cleanCards(msg) {
  if (!msg || typeof msg !== 'object' || !Array.isArray(msg.list)) return null;
  const whole = (v) => (Number.isSafeInteger(v) && v >= 0 ? v : 0);
  const list = [];
  for (const raw of msg.list) {
    const tab = cleanPanelTab(raw);
    if (!tab || list.some((x) => x.id === tab.id)) continue;
    const r = tab.state === 'running' && Array.isArray(raw.items) ? checkPanelItems(raw.items) : null;
    const items = r && r.ok ? r.items.filter((it) => it.type in RANK).slice(0, CARD_LIMITS.items) : [];
    items.sort((a, b) => RANK[a.type] - RANK[b.type]);
    list.push({ ...tab, play: ['playing', 'paused'].includes(raw.play) ? raw.play : 'stopped', items });
    if (list.length === CARD_LIMITS.plugins) break;
  }
  return { open: whole(msg.open), ack: whole(msg.ack), list };
}

/** The view a popover opens on: the plugin that plays (the one that started last is first), else the songs (null). */
export const openingView = (list) => list.find((x) => x.play === 'playing')?.id || null;

/** What Rig says for a plugin whose card has no words of its own. */
export function cardWords(c) {
  if (c.state === 'starting') return `${c.name} is starting…`;
  if (c.state !== 'running') return `${c.name} isn’t running`;
  return { playing: 'Playing', paused: 'Paused while you play' }[c.play] || 'Not playing';
}

/** LEAN (D95): a choice with more options than this can also be picked from a list, by a tap on its name. */
export const LIST_FROM = 6;

/** The option `by` steps from the choice's own, round the end (null when it has none picked: the first or last). */
export function stepOption(item, by) {
  const n = item.options.length;
  const at = item.options.findIndex((o) => o.value === item.value);
  return item.options[at < 0 ? (by > 0 ? 0 : n - 1) : (at + by + n) % n];
}

/** A slider's value at 0..1 along it: on its steps, within its ends. */
export function sliderValue(item, pos) {
  const raw = item.min + Math.min(1, Math.max(0, pos)) * (item.max - item.min);
  const v = item.step ? item.min + Math.round((raw - item.min) / item.step) * item.step : raw;
  return Number(Math.min(item.max, Math.max(item.min, v)).toPrecision(12));
}
