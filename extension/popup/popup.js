// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 The LibreProxy authors
//
// Toolbar popup. Two jobs: choose the mode (Direct, Auto, one proxy for
// everything, System), and say where the site in the current tab should go
// in Auto mode, with one click.
//
// The tab's address is only there after a click on the toolbar button: the
// extension has access to no site, and the "activeTab" permission lends it
// the current tab for as long as that tab stays on the same site. Without
// the address the part about the site simply stays hidden.

import { $, flatten, h } from '../lib/dom.js';
import {
  AUTO_PROFILE,
  DIRECT_PROFILE,
  SYSTEM_PROFILE,
  cleanSite,
  createRule,
  describeProfile,
  findProfile,
  normalizeConfig,
  ruleTargets,
} from '../lib/model.js';
import { resolveAuto } from '../lib/pac.js';
import { loadAll } from '../lib/store.js';

/**
 * @typedef {import('../lib/model.js').Config} Config
 * @typedef {import('../lib/model.js').Profile} Profile
 * @typedef {import('../lib/model.js').Rule} Rule
 */

let config = normalizeConfig(null); // replaced by main() before anything is drawn
/** @type {string} */
let activeId = SYSTEM_PROFILE.id; // the mode in force
/**
 * The current tab, when it shows a web page whose address we may read.
 *
 * @type {{ id: number | undefined, url: URL } | null}
 */
let tab = null;
let scope = ''; // the site the chooser is about: one of siteScopes()
let rerouted = false; // something changed that the page in the tab was loaded without

/**
 * The sites a rule for this host could be about, most specific first:
 * "app.eu.example.com" -> itself, "eu.example.com", "example.com". A leading
 * "www." is dropped, and addresses and bare names stand for themselves.
 *
 * @param {string} hostname
 * @returns {string[]}
 */
export function siteScopes(hostname) {
  const host = cleanSite(hostname);
  if (!host) return [];
  if (!host.includes('.') || /^[\d.]+$/.test(host) || host.includes(':')) return [host];
  const labels = host.replace(/^www\./, '').split('.');
  const scopes = [];
  for (let start = 0; start + 2 <= labels.length; start++) {
    scopes.push(labels.slice(start).join('.'));
  }
  return scopes;
}

/**
 * The rule that is about exactly this site, if there is one.
 *
 * @param {Config} from
 * @param {string} site
 * @returns {Rule | undefined}
 */
function ruleAbout(from, site) {
  return from.rules.find((rule) => rule.kind === 'host' && cleanSite(rule.pattern) === site);
}

/**
 * A note for the options page about what to show, then the page itself.
 *
 * @param {'' | 'new-proxy' | 'rules'} intent
 */
async function openOptions(intent) {
  await chrome.storage.session.set({ intent: intent || null });
  await chrome.runtime.openOptionsPage();
  window.close();
}

// ---------------------------------------------------------------------- modes

/** @param {string} id */
async function choose(id) {
  activeId = id;
  rerouted = true;
  render();
  // The service worker reacts to the storage change and applies it.
  await chrome.storage.local.set({ activeId: id });
}

/** @param {Profile} profile */
function modeRow(profile) {
  const active = profile.id === activeId;
  const dot =
    profile.type === 'direct'
      ? h('span', { class: 'dot hollow' })
      : h('span', { class: 'dot', style: { background: profile.color } });
  return h(
    'button',
    {
      type: 'button',
      role: 'radio',
      class: 'mode' + (active ? ' active' : ''),
      'aria-checked': String(active),
      dataset: { id: profile.id },
      onclick: () => void choose(profile.id),
    },
    dot,
    h('span', { class: 'name' }, profile.name),
    h('span', { class: 'detail' }, describeProfile(profile, config)),
    h('span', { class: 'mark', 'aria-hidden': 'true' }, active ? '✓' : ''),
  );
}

