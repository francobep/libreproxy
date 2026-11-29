// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 The LibreProxy authors
//
// Service worker. It owns everything that has to happen without a page open:
// applying the mode in force and painting the toolbar icon.
//
// The extension makes no network request of its own, here or anywhere else,
// and it sees none: it registers no request listener. When a proxy asks for a
// login, the browser handles that with its own prompt; LibreProxy holds no
// username or password to answer with.

import { describeProfile } from './lib/model.js';
import { buildProxyConfig } from './lib/proxy.js';
import { loadAll } from './lib/store.js';

/**
 * @typedef {import('./lib/model.js').Config} Config
 * @typedef {import('./lib/model.js').Profile} Profile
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
    if (value) {
      await chrome.proxy.settings.set({ value, scope: 'regular' });
      // The browser takes the value even when it will not use it.
      const { levelOfControl } = await chrome.proxy.settings.get({ incognito: false });
      if (levelOfControl !== 'controlled_by_this_extension') {
        applyError = 'another extension or a policy controls the proxy settings';
      }
    } else {
      await chrome.proxy.settings.clear({ scope: 'regular' });
    }
  } catch (error) {
    applyError = errorText(error);
    console.error('[libreproxy] could not apply mode', active.name, error);
  }
  // An error reported under the previous mode says nothing about this one.
  await chrome.storage.session.set({ applyError, proxyError: null });
  await paintAction(active, config, applyError);
}

/** The colour of the toolbar icon when the mode that was chosen is not in use. */
const FAILED = '#d93025';

/**
 * The toolbar icon: a ring in the colour of the mode. Empty for Direct, half
 * filled for Auto (some sites go through a proxy, some do not), with a dot
 * for everything else. When the mode could not be applied, or something else
 * controls the proxy settings, the ring is red and crossed out, whatever the
 * mode: the icon must not show as in use something that is not.
 *
 * @param {number} size
 * @param {Profile} profile
 * @param {boolean} failed
 * @returns {ImageData}
 */
function drawIcon(size, profile, failed) {
  const ctx = new OffscreenCanvas(size, size).getContext('2d');
  if (!ctx) throw new Error('No 2D canvas in this context');
  const center = size / 2;
  ctx.strokeStyle = failed ? FAILED : profile.color;
  ctx.fillStyle = ctx.strokeStyle;
  ctx.lineWidth = size * 0.13;
  ctx.beginPath();
  ctx.arc(center, center, size * 0.38, 0, Math.PI * 2);
  ctx.stroke();
  if (failed) {
    const reach = size * 0.27;
    ctx.beginPath();
    ctx.moveTo(center - reach, center + reach);
    ctx.lineTo(center + reach, center - reach);
    ctx.stroke();
  } else if (profile.type === 'auto') {
    ctx.beginPath();
    ctx.arc(center, center, size * 0.38, Math.PI * 0.5, Math.PI * 1.5);
    ctx.fill();
  } else if (profile.type !== 'direct') {
    ctx.beginPath();
    ctx.arc(center, center, size * 0.17, 0, Math.PI * 2);
    ctx.fill();
  }
  return ctx.getImageData(0, 0, size, size);
}

/**
 * @param {Profile} profile  The mode that was chosen.
 * @param {Config} config
 * @param {string | null} applyError  Why it is not in use, when it is not.
 */
async function paintAction(profile, config, applyError) {
  /** @type {Record<number, ImageData>} */
  const imageData = {};
  for (const size of [16, 32]) imageData[size] = drawIcon(size, profile, applyError !== null);
  await chrome.action.setIcon({ imageData });
  const title =
    applyError === null
      ? `LibreProxy: ${profile.name} (${describeProfile(profile, config)})`
      : `LibreProxy: ${profile.name} is not in use (${applyError})`;
  await chrome.action.setTitle({ title });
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

chrome.proxy.onProxyError.addListener((details) => {
  // The code only. The browser's longer description of an error can quote the
  // address a script failed on, and this extension keeps no address it was
  // not given by its user.
  void chrome.storage.session.set({
    proxyError: { error: details.error, fatal: details.fatal, at: Date.now() },
  });
});
