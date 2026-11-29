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

import { $, errorText, flatten, h, icon } from '../lib/dom.js';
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
import { resolveAuto, routeOf } from '../lib/pac.js';
import { loadAll } from '../lib/store.js';

/**
 * @typedef {import('../lib/model.js').Config} Config
 * @typedef {import('../lib/model.js').Profile} Profile
 * @typedef {import('../lib/model.js').Rule} Rule
 */

let config = normalizeConfig(null); // replaced by main() before anything is drawn
/** @type {string} */
let activeId = SYSTEM_PROFILE.id; // the mode in use
/**
 * The current tab, when it shows a web page whose address we may read.
 *
 * @type {{ id: number | undefined, url: URL } | null}
 */
let tab = null;
let scope = ''; // the site the chooser is about: one of siteScopes()
let rerouted = false; // something changed that the page in the tab was loaded without
let unsaved = ''; // why the last choice was not stored, when it was not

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
 * @param {string} intent  '' for nothing in particular, "new-proxy", "rules",
 *   "about", or "rule:" and the id of the rule to point at.
 */
async function openOptions(intent) {
  await chrome.storage.session.set({ intent: intent || null });
  await chrome.runtime.openOptionsPage();
  window.close();
}

// ---------------------------------------------------------------------- modes

/**
 * A dot in the colour of a mode; a ring for Direct.
 *
 * @param {Profile} profile
 * @returns {HTMLElement}
 */
function dotFor(profile) {
  if (profile.type === 'direct') return h('span', { class: 'dot hollow' });
  return h('span', { class: 'dot', style: { background: profile.color } });
}

/**
 * Writes a choice to storage; the service worker reacts to the change and
 * applies it. The popup has already drawn the choice, so when the browser
 * refuses the write it goes back to what is stored and says so.
 *
 * @param {{ config?: Config, activeId?: string }} update
 */
async function write(update) {
  try {
    await chrome.storage.local.set(update);
    unsaved = '';
  } catch (error) {
    const all = await loadAll();
    config = all.config;
    activeId = all.activeId;
    rerouted = false;
    unsaved = `That was not saved. The browser refused to store it: ${errorText(error)}`;
    render();
  }
  await renderWarnings();
}

/** @param {string} id */
async function choose(id) {
  if (id !== activeId) rerouted = true;
  activeId = id;
  render();
  await write({ activeId: id });
}

/**
 * One mode. A click puts it in use at once, so these are plain buttons
 * that say whether they are pressed, not a list to move through with the
 * arrow keys.
 *
 * @param {Profile} profile
 */
function modeRow(profile) {
  const active = profile.id === activeId;
  return h(
    'button',
    {
      type: 'button',
      class: 'mode' + (active ? ' active' : ''),
      'aria-pressed': String(active),
      dataset: { id: profile.id },
      onclick: () => void choose(profile.id),
    },
    dotFor(profile),
    h('span', { class: 'name' }, profile.name),
    h('span', { class: 'detail' }, describeProfile(profile, config)),
    active ? icon('check') : h('span'),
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

  const start = $('#start');
  start.hidden = config.profiles.length > 0;
  start.replaceChildren(
    h(
      'p',
      null,
      'Add a proxy to send your traffic through it: all of it, or only the sites you pick.',
    ),
    h(
      'div',
      { class: 'site-foot' },
      h(
        'button',
        {
          type: 'button',
          class: 'primary',
          id: 'add-proxy',
          onclick: () => void openOptions('new-proxy'),
        },
        icon('plus'),
        'Add a proxy',
      ),
    ),
  );
}

// ------------------------------------------------------------------ this site

/**
 * What the mode in use does, as the end of a sentence.
 *
 * @param {Profile} mode
 * @returns {string}
 */
function inUse(mode) {
  if (mode.type === 'direct') return 'no proxy is in use';
  if (mode.type === 'system') return "the browser's own settings are in use";
  if (mode.type === 'pac') return `the script ${mode.name} decides for every site`;
  return `${mode.name} is used for every site`;
}

/**
 * Where the tab's site goes right now, and why. The answer comes from
 * routeOf(), which follows what the browser does, skip lists included.
 *
 * @param {URL} url
 * @returns {{ to: Profile, why: string, rule: Rule | null }}
 */
function routeNow(url) {
  const mode = findProfile(config, activeId) ?? SYSTEM_PROFILE;
  const route = routeOf(config, mode, url.href);
  if (!route) return { to: mode, why: '', rule: null };
  const rule = route.rule >= 0 ? config.rules[route.rule] : null;
  const { to } = route;
  if (route.skipped === 'own') return { to, why: 'an address of this device', rule };
  if (route.skipped === 'list') return { to, why: `on ${route.past?.name}'s skip list`, rule };
  if (rule) {
    const own = rule === ruleAbout(config, scope);
    const number = `rule ${route.rule + 1}: ${rule.pattern}`;
    return { to, why: own ? number : `decided by ${number}`, rule };
  }
  if (mode.type === 'auto') return { to, why: 'no rule matches', rule };
  if (mode.type === 'direct') return { to, why: 'no proxy is in use', rule };
  if (mode.type === 'system') return { to, why: 'the browser decides', rule };
  if (mode.type === 'pac') return { to, why: 'the script decides', rule };
  return { to, why: 'used for every site', rule };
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
  const before = routeNow(url).to.id;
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
  // Outside Auto mode a rule changes nothing yet, and there is nothing to load again.
  if (routeNow(url).to.id !== before) rerouted = true;
  render();
  await write({ config: fresh });
}

/**
 * @param {string} label
 * @param {string | null} target
 * @param {string | null} chosen
 * @param {Profile} [profile]
 */
function chip(label, target, chosen, profile) {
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
    profile && dotFor(profile),
    label,
  );
}

