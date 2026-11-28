// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 The LibreProxy authors
//
// Maps a profile to the value chrome.proxy.settings.set() expects.

import { findProfile, pacScriptFor } from './model.js';
import { buildSwitchPac, toAscii } from './pac.js';

/**
 * @typedef {import('./model.js').Server} Server
 * @typedef {import('./model.js').Profile} Profile
 * @typedef {import('./model.js').Config} Config
 * @typedef {import('./model.js').PacCache} PacCache
 */

/**
 * chrome.proxy wants IPv6 literals without brackets and adds them itself.
 *
 * @param {Server} server
 * @returns {chrome.proxy.ProxyServer}
 */
function chromeServer(server) {
  return { scheme: server.scheme, host: server.host, port: server.port };
}

/**
 * @param {Profile} profile
 * @param {Config} config
 * @param {PacCache} pacCache
 * @returns {chrome.proxy.ProxyConfig | null}  Null for "System proxy": give
 *   up control of the proxy settings altogether.
 */
export function buildProxyConfig(profile, config, pacCache) {
  switch (profile.type) {
    case 'system':
      return null;

    case 'direct':
      return { mode: 'direct' };

    case 'fixed': {
      const { http, https } = profile.overrides;
      if (!http && !https) {
        return {
          mode: 'fixed_servers',
          rules: { bypassList: profile.bypass, singleProxy: chromeServer(profile.proxy) },
        };
      }
      return {
        mode: 'fixed_servers',
        rules: {
          bypassList: profile.bypass,
          proxyForHttp: chromeServer(http ?? profile.proxy),
          proxyForHttps: chromeServer(https ?? profile.proxy),
          fallbackProxy: chromeServer(profile.proxy),
        },
      };
    }

    case 'pac': {
      const script = pacScriptFor(profile, pacCache);
      if (script) return { mode: 'pac_script', pacScript: { data: toAscii(script) } };
      // Not downloaded yet (or the download failed): let Chrome fetch it.
      if (profile.url) return { mode: 'pac_script', pacScript: { url: new URL(profile.url).href } };
      return { mode: 'direct' };
    }

    case 'switch': {
      const data = buildSwitchPac(
        profile,
        (id) => findProfile(config, id),
        (pacProfile) => pacScriptFor(pacProfile, pacCache),
      );
      return { mode: 'pac_script', pacScript: { data } };
    }
  }
}
