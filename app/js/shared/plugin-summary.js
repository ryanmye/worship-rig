// SETTINGS2 (2.2): Settings › Plugins' one-line summary in the category list. Pure (shared/): settings.js shows it
// as soon as Settings opens, before views/settings-plugins.js (loaded when Plugins is first shown) is fetched.

/**
 * SETTINGS2: the category's one-line summary in the Settings list.
 * @param {{plugins:object[], paused?:boolean}} data RigPlugins.list's answer
 * @returns {string}
 */
export function pluginsSummary(data) {
  const list = data && Array.isArray(data.plugins) ? data.plugins.filter((p) => p.kind !== 'content') : []; // PACKS (D100)
  if (!list.length) return 'none installed';
  const run = list.filter((p) => p.state === 'running').length;
  const needs = list.filter((p) => p.enabled && Array.isArray(p.missing) && p.missing.length).length;
  return [`${list.length} installed`, data.paused ? 'paused' : `${run} running`,
    needs ? `${needs} need${needs === 1 ? 's' : ''} settings` : ''].filter(Boolean).join(' · ');
}