/**
 * The choice of where `scope` goes in Auto mode: one button each while they
 * fit on two lines, a list beyond that.
 *
 * @param {string | null} chosen
 */
function choices(chosen) {
  const targets = ruleTargets(config);
  const label = `Where ${scope} goes in Auto mode`;
  if (targets.length > 5) {
    return h(
      'select',
      {
        id: 'choice',
        value: chosen ?? '',
        'aria-label': label,
        onchange: (event) => void setRoute(event.currentTarget.value || null),
      },
      h('option', { value: '' }, 'None'),
      targets.map((item) =>
        h('option', { value: item.id }, item.type === 'direct' ? 'Direct (no proxy)' : item.name),
      ),
    );
  }
  return h(
    'div',
    { class: 'chips', id: 'choices', role: 'group', 'aria-label': label },
    chip('None', null, chosen),
    targets.map((item) => chip(item.name, item.id, chosen, item)),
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
  // A rule that is switched off decides nothing: the site has no rule then.
  const own = ruleAbout(config, scope);
  const chosen = own?.enabled ? own.target : null;
  const mode = findProfile(config, activeId) ?? SYSTEM_PROFILE;
  const inAuto = mode.type === 'auto';
  const shown = now.rule;

  const where =
    scopes.length > 1
      ? h(
          'select',
          {
            id: 'scope',
            value: scope,
            'aria-label': 'Site the rule is about',
            onchange: (event) => {
              scope = event.currentTarget.value;
              render();
            },
          },
          scopes.map((item) => h('option', { value: item }, item)),
        )
      : h('span', { class: 'scope' }, scope);

  // Outside Auto mode a rule changes nothing yet: say so before and after the click.
  let note = '';
  let after = '';
  if (!inAuto && chosen === null) {
    note = `A rule takes effect in Auto mode. Now ${inUse(mode)}.`;
  } else if (!inAuto) {
    const to = findProfile(config, chosen ?? '') ?? DIRECT_PROFILE;
    const goes = to.type === 'direct' ? 'goes Direct' : `goes through ${to.name}`;
    note = `${scope} has a rule, but Auto is not in use: ${inUse(mode)}.`;
    after = `Then ${scope} ${goes}, and the other sites go where the Auto rules say.`;
  }

  const foot = flatten([
    after &&
      h(
        'button',
        {
          type: 'button',
          id: 'use-auto',
          title: after,
          onclick: () => void choose(AUTO_PROFILE.id),
        },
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
        icon('reload'),
        'Reload this tab',
      ),
    config.rules.length > 0 &&
      h(
        'button',
        {
          type: 'button',
          class: 'quiet small',
          id: 'edit-rules',
          onclick: () => void openOptions('rules'),
        },
        'Auto rules',
      ),
  ]);

  const parts = [
    h(
      'div',
      { class: 'site-head' },
      h('h2', { class: 'label' }, 'This site'),
      h('span', { class: 'host' }, url.hostname),
    ),
    h(
      'div',
      { class: 'route', id: 'route' },
      dotFor(now.to),
      h('span', { class: 'to' }, now.to.name),
      h('span', { class: 'why' }, now.why),
      shown &&
        h(
          'button',
          {
            type: 'button',
            class: 'link',
            id: 'show-rule',
            onclick: () => void openOptions(`rule:${shown.id}`),
          },
          'Show rule',
        ),
    ),
    config.profiles.length > 0 && [
      h('div', { class: 'chooser' }, h('h2', { class: 'label' }, 'Rule for'), where),
      choices(chosen),
      note && h('p', { class: 'hint', id: 'rule-note' }, note),
    ],
    foot.length > 0 && h('div', { class: 'site-foot' }, foot),
  ];
  box.replaceChildren(...flatten(parts));
}

// ------------------------------------------------------------------- warnings

/**
 * A proxy error in words, with the browser's own code after it. The code is
 * all the service worker keeps of an error: the browser's longer description
 * can quote an address, when a script fails on one.
 *
 * @param {string} error  Such as "net::ERR_PROXY_CONNECTION_FAILED".
 * @returns {string}
 */
function proxyErrorText(error) {
  const code = error.replace(/^net::/, '').slice(0, 60);
  if (/PROXY_CONNECTION_FAILED|SOCKS_CONNECTION/.test(code)) {
    const what = 'The browser could not connect to the proxy.';
    return `${what} Sites sent through it will not load. (${code})`;
  }
  if (/TUNNEL_CONNECTION_FAILED/.test(code)) {
    return `The proxy refused to open a connection to a site. (${code})`;
  }
  if (/PROXY_AUTH|PROXY_CERTIFICATE/.test(code)) {
    return `The proxy did not accept the browser. (${code})`;
  }
  if (/PAC_|MANDATORY_PROXY/.test(code)) {
    return `The PAC script could not be used. (${code})`;
  }
  return `The proxy reported a problem. (${code})`;
}

async function renderWarnings() {
  const messages = unsaved ? [unsaved] : [];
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
    messages.push(`This mode is not in use: ${applyError}`);
  }
  if (typeof proxyError === 'object' && proxyError !== null) {
    const { at, error } = /** @type {Record<string, unknown>} */ (proxyError);
    if (typeof at === 'number' && Date.now() - at < 60_000) {
      messages.push(proxyErrorText(String(error)));
    }
  }

  const box = $('#warning');
  /** @param {string} message */
  const line = (message) => h('div', { class: 'line' }, icon('warning'), h('p', null, message));
  box.replaceChildren(...messages.map(line));
  box.hidden = messages.length === 0;
}