function renderModes() {
  const separator = () => h('div', { class: 'separator' });
  $('#modes').replaceChildren(
    modeRow(DIRECT_PROFILE),
    modeRow(AUTO_PROFILE),
    ...(config.profiles.length ? [separator(), ...config.profiles.map(modeRow)] : []),
    separator(),
    modeRow(SYSTEM_PROFILE),
  );
  // In a long list the mode in force may be out of sight.
  $('#modes').querySelector('.active')?.scrollIntoView({ block: 'nearest' });

  const start = $('#start');
  start.hidden = config.profiles.length > 0;
  start.replaceChildren(
    h(
      'p',
      null,
      'Add a proxy to send your traffic through it: all of it, or only the sites you pick.',
    ),
    h(
      'button',
      {
        type: 'button',
        class: 'primary',
        id: 'add-proxy',
        onclick: () => void openOptions('new-proxy'),
      },
      'Add a proxy',
    ),
  );
}

// ------------------------------------------------------------------ this site

/**
 * Where the tab's site goes right now, and why.
 *
 * @param {URL} url
 * @returns {{ to: Profile, why: string }}
 */
function routeNow(url) {
  const mode = findProfile(config, activeId) ?? SYSTEM_PROFILE;
  if (mode.type === 'direct') return { to: mode, why: 'no proxy is in use' };
  if (mode.type === 'system') return { to: mode, why: 'the browser decides' };
  if (mode.type === 'pac') return { to: mode, why: 'the script decides' };
  if (mode.type === 'fixed') return { to: mode, why: 'everything goes there' };
  const hit = resolveAuto(config, url.href);
  const to = findProfile(config, hit?.target ?? DIRECT_PROFILE.id) ?? DIRECT_PROFILE;
  const rule = hit && hit.index >= 0 ? config.rules[hit.index] : null;
  return { to, why: rule ? `rule: ${rule.pattern}` : 'no rule for this site' };
}

/**
 * Sends `scope` to a proxy, a script or Direct in Auto mode, or back to
 * having no rule of its own.
 *
 * Where the rule sits in the list matters, because the first match decides.
 * A choice made here has to take effect for the page in the tab, with one
 * exception: a choice made earlier for a more specific site of the same host
 * (app.example.com, when this one is about example.com) keeps winning.
 *
 * @param {string | null} target  Null removes the rule.
 */
async function setRoute(target) {
  if (!tab) return;
  const { url } = tab;
  // Re-read: the options page may have saved since the popup opened.
  const fresh = (await loadAll()).config;
  const rule = ruleAbout(fresh, scope) ?? { ...createRule(target ?? ''), pattern: scope };
  let at = fresh.rules.indexOf(rule);
  if (at >= 0) fresh.rules.splice(at, 1);

  if (target !== null) {
    const scopes = siteScopes(url.hostname);
    const narrower = new Set(scopes.slice(0, Math.max(0, scopes.indexOf(scope))));
    /** @param {Rule} item */
    const isNarrower = (item) => item.kind === 'host' && narrower.has(cleanSite(item.pattern));
    if (at < 0) {
      // A new rule goes to the top, below the more specific ones.
      at = fresh.rules.reduce((below, item, index) => (isNarrower(item) ? index + 1 : below), 0);
    }
    rule.target = target;
    rule.enabled = true;
    fresh.rules.splice(at, 0, rule);
    const hit = resolveAuto(fresh, url.href);
    const decider = hit && hit.index >= 0 ? fresh.rules[hit.index] : null;
    if (decider && decider !== rule && !isNarrower(decider)) {
      fresh.rules.splice(fresh.rules.indexOf(rule), 1);
      fresh.rules.unshift(rule);
    }
  }
  config = fresh;
  rerouted = true;
  render();
  await chrome.storage.local.set({ config: fresh });
}

/**
 * @param {string} label
 * @param {string | null} target
 * @param {string | null} chosen
 * @param {string} [color]
 */
function chip(label, target, chosen, color) {
  const on = target === chosen;
  return h(
    'button',
    {
      type: 'button',
      class: 'chip' + (on ? ' on' : ''),
      'aria-pressed': String(on),
      dataset: { target: target ?? '' },
      onclick: () => void setRoute(target),
    },
    color && h('span', { class: 'dot', style: { background: color } }),
    label,
  );
}

