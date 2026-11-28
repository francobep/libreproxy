// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 The LibreProxy authors
//
// chrome.storage.local layout:
//   config    {version, profiles, rules, defaultTarget}
//             the proxies, the scripts and the rules of Auto mode; written by
//             the options page and, for a rule about the current site, by the
//             popup
//   activeId  the mode in force: "direct", "auto", "system" or the id of a
//             proxy or script; written by the popup and the options page
//
// chrome.storage.session (memory only) holds the last error, for the popup,
// and a note from the popup to the options page about what to open.
//
// Nothing is ever written to synced storage: the settings stay on this
// device. They hold no username or password (see normalizeServer()).

import { SYSTEM_PROFILE, findProfile, normalizeConfig } from './model.js';

/**
 * Reads and normalises everything the extension stores.
 *
 * @returns {Promise<{
 *   config: import('./model.js').Config,
 *   active: import('./model.js').Profile,
 *   activeId: string,
 * }>}
 */
export async function loadAll() {
  const raw = await chrome.storage.local.get(['config', 'activeId']);
  const config = normalizeConfig(raw.config);
  const stored = /** @type {unknown} */ (raw.activeId);
  // "System" by default, so installing the extension changes nothing.
  const active =
    (typeof stored === 'string' ? findProfile(config, stored) : null) ?? SYSTEM_PROFILE;
  return { config, active, activeId: active.id };
}
