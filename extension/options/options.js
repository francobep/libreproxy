// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 The LibreProxy authors
//
// Options page. Edits go into a draft; nothing reaches storage (and so the
// browser's proxy settings) until "Save changes" passes validation.

import { $, errorText, flatten, h, readTextFile, saveFile } from '../lib/dom.js';
import {
  COLORS,
  DEFAULT_PORTS,
  MAX_BACKUP_BYTES,
  PAC_INTERVALS,
  RULE_KINDS,
  SCHEMES,
  allProfiles,
  blankServer,
  createProfile,
  createRule,
  findProfile,
  isInsecurePacUrl,
  isObject,
  isSwitchTarget,
  normalizeConfig,
  normalizeLines,
  pacScriptFor,
  validateConfig,
} from '../lib/model.js';
import { resolveSwitch } from '../lib/pac.js';
import { loadAll } from '../lib/store.js';

/**
 * @typedef {import('../lib/dom.js').Children} Children
 * @typedef {import('../lib/model.js').Config} Config
 * @typedef {import('../lib/model.js').PacCache} PacCache
 * @typedef {import('../lib/model.js').PacEntry} PacEntry
 * @typedef {import('../lib/model.js').Problem} Problem
 * @typedef {import('../lib/model.js').Rule} Rule
 * @typedef {import('../lib/model.js').RuleKind} RuleKind
 * @typedef {import('../lib/model.js').Scheme} Scheme
 * @typedef {import('../lib/model.js').Server} Server
 * @typedef {import('../lib/model.js').UserProfile} UserProfile
 * @typedef {import('../lib/model.js').UserProfileType} UserProfileType
 * @typedef {import('../lib/model.js').FixedProfile} FixedProfile
 * @typedef {import('../lib/model.js').PacProfile} PacProfile
 * @typedef {import('../lib/model.js').SwitchProfile} SwitchProfile
 */

/** @type {readonly UserProfileType[]} */
const PROFILE_TYPES = ['fixed', 'switch', 'pac'];
/** @type {Readonly<Record<UserProfileType, string>>} */
const TYPE_LABELS = { fixed: 'Proxy server', pac: 'PAC script', switch: 'Auto switch' };
/** @type {Readonly<Record<Scheme, string>>} */
const SCHEME_LABELS = { http: 'HTTP', https: 'HTTPS', socks4: 'SOCKS4', socks5: 'SOCKS5' };
/** @type {Readonly<Record<RuleKind, string>>} */
const KIND_LABELS = { host: 'Host wildcard', url: 'URL wildcard', regex: 'URL regex' };
/** @type {Readonly<Record<RuleKind, string>>} */
const KIND_PLACEHOLDERS = {
  host: '*.example.com',
  url: 'http://example.com/api/*',
  regex: '^https?://(dev|qa)\\.example\\.com/',
};
/** @type {Readonly<Record<number, string>>} */
const INTERVAL_LABELS = {
  0: 'Only when I ask',
  15: 'Every 15 minutes',
  60: 'Every hour',
  180: 'Every 3 hours',
  720: 'Every 12 hours',
  1440: 'Every day',
};

let draft = normalizeConfig(null);
let savedJson = JSON.stringify(draft); // what we last read from or wrote to storage
let activeId = 'system';
/** @type {PacCache} */
let pacCache = {};
/** @type {string | null} */
let selectedId = null;
let dirty = false;
let stale = false; // storage changed elsewhere while we had unsaved edits
/** @type {(() => void)[]} */
let afterTouch = []; // refreshers owned by the open editor (PAC status, rule tester)

// ------------------------------------------------------------------- state

async function reload() {
  const all = await loadAll();
  draft = all.config;
  savedJson = JSON.stringify(draft);
  activeId = all.activeId;
  pacCache = all.pacCache;
  dirty = false;
  stale = false;
  if (!draft.profiles.some((profile) => profile.id === selectedId)) {
    selectedId = draft.profiles[0]?.id ?? null;
  }
  showProblems([]);
  render();
}