// --------------------------------------------------------------------- wiring

/**
 * How to find again the control that has the keyboard focus, after the
 * popup has been drawn anew.
 *
 * @returns {string}  A selector, or '' when nothing worth keeping has focus.
 */
function focusPath() {
  const el = document.activeElement;
  if (!(el instanceof HTMLElement)) return '';
  if (el.id) return `#${CSS.escape(el.id)}`;
  const { id, target } = el.dataset;
  if (id) return `.mode[data-id="${CSS.escape(id)}"]`;
  if (target !== undefined) return `.chip[data-target="${CSS.escape(target)}"]`;
  return '';
}

function render() {
  // Drawing replaces the buttons, and the focus would be lost with them.
  const path = focusPath();
  renderModes();
  renderSite();
  // A button that is gone ("Switch to Auto", once in Auto) hands it to the mode in use.
  const found = path && (document.querySelector(path) ?? document.querySelector('.mode.active'));
  if (found instanceof HTMLElement) found.focus();
}

async function main() {
  const all = await loadAll();
  config = all.config;
  activeId = all.activeId;
  $('#open-options').append(icon('settings'));
  $('#open-options').addEventListener('click', () => void openOptions(''));
  const about = $('#open-about');
  about.textContent = `LibreProxy ${chrome.runtime.getManifest().version} · Free software`;
  about.addEventListener('click', () => void openOptions('about'));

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
