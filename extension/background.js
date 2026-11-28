// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 The LibreProxy authors
//
// Service worker. It owns everything that has to happen without a page open:
// applying the active profile, downloading PAC scripts, answering proxy
// authentication challenges and painting the toolbar icon.
//
// This file holds the extension's only network request (downloadPac) and the
// only place where saved credentials leave storage (onAuthRequired).

import { MAX_PAC_CHARS, findProfile } from './lib/model.js';
import { buildProxyConfig } from './lib/proxy.js';
import { loadAll } from './lib/store.js';

/**
 * @typedef {import('./lib/model.js').Profile} Profile
 * @typedef {import('./lib/model.js').Server} Server
 * @typedef {import('./lib/model.js').PacEntry} PacEntry
 * @typedef {import('./lib/model.js').PacCache} PacCache
 */

const ALARM_PREFIX = 'pac:';
const PAC_TIMEOUT_MS = 20_000;

/**
 * @param {unknown} error
 * @returns {string}
 */
function errorText(error) {
  return error instanceof Error ? error.message : String(error);
}

// Storage reads and writes are asynchronous, so two events arriving together
// could interleave. Everything that touches state goes through this queue.
/** @type {Promise<unknown>} */
let queue = Promise.resolve();

/**
 * @template T
 * @param {() => Promise<T>} task
 * @returns {Promise<T>}
 */
function serial(task) {
  const run = queue.then(task);
  queue = run.catch((error) => console.error('[libreproxy]', error));
  return run;
}

// ---------------------------------------------------------------- applying

async function applyProxy() {
  const { config, active, pacCache } = await loadAll();
  /** @type {string | null} */
  let applyError = null;
  try {
    const value = buildProxyConfig(active, config, pacCache);
    if (value) await chrome.proxy.settings.set({ value, scope: 'regular' });
    else await chrome.proxy.settings.clear({ scope: 'regular' });
  } catch (error) {
    applyError = errorText(error);
    console.error('[libreproxy] could not apply profile', active.name, error);
  }
  // An error reported under the previous profile says nothing about this one.
  await chrome.storage.session.set({ applyError, proxyError: null });
  await paintAction(active);
}

/**
 * @param {number} size
 * @param {string} color
 * @param {boolean} withDot
 * @returns {ImageData}
 */
function drawIcon(size, color, withDot) {
  const ctx = new OffscreenCanvas(size, size).getContext('2d');
  if (!ctx) throw new Error('No 2D canvas in this context');
  const center = size / 2;
  ctx.strokeStyle = color;
  ctx.fillStyle = color;
  ctx.lineWidth = size * 0.13;
  ctx.beginPath();
  ctx.arc(center, center, size * 0.38, 0, Math.PI * 2);
  ctx.stroke();
  if (withDot) {
    ctx.beginPath();
    ctx.arc(center, center, size * 0.17, 0, Math.PI * 2);
    ctx.fill();
  }
  return ctx.getImageData(0, 0, size, size);
}

/** @param {Profile} profile */
async function paintAction(profile) {
  /** @type {Record<number, ImageData>} */
  const imageData = {};
  for (const size of [16, 32]) {
    imageData[size] = drawIcon(size, profile.color, profile.type !== 'direct');
  }
  await chrome.action.setIcon({ imageData });
  await chrome.action.setTitle({ title: `LibreProxy: ${profile.name}` });
}

// ------------------------------------------------------------- PAC downloads

/**
 * Downloads a PAC script. Never throws: a failure is recorded in the entry.
 *
 * @param {string} url
 * @param {PacEntry | undefined} previous
 * @returns {Promise<PacEntry>}
 */
async function downloadPac(url, previous) {
  const kept = previous?.url === url ? previous : null;
  const checkedAt = Date.now();
  try {
    // No cookies, no referrer, no cache: the request carries nothing about
    // the user beyond the fact that it was made.
    const response = await fetch(url, {
      cache: 'no-store',
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      signal: AbortSignal.timeout(PAC_TIMEOUT_MS),
    });
    if (!response.ok) throw new Error(`the server answered HTTP ${response.status}`);
    const script = await response.text();
    if (script.length > MAX_PAC_CHARS) throw new Error('the script is too large');
    if (!script.includes('FindProxyForURL')) {
      throw new Error('the response does not define FindProxyForURL');
    }
    return { url, script, fetchedAt: checkedAt, checkedAt, error: '' };
  } catch (error) {
    // Keep the last good copy for this URL: a flaky server should not turn
    // the profile into a direct connection.
    return {
      url,
      script: kept?.script ?? '',
      fetchedAt: kept?.fetchedAt ?? 0,
      checkedAt,
      error: errorText(error),
    };
  }
}

/**
 * Lines up alarms and the download cache with the PAC profiles that exist.
 *
 * @param {boolean} retryFailed  Also retry URLs that have never downloaded
 *   successfully (used when the browser starts).
 */
