// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 The LibreProxy authors
//
// Toolbar popup: pick the active profile and, while an auto switch profile is
// active, add a rule for the site in the current tab.

import { $, h } from '../lib/dom.js';
import {
  BUILTIN_PROFILES,
  allProfiles,
  createRule,
  findProfile,
  isSwitchTarget,
} from '../lib/model.js';
import { resolveSwitch } from '../lib/pac.js';
import { loadAll } from '../lib/store.js';

/**
 * @typedef {import('../lib/model.js').Config} Config
 * @typedef {import('../lib/model.js').Profile} Profile
 * @typedef {import('../lib/model.js').SwitchProfile} SwitchProfile
 */

/** @type {Readonly<Record<Profile['type'], string>>} */
const TYPE_LABELS = {
  direct: 'No proxy',
  system: 'OS settings',
  fixed: 'Proxy server',
  pac: 'PAC script',
  switch: 'Auto switch',
};

/**
 * @param {Config} config
 * @param {string} activeId
 */
function renderProfiles(config, activeId) {
  /** @param {Profile} profile */
  const row = (profile) =>
    h(
      'button',
      {
        type: 'button',
        role: 'option',
        class: 'profile' + (profile.id === activeId ? ' active' : ''),
        'aria-selected': String(profile.id === activeId),
        dataset: { id: profile.id },
        onclick: async () => {
          // The service worker reacts to the storage change and applies it.
          await chrome.storage.local.set({ activeId: profile.id });
          window.close();
        },
      },
      h('span', { class: 'dot', style: { background: profile.color } }),
      h('span', { class: 'name' }, profile.name),
      h('span', { class: 'type' }, TYPE_LABELS[profile.type]),
    );

  const list = $('#profiles');
  list.replaceChildren(...BUILTIN_PROFILES.map(row));
  if (config.profiles.length) {
    list.append(h('div', { class: 'separator' }), ...config.profiles.map(row));
  }
}

async function renderWarnings() {
  const messages = [];
  const { levelOfControl } = await chrome.proxy.settings.get({ incognito: false });
  if (levelOfControl === 'controlled_by_other_extensions') {
    messages.push(
      'Another extension controls the proxy settings, so profiles chosen here have no effect.',
    );
  } else if (levelOfControl === 'not_controllable') {
    messages.push(
      'The proxy settings are locked by a policy, so profiles chosen here have no effect.',
    );
  }

  const stored = await chrome.storage.session.get(['applyError', 'proxyError']);
  /** @type {unknown} */
  const applyError = stored.applyError;
  /** @type {unknown} */
  const proxyError = stored.proxyError;
  if (typeof applyError === 'string' && applyError) {
    messages.push(`The active profile could not be applied: ${applyError}`);
  }
  if (typeof proxyError === 'object' && proxyError !== null) {
    const { at, error, details } = /** @type {Record<string, unknown>} */ (proxyError);
    if (typeof at === 'number' && Date.now() - at < 60_000) {
      const extra = typeof details === 'string' && details ? ` (${details})` : '';
      messages.push(`Proxy error: ${String(error)}${extra}`);
    }
  }

  const box = $('#warning');
  box.replaceChildren(...messages.map((message) => h('p', null, message)));
  box.hidden = messages.length === 0;
}

/**
 * "*.example.com" for www.example.com; IP addresses and bare names as they are.
 *
 * @param {string} hostname
 * @returns {string}
 */
export function suggestPattern(hostname) {
  const host = hostname.replace(/^\[|\]$/g, '');
  if (!host.includes('.') || /^[\d.]+$/.test(host) || host.includes(':')) return host;
  return '*.' + host.replace(/^www\./, '');
}

/**
 * With an auto switch profile active: show where this tab goes and offer a
 * rule for it.
 *
 * The tab's address is only there after a click on the toolbar button: the
 * extension has no access to sites, and the "activeTab" permission lends it
 * the current tab for as long as that tab stays on the same site. Without
 * the address this part of the popup simply stays hidden.
 *
 * @param {Config} config
 * @param {SwitchProfile} profile
 */
async function renderSiteRule(config, profile) {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  let url;
  try {
    url = new URL(tab?.url ?? '');
  } catch {
    return;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return;
  const hit = resolveSwitch(profile, url.href);
  if (!hit) return;

  /** @param {string} id */
  const nameOf = (id) => findProfile(config, id)?.name ?? 'Direct';
  const status = h(
    'p',
    { class: 'hint' },
    hit.index < 0
      ? `No rule matches: ${nameOf(hit.target)} (default)`
      : `Rule ${hit.index + 1}: ${nameOf(hit.target)}`,
  );
  const pattern = h('input', {
    type: 'text',
    class: 'code',
    value: suggestPattern(url.hostname),
    spellcheck: false,
    'aria-label': 'Host pattern',
  });
  const target = h(
    'select',
    { value: hit.target, 'aria-label': 'Profile for this site' },
    allProfiles(config)
      .filter(isSwitchTarget)
      .map((item) => h('option', { value: item.id }, item.name)),
  );

  const add = h(
    'button',
    {
      type: 'button',
      class: 'primary',
      onclick: async () => {
        const value = pattern.value.trim();
        if (!value) return;
        // Re-read: the options page may have saved since the popup opened.
        const fresh = (await loadAll()).config;
        const current = fresh.profiles.find((item) => item.id === profile.id);
        if (current?.type !== 'switch') return;
        const existing = current.rules.find(
          (rule) => rule.kind === 'host' && rule.pattern.toLowerCase() === value.toLowerCase(),
        );
        if (existing) {
          existing.target = target.value;
          existing.enabled = true;
        } else {
          current.rules.unshift({ ...createRule(target.value), pattern: value });
        }
        await chrome.storage.local.set({ config: fresh });
        status.textContent = `Saved: ${value} now uses ${nameOf(target.value)}.`;
      },
    },
    'Add rule for this site',
  );

  const box = $('#site');
  box.replaceChildren(
    h('div', { class: 'site-title' }, url.hostname),
    status,
    h('div', { class: 'site-row' }, pattern, target, add),
  );
  box.hidden = false;
}

async function main() {
  const { config, active } = await loadAll();
  renderProfiles(config, active.id);
  $('#open-options').addEventListener('click', () => void chrome.runtime.openOptionsPage());

  await Promise.all([
    renderWarnings(),
    active.type === 'switch' ? renderSiteRule(config, active) : null,
  ]);
}

void main();
