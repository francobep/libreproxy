// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 The LibreProxy authors
//
// chrome.storage.local layout:
//   config    {version, profiles}   written by the options page and the popup
//   activeId  string                written by the popup
//   pacCache  {[profileId]: entry}  written by the service worker only
// Keeping them apart means a PAC download never overwrites a user edit.
//
// Nothing is ever written to synced storage: the settings (which can hold
// proxy passwords) stay on this device.

import { SYSTEM_PROFILE, findProfile, normalizeConfig, normalizePacCache } from './model.js';

/**
 * Reads and normalises everything the extension stores.
 *
 * @returns {Promise<{
 *   config: import('./model.js').Config,
 *   active: import('./model.js').Profile,
 *   activeId: string,
 *   pacCache: import('./model.js').PacCache,
 * }>}
 */
export async function loadAll() {
  const raw = await chrome.storage.local.get(['config', 'activeId', 'pacCache']);
  const config = normalizeConfig(raw.config);
  const stored = /** @type {unknown} */ (raw.activeId);
  // "System proxy" by default, so installing the extension changes nothing.
  const active =
    (typeof stored === 'string' ? findProfile(config, stored) : null) ?? SYSTEM_PROFILE;
  return { config, active, activeId: active.id, pacCache: normalizePacCache(raw.pacCache) };
}