function touch() {
  dirty = true;
  renderSidebar();
  renderBars();
  for (const refresh of afterTouch) refresh();
}

async function save() {
  const problems = validateConfig(draft);
  showProblems(problems);
  if (problems.length) return;

  const config = normalizeConfig(draft);
  /** @type {{ config: Config, activeId?: string }} */
  const update = { config };
  // The active profile was deleted: hand the proxy settings back.
  if (!findProfile(config, activeId)) update.activeId = 'system';
  draft = config;
  savedJson = JSON.stringify(config);
  dirty = false;
  stale = false;
  await chrome.storage.local.set(update);
  render();
}

/** @param {Problem[]} problems */
function showProblems(problems) {
  $('#problems').replaceChildren(...problems.map((problem) => h('li', null, problem.message)));
}

/** @param {string} message */
function showMessage(message) {
  const box = $('#message');
  box.textContent = message;
  box.hidden = !message;
}

/**
 * @param {{ [key: string]: chrome.storage.StorageChange }} changes
 * @param {string} area
 */
function onStorageChanged(changes, area) {
  if (area !== 'local') return;
  if (changes.activeId || changes.pacCache) {
    // Re-read rather than trust the event payload: loadAll() normalises.
    void loadAll().then((all) => {
      activeId = all.activeId;
      pacCache = all.pacCache;
      renderSidebar();
      for (const refresh of afterTouch) refresh();
    });
  }
  if (changes.config) {
    const incoming = JSON.stringify(normalizeConfig(changes.config.newValue));
    if (incoming === savedJson) return; // our own write
    if (dirty) {
      stale = true;
      renderBars();
    } else {
      void reload();
    }
  }
}

// ---------------------------------------------------------------- rendering

function render() {
  renderSidebar();
  renderEditor();
  renderBars();
}

function renderBars() {
  $('#save-bar').hidden = !dirty;
  $('#notice').hidden = !stale;
}

function renderSidebar() {
  const items = draft.profiles.map((profile) =>
    h(
      'button',
      {
        type: 'button',
        class: 'profile' + (profile.id === selectedId ? ' selected' : ''),
        dataset: { id: profile.id },
        onclick: () => {
          selectedId = profile.id;
          renderSidebar();
          renderEditor();
        },
      },
      h('span', { class: 'dot', style: { background: profile.color } }),
      h('span', { class: 'profile-name' }, profile.name || 'Unnamed'),
      profile.id === activeId && h('span', { class: 'tag active' }, 'active'),
      h('span', { class: 'profile-type' }, TYPE_LABELS[profile.type]),
    ),
  );
  $('#profile-list').replaceChildren(...items);
}

/**
 * @param {UserProfile} profile
 * @returns {Children[]}
 */
function editorFor(profile) {
  switch (profile.type) {
    case 'fixed':
      return fixedEditor(profile);
    case 'pac':
      return pacEditor(profile);
    case 'switch':
      return switchEditor(profile);
  }
}

function renderEditor() {
  afterTouch = [];
  const root = $('#editor');
  const profile = draft.profiles.find((item) => item.id === selectedId);
  if (!profile) {
    root.replaceChildren(
      h(
        'div',
        { class: 'empty' },
        h('p', null, 'No profiles yet.'),
        h('p', null, 'Create a proxy server profile, then pick it from the toolbar button.'),
      ),
    );
    return;
  }

  root.replaceChildren(
    h(
      'div',
      { class: 'editor-head' },
      h('input', {
        type: 'color',
        class: 'color',
        value: profile.color,
        title: 'Profile colour',
        oninput: (event) => {
          profile.color = event.currentTarget.value;
          touch();
        },
      }),
      h('input', {
        type: 'text',
        class: 'name',
        value: profile.name,
        maxLength: 60,
        placeholder: 'Profile name',
        'aria-label': 'Profile name',
        oninput: (event) => {
          profile.name = event.currentTarget.value;
          touch();
        },
      }),
      h('span', { class: 'tag' }, TYPE_LABELS[profile.type]),
      h(
        'button',
        {
          type: 'button',
          class: 'danger',
          id: 'delete-profile',
          onclick: () => {
            void removeProfile(profile);
          },
        },
        'Delete',
      ),
    ),
    ...flatten(editorFor(profile)),
  );
}

