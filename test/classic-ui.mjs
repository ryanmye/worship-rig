// classic screens: removed with the classic code (D64). From 2.0 the new layout (v6) is the only layout
// (app/js/ui-layout.js uiV6On); the suites that still drive today's (classic) Perform, Edit and Settings load the app
// with the test-only, URL-only override `?ui6=0` through this one helper, so BACKLOG "D64: remove the classic
// screens" can find every one of them (grep classic-ui.mjs) when the classic code goes.

/** The query parameter that keeps the classic screens on one page load (never stored, no UI produces it). */
export const CLASSIC_PARAM = 'ui6=0';
/** `?ui6=0`, for suites that build their URL as `${origin}/${q}`. */
export const CLASSIC_Q = `?${CLASSIC_PARAM}`;

/**
 * `url` with `ui6=0` added to its query (before any #hash), keeping the parameters it already has.
 * @param {string} url  an absolute or relative URL, with or without a query
 * @returns {string}
 */
export function classic(url) {
  const s = String(url);
  if (/[?&]ui6=0(&|#|$)/.test(s)) return s;
  const hash = s.indexOf('#');
  const head = hash < 0 ? s : s.slice(0, hash);
  const tail = hash < 0 ? '' : s.slice(hash);
  return `${head}${head.includes('?') ? (/[?&]$/.test(head) ? '' : '&') : '?'}${CLASSIC_PARAM}${tail}`;
}