async function syncPac(retryFailed) {
  const { config, pacCache } = await loadAll();
  const remote = config.profiles.filter((profile) => profile.type === 'pac' && profile.url);

  /** @type {Map<string, number>} */
  const wanted = new Map();
  for (const profile of remote) {
    if (profile.type === 'pac' && profile.updateMinutes > 0) {
      wanted.set(ALARM_PREFIX + profile.id, profile.updateMinutes);
    }
  }
  for (const alarm of await chrome.alarms.getAll()) {
    if (!alarm.name.startsWith(ALARM_PREFIX)) continue;
    if (wanted.get(alarm.name) === alarm.periodInMinutes) wanted.delete(alarm.name);
    else await chrome.alarms.clear(alarm.name);
  }
  for (const [name, minutes] of wanted) {
    await chrome.alarms.create(name, { delayInMinutes: minutes, periodInMinutes: minutes });
  }

  /** @type {PacCache} */
  const next = {};
  let changed = false;
  for (const profile of remote) {
    if (profile.type !== 'pac') continue;
    const entry = pacCache[profile.id];
    const usable = entry?.url === profile.url && (entry.script || !retryFailed);
    if (entry && usable) {
      next[profile.id] = entry;
    } else {
      next[profile.id] = await downloadPac(profile.url, entry);
      changed = true;
    }
  }
  if (Object.keys(pacCache).some((id) => !(id in next))) changed = true;
  // The storage change makes onChanged re-apply the proxy settings.
  if (changed) await chrome.storage.local.set({ pacCache: next });
}

/**
 * @param {string} id
 * @returns {Promise<PacEntry | null>}  Null when there is no such PAC profile.
 */
async function refreshPac(id) {
  const { config, pacCache } = await loadAll();
  const profile = config.profiles.find((item) => item.id === id);
  if (profile?.type !== 'pac' || !profile.url) return null;
  const entry = await downloadPac(profile.url, pacCache[id]);
  await chrome.storage.local.set({ pacCache: { ...pacCache, [id]: entry } });
  return entry;
}

// ------------------------------------------------------- proxy authentication

// Requests we already answered. A second challenge for the same request means
// the stored credentials were rejected; answering again would loop forever,
// so we step aside and let the browser ask.
/** @type {Set<string>} */
const answered = new Set();

/**
 * @param {Profile | null} profile
 * @returns {Server[]}
 */
function serversOf(profile) {
  if (profile?.type !== 'fixed') return [];
  const { http, https } = profile.overrides;
  return [profile.proxy, ...(http ? [http] : []), ...(https ? [https] : [])];
}

/**
 * The saved username and password for the proxy that is asking, if any.
 *
 * @param {{ host: string, port: number }} challenger
 * @returns {Promise<{ username: string, password: string } | null>}
 */
async function findCredentials(challenger) {
  const { config, active } = await loadAll();
  const host = String(challenger.host)
    .toLowerCase()
    .replace(/^\[|\]$/g, '');

  // Servers of the active profile win over servers of any other profile.
  /** @type {Server[]} */
  const candidates = [];
  if (active.type === 'switch') {
    const ids = active.rules.filter((rule) => rule.enabled).map((rule) => rule.target);
    for (const id of [...ids, active.defaultTarget]) {
      candidates.push(...serversOf(findProfile(config, id)));
    }
  } else {
    candidates.push(...serversOf(active));
  }
  for (const profile of config.profiles) candidates.push(...serversOf(profile));

  // Credentials only ever go to the exact host and port they were saved for.
  const match = candidates.find(
    (server) => server.username && server.host === host && server.port === challenger.port,
  );
  return match ? { username: match.username, password: match.password } : null;
}

// ------------------------------------------------------------------- events
// Listeners are registered synchronously so that events can wake the worker.

chrome.runtime.onInstalled.addListener(() => {
  void serial(applyProxy);
  void serial(() => syncPac(true));
});

chrome.runtime.onStartup.addListener(() => {
  void serial(applyProxy);
  void serial(() => syncPac(true));
});

chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local') return;
  if (changes.config || changes.activeId || changes.pacCache) void serial(applyProxy);
  if (changes.config) void serial(() => syncPac(false));
});

chrome.alarms.onAlarm.addListener((alarm) => {
  if (!alarm.name.startsWith(ALARM_PREFIX)) return;
  void serial(() => refreshPac(alarm.name.slice(ALARM_PREFIX.length)));
});

// The options page asks for a download with {type: 'refresh-pac', id}.
// Messages from anything but this extension's own pages are ignored.
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (sender.id !== chrome.runtime.id || message?.type !== 'refresh-pac') return undefined;
  serial(() => refreshPac(String(message.id))).then(sendResponse, () => sendResponse(null));
  return true; // the answer comes later
});

chrome.webRequest.onAuthRequired.addListener(
  (details, respond) => {
    if (!respond) return undefined;
    // Only proxies are answered, never web sites, and each request only once.
    if (!details.isProxy || answered.has(details.requestId)) {
      respond({});
      return undefined;
    }
    if (answered.size > 500) answered.clear();
    answered.add(details.requestId);
    findCredentials(details.challenger).then(
      (authCredentials) => respond(authCredentials ? { authCredentials } : {}),
      () => respond({}),
    );
    return undefined;
  },
  { urls: ['<all_urls>'] },
  ['asyncBlocking'],
);

chrome.proxy.onProxyError.addListener((details) => {
  void chrome.storage.session.set({
    proxyError: {
      error: details.error,
      details: details.details,
      fatal: details.fatal,
      at: Date.now(),
    },
  });
});