// ---------------------------------------------------------- proxy server editor

/**
 * The cells of one row of the servers grid.
 *
 * @param {string} label
 * @param {Server | null} server  Null for an override that is not set.
 * @param {((scheme: Scheme | null) => void) | null} onOverride  Null for the
 *   default server, which cannot be switched off.
 * @returns {Children[]}
 */
function serverCells(label, server, onOverride) {
  const title = h('div', null, label);
  const choices = [
    onOverride && h('option', { value: '' }, 'Same as default'),
    SCHEMES.map((value) => h('option', { value }, SCHEME_LABELS[value])),
  ];
  /** @param {string} value */
  const toScheme = (value) => SCHEMES.find((scheme) => scheme === value) ?? null;

  if (!server) {
    const picker = h(
      'select',
      {
        value: '',
        'aria-label': `${label}: protocol`,
        onchange: (event) => onOverride?.(toScheme(event.currentTarget.value)),
      },
      choices,
    );
    return [title, picker, h('div', { class: 'same' }, 'Uses the default server.')];
  }

  const port = h('input', {
    type: 'number',
    min: '1',
    max: '65535',
    value: String(server.port),
    'aria-label': `${label}: port`,
    oninput: (event) => {
      const value = event.currentTarget.value.trim();
      // NaN fails validation, which is what a half-typed port should do.
      server.port = /^\d+$/.test(value) ? Number(value) : NaN;
      touch();
    },
  });
  const host = h('input', {
    type: 'text',
    class: 'code',
    value: server.host,
    placeholder: 'proxy.example.com',
    spellcheck: false,
    'aria-label': `${label}: host`,
    oninput: (event) => {
      server.host = event.currentTarget.value;
      touch();
    },
    onchange: (event) => {
      // Accept a pasted "host:port".
      const pasted = /^([^:\s]+):(\d{1,5})$/.exec(event.currentTarget.value.trim());
      if (!pasted) return;
      server.host = pasted[1];
      server.port = Number(pasted[2]);
      host.value = server.host;
      port.value = String(server.port);
      touch();
    },
  });
  const scheme = h(
    'select',
    {
      value: server.scheme,
      'aria-label': `${label}: protocol`,
      onchange: (event) => {
        const next = toScheme(event.currentTarget.value);
        if (!next) {
          onOverride?.(null);
          return;
        }
        // Follow the protocol's usual port unless the user picked their own.
        if (server.port === DEFAULT_PORTS[server.scheme]) {
          server.port = DEFAULT_PORTS[next];
          port.value = String(server.port);
        }
        server.scheme = next;
        touch();
      },
    },
    choices,
  );
  /**
   * @param {'username' | 'password'} key
   * @param {'text' | 'password'} type
   * @param {string} placeholder
   */
  const credential = (key, type, placeholder) =>
    h('input', {
      type,
      value: server[key],
      placeholder,
      autocomplete: 'off',
      'aria-label': `${label}: ${placeholder.toLowerCase()}`,
      oninput: (event) => {
        server[key] = event.currentTarget.value;
        touch();
      },
    });

  return [
    title,
    scheme,
    host,
    port,
    credential('username', 'text', 'Username'),
    credential('password', 'password', 'Password'),
  ];
}

/**
 * @param {FixedProfile} profile
 * @returns {Children[]}
 */
