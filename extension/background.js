// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 The LibreProxy authors
//
// Service worker. It owns everything that has to happen without a page open:
// applying the active profile, answering proxy authentication challenges and
// painting the toolbar icon.
//
// The extension makes no network request of its own, here or anywhere else.
// This file holds the only place where saved credentials leave storage
// (onAuthRequired).

import { findProfile } from './lib/model.js';
import { buildProxyConfig } from './lib/proxy.js';
import { loadAll } from './lib/store.js';

/**
 * @typedef {import('./lib/model.js').Profile} Profile
 * @typedef {import('./lib/model.js').Server} Server
 */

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
  const { config, active } = await loadAll();
  /** @type {string | null} */
  let applyError = null;
  try {
    const value = buildProxyConfig(active, config);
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
});

chrome.runtime.onStartup.addListener(() => {
  void serial(applyProxy);
});

chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local') return;
  if (changes.config || changes.activeId) void serial(applyProxy);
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
