// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 The LibreProxy authors
//
// Maps a profile to the value chrome.proxy.settings.set() expects.

import { findProfile } from './model.js';
import { buildAutoPac, toAscii } from './pac.js';

/**
 * @typedef {import('./model.js').Server} Server
 * @typedef {import('./model.js').Profile} Profile
 * @typedef {import('./model.js').Config} Config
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
 * @param {Profile} profile  The mode in force.
 * @param {Config} config
 * @returns {chrome.proxy.ProxyConfig | null}  Null for "System": give up
 *   control of the proxy settings altogether.
 */
export function buildProxyConfig(profile, config) {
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

    case 'pac':
      // Always the script itself, never an address: neither this extension
      // nor, on its behalf, the browser downloads a PAC script.
      if (!profile.script.trim()) return { mode: 'direct' };
      return { mode: 'pac_script', pacScript: { data: toAscii(profile.script) } };

    case 'auto': {
      const data = buildAutoPac(config, (id) => findProfile(config, id));
      return { mode: 'pac_script', pacScript: { data } };
    }
  }
}