function fixedEditor(profile) {
  /**
   * @param {'http' | 'https'} key
   * @returns {(scheme: Scheme | null) => void}
   */
  const override = (key) => (scheme) => {
    profile.overrides[key] = scheme ? blankServer(scheme) : null;
    touch();
    renderEditor();
  };
  return [
    h('h2', null, 'Servers'),
    h(
      'div',
      { class: 'servers' },
      ['', 'Protocol', 'Host', 'Port', 'Username', 'Password'].map((label) =>
        h('div', { class: 'head' }, label),
      ),
      serverCells('Default', profile.proxy, null),
      serverCells('http:// sites', profile.overrides.http, override('http')),
      serverCells('https:// sites', profile.overrides.https, override('https')),
    ),
    h(
      'p',
      { class: 'hint' },
      'The browser only sends a username and password to HTTP and HTTPS proxies. SOCKS proxies ' +
        'must work without them. Saved passwords are stored unencrypted on this device.',
    ),
    h('h2', null, 'Bypass list'),
    h('textarea', {
      id: 'bypass',
      class: 'code',
      rows: 7,
      spellcheck: false,
      value: profile.bypass.join('\n'),
      oninput: (event) => {
        profile.bypass = normalizeLines(event.currentTarget.value);
        touch();
      },
    }),
    h(
      'p',
      { class: 'hint' },
      'One entry per line; these hosts are reached without the proxy. Examples: *.example.com, ' +
        '192.168.0.0/16, intranet.example.com:8443, <local> (names without a dot).',
    ),
  ];
}

// ----------------------------------------------------------------- PAC editor

/**
 * @param {PacEntry | undefined} entry
 * @param {string} url
 * @returns {string}
 */
function describeDownload(entry, url) {
  if (!entry || entry.url !== url) return 'Not downloaded yet.';
  /** @param {number} time */
  const when = (time) => new Date(time).toLocaleString();
  if (entry.error && entry.script) {
    return `The last download failed (${entry.error}). Using the copy from ${when(entry.fetchedAt)}.`;
  }
  if (entry.error) return `Download failed: ${entry.error}.`;
  return `Downloaded ${when(entry.fetchedAt)}.`;
}

/**
 * @param {PacProfile} profile
 * @returns {Children[]}
 */
function pacEditor(profile) {
  const status = h('p', { class: 'hint', id: 'pac-status' });
  const insecure = h(
    'div',
    { class: 'notice', id: 'pac-insecure', hidden: true },
    h(
      'p',
      null,
      'This address is not encrypted. Anyone between you and that server can replace the ' +
        'script, and with it decide where your traffic goes. Use an https:// address if you can.',
    ),
  );
  const script = h('textarea', {
    id: 'pac-script',
    class: 'code',
    rows: 18,
    spellcheck: false,
    placeholder: 'function FindProxyForURL(url, host) {\n  return "DIRECT";\n}',
    oninput: (event) => {
      if (profile.url.trim()) return;
      profile.script = event.currentTarget.value;
      touch();
    },
  });
  const download = h(
    'button',
    {
      type: 'button',
      id: 'pac-download',
      onclick: async () => {
        download.disabled = true;
        status.textContent = 'Downloading…';
        await chrome.runtime.sendMessage({ type: 'refresh-pac', id: profile.id });
        pacCache = (await loadAll()).pacCache;
        refresh();
      },
    },
    'Download now',
  );

  function refresh() {
    const url = profile.url.trim();
    script.readOnly = Boolean(url);
    insecure.hidden = !isInsecurePacUrl(url);
    if (url) {
      script.value = pacScriptFor({ ...profile, url }, pacCache) ?? '';
      status.textContent = dirty
        ? 'Save your changes to download the script.'
        : describeDownload(pacCache[profile.id], url);
    } else {
      if (script.value !== profile.script) script.value = profile.script;
      status.textContent = 'No URL set: the script below is used as written.';
    }
    download.disabled = !url || dirty;
  }
  afterTouch.push(refresh);
  refresh();

  return [
    h('h2', null, 'Script source'),
    h(
      'div',
      { class: 'inline' },
      h('input', {
        type: 'url',
        id: 'pac-url',
        class: 'code',
        value: profile.url,
        placeholder: 'https://example.com/proxy.pac (leave empty to paste a script)',
        spellcheck: false,
        'aria-label': 'PAC URL',
        oninput: (event) => {
          profile.url = event.currentTarget.value;
          touch();
        },
      }),
      h(
        'select',
        {
          value: String(profile.updateMinutes),
          'aria-label': 'Update interval',
          onchange: (event) => {
            profile.updateMinutes = Number(event.currentTarget.value);
            touch();
          },
        },
        PAC_INTERVALS.map((minutes) =>
          h('option', { value: String(minutes) }, INTERVAL_LABELS[minutes]),
        ),
      ),
      download,
    ),
    status,
    insecure,
    h(
      'p',
      { class: 'hint' },
      'A PAC script is a program. While this profile is in use, on its own or as the target of ' +
        'an auto switch rule, the script chooses the proxy for your requests and sees the ' +
        'address of each one. Only use scripts from a source you trust.',
    ),
    h('h2', null, 'Script'),
    script,
  ];
}

