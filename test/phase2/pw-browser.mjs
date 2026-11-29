// Which Playwright browser the remote suites drive (full remote §9 step 10): RIG_PW_BROWSER=chromium (the default) or
// webkit (Safari's engine; CI's remote-webkit job on macOS). test/phase2/remote/run.mjs and
// test/phase2/remote-full/run.mjs launch through here. A case that needs a Chromium-only tool (CDP: touch input,
// Memory.getDOMCounters) runs under Chromium and prints a SKIP line under WebKit, counted in the summary: never a
// silent pass.

const NAMES = ['chromium', 'webkit'];

/** The browser this run drives. */
export const BROWSER = (process.env.RIG_PW_BROWSER || 'chromium').trim().toLowerCase();
if (!NAMES.includes(BROWSER)) {
  const got = JSON.stringify(process.env.RIG_PW_BROWSER);
  console.error(`RIG_PW_BROWSER must be one of ${NAMES.join(' | ')} (got ${got})`);
  process.exit(2);
}
/** True on Chromium: CDP (newCDPSession) and its domains are there. */
export const IS_CHROMIUM = BROWSER === 'chromium';
export const IS_WEBKIT = BROWSER === 'webkit';

/**
 * Launch the browser this run drives.
 * @param {object} pw the playwright module
 * @param {object} [opts] launch options
 * @returns {Promise<import('playwright').Browser>}
 */
export function launch(pw, opts = {}) {
  return pw[BROWSER].launch({ headless: true, ...opts });
}

/** Cases skipped on this browser: {name, why}. */
export const skipped = [];

/**
 * Note a case (or part of one) this browser cannot run, with why; printed as a SKIP line.
 * @param {string} name
 * @param {string} why
 */
export function skip(name, why) {
  skipped.push({ name, why });
  console.log(`  - SKIP [${BROWSER}] ${name}: ${why}`);
}

/**
 * Run `fn` through the suite's test wrapper T on Chromium, or print a SKIP line on another browser.
 * @param {(name:string, fn:Function) => Promise<void>} T
 * @param {string} name
 * @param {string} why  what Chromium-only tool the case needs
 * @param {Function} fn
 * @returns {Promise<void>}
 */
export function chromiumOnly(T, name, why, fn) {
  if (IS_CHROMIUM) return T(name, fn);
  skip(name, why);
  return Promise.resolve();
}

/** The summary's tail: '' on a run that skipped nothing, else " (n skipped on webkit)". */
export function skippedNote() {
  return skipped.length ? ` (${skipped.length} skipped on ${BROWSER})` : '';
}
