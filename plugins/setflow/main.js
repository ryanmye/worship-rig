// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Ryan Ye
//
// SetFlow for Worship Rig: the entry Rig loads into the plugin's hidden page (api.md §2). Everything is in lib/.

import { createPlugin } from './rig-plugin.js';
import { run } from './lib/plugin.js';

/** Must equal manifest.json's id and version: Rig stops a plugin whose hello doesn't match (api.md §6). */
export const PLUGIN_ID = 'com.ryanmye.setflow';
export const PLUGIN_VERSION = '1.1.0';
/** The manifest's api: 1.1 for the panel (Perform's sidebar tab) and settings.set. */
export const PLUGIN_API = '1.1';

// Rig's page only (the tests import lib/ directly with the SDK's fake host)
const wk = globalThis.webkit;
if (wk && wk.messageHandlers && wk.messageHandlers.rigPlugin) {
  const rig = createPlugin({ id: PLUGIN_ID, version: PLUGIN_VERSION, api: PLUGIN_API });
  run(rig).catch((e) => rig.log('error', `start: ${(e && e.message) || e}`));
}