// --------------------------------------------------------- auto switch editor

/**
 * @param {string} value
 * @param {string} label
 * @param {(id: string) => void} onChange
 */
function targetSelect(value, label, onChange) {
  return h(
    'select',
    {
      value,
      'aria-label': label,
      onchange: (event) => onChange(event.currentTarget.value),
    },
    allProfiles(draft)
      .filter(isSwitchTarget)
      .map((profile) => h('option', { value: profile.id }, profile.name || 'Unnamed')),
  );
}

/**
 * The cells of one row of the rules grid.
 *
 * @param {SwitchProfile} profile
 * @param {Rule} rule
 * @param {number} index
 * @returns {Children[]}
 */
function ruleCells(profile, rule, index) {
  /** @param {number} delta */
  const move = (delta) => () => {
    const to = index + delta;
    if (to < 0 || to >= profile.rules.length) return;
    profile.rules.splice(index, 1);
    profile.rules.splice(to, 0, rule);
    touch();
    renderEditor();
  };
  const pattern = h('input', {
    type: 'text',
    class: 'code',
    value: rule.pattern,
    placeholder: KIND_PLACEHOLDERS[rule.kind],
    spellcheck: false,
    'aria-label': `Rule ${index + 1}: pattern`,
    oninput: (event) => {
      rule.pattern = event.currentTarget.value;
      touch();
    },
  });
  return [
    h('input', {
      type: 'checkbox',
      checked: rule.enabled,
      title: 'Enabled',
      'aria-label': `Rule ${index + 1}: enabled`,
      onchange: (event) => {
        rule.enabled = event.currentTarget.checked;
        touch();
      },
    }),
    h(
      'select',
      {
        value: rule.kind,
        'aria-label': `Rule ${index + 1}: type`,
        onchange: (event) => {
          const chosen = event.currentTarget.value;
          rule.kind = RULE_KINDS.find((kind) => kind === chosen) ?? 'host';
          pattern.placeholder = KIND_PLACEHOLDERS[rule.kind];
          touch();
        },
      },
      RULE_KINDS.map((kind) => h('option', { value: kind }, KIND_LABELS[kind])),
    ),
    pattern,
    targetSelect(rule.target, `Rule ${index + 1}: profile`, (value) => {
      rule.target = value;
      touch();
    }),
    h(
      'div',
      { class: 'rule-buttons' },
      h(
        'button',
        {
          type: 'button',
          class: 'icon',
          title: 'Move up',
          disabled: index === 0,
          onclick: move(-1),
        },
        '↑',
      ),
      h(
        'button',
        {
          type: 'button',
          class: 'icon',
          title: 'Move down',
          disabled: index === profile.rules.length - 1,
          onclick: move(1),
        },
        '↓',
      ),
      h(
        'button',
        {
          type: 'button',
          class: 'icon danger',
          title: 'Remove rule',
          onclick: () => {
            profile.rules.splice(index, 1);
            touch();
            renderEditor();
          },
        },
        '✕',
      ),
    ),
  ];
}

/**
 * @param {SwitchProfile} profile
 * @returns {Children[]}
 */
