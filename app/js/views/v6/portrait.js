// UI v6: the one portrait query (lane PORTRAIT, skeptic F4). Every v6 module that asks "is this the upright
// layout?" imports it from here, and every `(orientation: portrait)` @media in app/styles-v6*.css spells the same
// list (test/unit/v6/portrait-mq.test.mjs checks both). No imports: node tests read it too.

/**
 * The upright layout (the sidebar a band under the strips, the keyboard on its own row, Edit's categories as tabs):
 * a portrait window up to 1024 px wide, or up to 1100 px with a touch screen as the main pointer, so the 13" iPad Pro
 * (1032 × 1376) gets it. Skeptic F3: the 1025–1100 px half is touch only, because a Mac window that wide and taller
 * than wide (1060 × 1080) lost its faders to the band (482 → 60 px of track).
 */
export const PORTRAIT_MQ = '(orientation: portrait) and (max-width: 1024px), '
  + '(orientation: portrait) and (max-width: 1100px) and (pointer: coarse)';
/**
 * Inside PORTRAIT_MQ, a screen this tall or shorter is "short portrait" (skeptic F1: the 9.7" / 10.2" iPads and the
 * mini, 1024–1133 px): the band gives the faders room (styles-v6-ipad.css, nested `@media (max-height: …)`). No
 * module reads it today; the unit test holds every such nested query to it (skeptic R2-5).
 */
export const SHORT_PORTRAIT_MAX_H = 1160;