function renderSite() {
  const box = $('#site');
  box.hidden = !tab;
  if (!tab) return;
  const { url } = tab;
  const scopes = siteScopes(url.hostname);
  if (!scopes.includes(scope)) scope = scopes[0] ?? '';
  const now = routeNow(url);
  const chosen = ruleAbout(config, scope)?.target ?? null;
  const inAuto = activeId === AUTO_PROFILE.id;

  const where =
    scopes.length > 1
      ? h(
          'select',
          {
            id: 'scope',
            value: scope,
            'aria-label': 'Site the choice is about',
            onchange: (event) => {
              scope = event.currentTarget.value;
              renderSite();
            },
          },
          scopes.map((item) => h('option', { value: item }, item)),
        )
      : h('span', { class: 'scope' }, scope);

  const waiting = !inAuto && chosen !== null;
  const foot = flatten([
    waiting && h('p', { class: 'hint' }, 'The choice above takes effect in Auto mode.'),
    waiting &&
      h(
        'button',
        { type: 'button', id: 'use-auto', onclick: () => void choose(AUTO_PROFILE.id) },
        'Switch to Auto',
      ),
    rerouted &&
      h(
        'button',
        {
          type: 'button',
          id: 'reload-tab',
          title: 'Loads the page again, through the new route',
          onclick: async () => {
            if (tab?.id !== undefined) await chrome.tabs.reload(tab.id);
            window.close();
          },
        },
        'Reload this tab',
      ),
    config.rules.length > 0 &&
      h(
        'button',
        {
          type: 'button',
          class: 'quiet',
          id: 'edit-rules',
          onclick: () => void openOptions('rules'),
        },
        'All rules',
      ),
  ]);

  const parts = [
    h(
      'div',
      { class: 'site-head' },
      h('span', { class: 'label' }, 'This site'),
      h('span', { class: 'host' }, url.hostname),
    ),
    h(
      'div',
      { class: 'route', id: 'route' },
      now.to.type === 'direct'
        ? h('span', { class: 'dot hollow' })
        : h('span', { class: 'dot', style: { background: now.to.color } }),
      h('span', { class: 'to' }, now.to.name),
      h('span', { class: 'why' }, now.why),
    ),
    config.profiles.length > 0 && [
      h('div', { class: 'chooser' }, h('span', null, 'In Auto mode, send'), where, 'through'),
      h(
        'div',
        { class: 'chips', id: 'choices' },
        chip('No rule', null, chosen),
        ruleTargets(config).map((item) =>
          chip(item.name, item.id, chosen, item.type === 'direct' ? undefined : item.color),
        ),
      ),
    ],
    foot.length > 0 && h('div', { class: 'site-foot' }, foot),
  ];
  box.replaceChildren(...flatten(parts));
}

// ------------------------------------------------------------------- warnings

async function renderWarnings() {
  const messages = [];
  const { levelOfControl } = await chrome.proxy.settings.get({ incognito: false });
  if (levelOfControl === 'controlled_by_other_extensions') {
    messages.push(
      'Another extension controls the proxy settings, so what you choose here has no effect.',
    );
  } else if (levelOfControl === 'not_controllable') {
    messages.push(
      'The proxy settings are locked by a policy, so what you choose here has no effect.',
    );
  }

  const stored = await chrome.storage.session.get(['applyError', 'proxyError']);
  /** @type {unknown} */
  const applyError = stored.applyError;
  /** @type {unknown} */
  const proxyError = stored.proxyError;
  if (typeof applyError === 'string' && applyError) {
    messages.push(`This mode could not be applied: ${applyError}`);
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

// --------------------------------------------------------------------- wiring

function render() {
  renderModes();
  renderSite();
}

async function main() {
  const all = await loadAll();
  config = all.config;
  activeId = all.activeId;
  $('#open-options').addEventListener('click', () => void openOptions(''));

  const [current] = await chrome.tabs.query({ active: true, currentWindow: true });
  try {
    const url = new URL(current?.url ?? '');
    if (url.protocol === 'http:' || url.protocol === 'https:') tab = { id: current.id, url };
  } catch {
    // No address: the popup was not opened by a click, or the tab shows no web page.
  }
  render();
  await renderWarnings();
}

void main();