function switchEditor(profile) {
  const result = h('span', { class: 'test-result', id: 'test-result' });
  const probe = h('input', {
    type: 'url',
    id: 'test-url',
    class: 'code',
    placeholder: 'https://www.example.com/',
    spellcheck: false,
    'aria-label': 'URL to test',
    oninput: runTest,
  });
  function runTest() {
    const value = probe.value.trim();
    if (!value) {
      result.textContent = '';
      return;
    }
    const hit = resolveSwitch(profile, value);
    if (!hit) {
      result.textContent = 'Enter a full URL, starting with http:// or https://.';
      return;
    }
    const name = findProfile(draft, hit.target)?.name ?? 'Direct';
    result.textContent =
      hit.index < 0 ? `No rule matches: ${name} (default)` : `Rule ${hit.index + 1}: ${name}`;
  }
  afterTouch.push(runTest);

  return [
    h('h2', null, 'Rules'),
    h(
      'p',
      { class: 'hint' },
      'Rules are checked from top to bottom; the first one that matches decides.',
    ),
    h(
      'div',
      { class: 'rules', id: 'rules' },
      profile.rules.length > 0 &&
        ['', 'Type', 'Pattern', 'Use profile', ''].map((label) =>
          h('div', { class: 'head' }, label),
        ),
      profile.rules.map((rule, index) => ruleCells(profile, rule, index)),
    ),
    h(
      'div',
      { class: 'rules-foot' },
      h(
        'button',
        {
          type: 'button',
          id: 'add-rule',
          onclick: () => {
            profile.rules.push(createRule(profile.defaultTarget));
            touch();
            renderEditor();
            const inputs = $('#rules').querySelectorAll('input[type="text"]');
            /** @type {HTMLElement | undefined} */ (inputs[inputs.length - 1])?.focus();
          },
        },
        'Add rule',
      ),
    ),
    h(
      'p',
      { class: 'hint' },
      'Host wildcard: *.example.com also matches example.com. URL wildcard and URL regex see ' +
        'the whole address for http:// pages, but only https://host/ for secure pages, because ' +
        'the browser hides the path.',
    ),
    h('h2', null, 'Everything else'),
    h(
      'div',
      { class: 'inline' },
      h('span', null, 'Sites that match no rule use'),
      targetSelect(profile.defaultTarget, 'Default profile', (value) => {
        profile.defaultTarget = value;
        touch();
      }),
    ),
    h('h2', null, 'Try a URL'),
    h('div', { class: 'inline' }, probe, result),
  ];
}

// ------------------------------------------------------------ profile actions

/**
 * @param {string} message
 * @param {string} okLabel
 * @returns {Promise<boolean>}  True when the user confirmed.
 */
function confirmDialog(message, okLabel) {
  const dialog = /** @type {HTMLDialogElement} */ ($('#confirm-dialog'));
  $('#confirm-message').textContent = message;
  $('#confirm-ok').textContent = okLabel;
  dialog.returnValue = '';
  dialog.showModal();
  return new Promise((resolve) => {
    dialog.addEventListener('close', () => resolve(dialog.returnValue === 'ok'), { once: true });
  });
}

/**
 * @param {string} base
 * @returns {string}
 */
function uniqueName(base) {
  const taken = new Set(allProfiles(draft).map((profile) => profile.name.trim().toLowerCase()));
  for (let n = 1; ; n++) {
    const candidate = `${base} ${n}`;
    if (!taken.has(candidate.toLowerCase())) return candidate;
  }
}

/**
 * @param {UserProfileType} type
 * @param {string} name
 */
function addProfile(type, name) {
  const profile = createProfile(
    type,
    name || uniqueName(TYPE_LABELS[type]),
    COLORS[draft.profiles.length % COLORS.length],
  );
  draft.profiles.push(profile);
  selectedId = profile.id;
  dirty = true;
  render();
}

/** @param {UserProfile} profile */
async function removeProfile(profile) {
  /** @type {SwitchProfile[]} */
  const users = [];
  for (const item of draft.profiles) {
    if (item.type !== 'switch') continue;
    const uses =
      item.defaultTarget === profile.id || item.rules.some((rule) => rule.target === profile.id);
    if (uses) users.push(item);
  }
  const names = users.map((item) => `"${item.name}"`).join(', ');
  const consequence = users.length ? ` Rules in ${names} that use it will change to Direct.` : '';
  if (!(await confirmDialog(`Delete "${profile.name}"?${consequence}`, 'Delete'))) return;

  draft.profiles = draft.profiles.filter((item) => item !== profile);
  for (const item of users) {
    for (const rule of item.rules) if (rule.target === profile.id) rule.target = 'direct';
    if (item.defaultTarget === profile.id) item.defaultTarget = 'direct';
  }
  selectedId = draft.profiles[0]?.id ?? null;
  dirty = true;
  render();
}

// ------------------------------------------------------------ import / export

/** The backup file's contents, built from what is saved (not from unsaved edits). */
async function buildBackup() {
  const all = await loadAll();
  return {
    app: 'libreproxy',
    version: all.config.version,
    exportedAt: new Date().toISOString(),
    activeId: all.activeId,
    config: all.config,
  };
}

/**
 * Parses and checks a backup. A backup is untrusted input: everything in it
 * goes through normalizeConfig() and validateConfig() before it is accepted.
 *
 * @param {string} contents
 * @returns {Config}
 * @throws {Error} with a message to show to the user
 */
function readBackup(contents) {
  /** @type {unknown} */
  let data;
  try {
    data = JSON.parse(contents);
  } catch {
    throw new Error('That file is not valid JSON.');
  }
  if (!isObject(data) || data.app !== 'libreproxy' || !isObject(data.config)) {
    throw new Error('That file is not a LibreProxy backup.');
  }
  const config = normalizeConfig(data.config);
  const problems = validateConfig(config);
  if (problems.length) {
    const list = problems.map((problem) => problem.message).join(' ');
    throw new Error(`The backup has problems: ${list}`);
  }
  return config;
}

/** @param {File} file */
async function importBackup(file) {
  let config;
  try {
    config = readBackup(await readTextFile(file, MAX_BACKUP_BYTES));
  } catch (error) {
    showMessage(`Nothing was imported. ${errorText(error)}`);
    return;
  }
  showMessage('');
  const message =
    `Replace your ${draft.profiles.length} profile(s) with the ${config.profiles.length} ` +
    `profile(s) from "${file.name}"? This cannot be undone.`;
  if (!(await confirmDialog(message, 'Replace'))) return;
  // Keep the profile that is active now if the backup still has it, and fall
  // back to "System proxy" otherwise: importing a file never changes where
  // traffic goes behind the user's back.
  const keep = findProfile(config, activeId) ? activeId : 'system';
  await chrome.storage.local.set({ config, activeId: keep });
  await reload();
}

// --------------------------------------------------------------------- wiring

function wire() {
  $('#save').addEventListener('click', () => void save());
  $('#discard').addEventListener('click', () => void reload());
  $('#reload').addEventListener('click', () => void reload());

  const newDialog = /** @type {HTMLDialogElement} */ ($('#new-dialog'));
  const newName = /** @type {HTMLInputElement} */ ($('#new-name'));
  const newType = /** @type {HTMLSelectElement} */ ($('#new-type'));
  $('#new-profile').addEventListener('click', () => {
    newName.value = '';
    newDialog.returnValue = '';
    newDialog.showModal();
    newName.focus();
  });
  newDialog.addEventListener('close', () => {
    if (newDialog.returnValue !== 'ok') return;
    const type = PROFILE_TYPES.find((value) => value === newType.value) ?? 'fixed';
    addProfile(type, newName.value.trim());
  });

  $('#export').addEventListener('click', async () => {
    const backup = await buildBackup();
    const day = backup.exportedAt.slice(0, 10);
    saveFile(`libreproxy-backup-${day}.json`, JSON.stringify(backup, null, 2));
  });
  const fileInput = /** @type {HTMLInputElement} */ ($('#import-file'));
  $('#import').addEventListener('click', () => fileInput.click());
  fileInput.addEventListener('change', async () => {
    const file = fileInput.files?.[0];
    fileInput.value = '';
    if (file) await importBackup(file);
  });

  // Leaving with unsaved edits asks first.
  addEventListener('beforeunload', (event) => {
    if (dirty) event.preventDefault();
  });
  chrome.storage.onChanged.addListener(onStorageChanged);
}

wire();
void reload();
