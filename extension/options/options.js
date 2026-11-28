// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 The LibreProxy authors
//
// Options page: the proxies, the rules of Auto mode and the PAC scripts.
// Edits go into a draft; nothing reaches storage (and so the browser's proxy
// settings) until "Save changes" passes validation.

import { $, errorText, flatten, h, readTextFile, saveFile } from '../lib/dom.js';
import {
  AUTO_PROFILE,
  COLORS,
  DEFAULT_PORTS,
  DIRECT_PROFILE,
  MAX_BACKUP_BYTES,
  RULE_KINDS,
  SCHEMES,
  SYSTEM_PROFILE,
  allProfiles,
  blankServer,
  cleanSite,
  createProfile,
  createRule,
  describeProfile,
  findProfile,
  isObject,
  normalizeConfig,
  normalizeLines,
  parseServerText,
  ruleProblem,
  ruleTargetIds,
  ruleTargets,
  validateConfig,
} from '../lib/model.js';
import { resolveAuto } from '../lib/pac.js';
import { loadAll } from '../lib/store.js';

/**
 * @typedef {import('../lib/dom.js').Children} Children
 * @typedef {import('../lib/model.js').Config} Config
 * @typedef {import('../lib/model.js').Problem} Problem
 * @typedef {import('../lib/model.js').Profile} Profile
 * @typedef {import('../lib/model.js').Rule} Rule
 * @typedef {import('../lib/model.js').RuleKind} RuleKind
 * @typedef {import('../lib/model.js').Scheme} Scheme
 * @typedef {import('../lib/model.js').Server} Server
 * @typedef {import('../lib/model.js').UserProfile} UserProfile
 * @typedef {import('../lib/model.js').UserProfileType} UserProfileType
 * @typedef {import('../lib/model.js').FixedProfile} FixedProfile
 * @typedef {import('../lib/model.js').PacProfile} PacProfile
 */

/** @type {Readonly<Record<Scheme, string>>} */
const SCHEME_LABELS = { http: 'HTTP', https: 'HTTPS', socks4: 'SOCKS4', socks5: 'SOCKS5' };
/** @type {Readonly<Record<RuleKind, string>>} */
const KIND_LABELS = { host: 'Site', url: 'URL wildcard', regex: 'URL regex' };
/** @type {Readonly<Record<RuleKind, string>>} */
const KIND_PLACEHOLDERS = {
  host: 'example.com',
  url: 'http://example.com/api/*',
  regex: '^https?://(dev|qa)\\.example\\.com/',
};
/** The page shown while there is nothing to edit yet. */
const START = 'start';

let draft = normalizeConfig(null);
let savedJson = JSON.stringify(draft); // what we last read from or wrote to storage
/** @type {string} */
let activeId = SYSTEM_PROFILE.id; // the mode in force
// What the main panel shows: the first steps, the rules of Auto mode
// ("auto"), or one proxy or script (its id).
let selected = START;
let dirty = false;
let stale = false; // storage changed elsewhere while we had unsaved edits
let showEmpty = false; // after a refused save, rules with nothing in them are marked too
/** @type {(() => void)[]} */
let afterTouch = []; // refreshers owned by the open editor

// ------------------------------------------------------------------- state

async function reload() {
  const all = await loadAll();
  draft = all.config;
  savedJson = JSON.stringify(draft);
  activeId = all.activeId;
  dirty = false;
  stale = false;
  showEmpty = false;
  const shown = selected === AUTO_PROFILE.id || draft.profiles.some((item) => item.id === selected);
  if (!shown) selected = draft.profiles.length ? AUTO_PROFILE.id : START;
  showProblems([]);
  render();
}

function touch() {
  dirty = true;
  renderNav();
  renderBars();
  for (const refresh of afterTouch) refresh();
}

async function save() {
  const problems = validateConfig(draft);
  showProblems(problems);
  if (problems.length) {
    // Show what needs fixing, starting with the page that is open.
    showEmpty = true;
    if (!problems.some((problem) => problem.where === selected)) selected = problems[0].where;
    render();
    return;
  }

  const config = normalizeConfig(draft);
  /** @type {{ config: Config, activeId?: string }} */
  const update = { config };
  // The proxy that was in use for everything was deleted: hand the proxy
  // settings back to the browser.
  if (!findProfile(config, activeId)) {
    activeId = SYSTEM_PROFILE.id;
    update.activeId = activeId;
  }
  draft = config;
  savedJson = JSON.stringify(config);
  dirty = false;
  stale = false;
  showEmpty = false;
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
 * The popup leaves a note in session storage about what it wants shown.
 */
async function takeIntent() {
  const { intent } = await chrome.storage.session.get('intent');
  if (typeof intent !== 'string') return;
  await chrome.storage.session.set({ intent: null });
  if (intent === 'new-proxy') {
    addProfile('fixed');
  } else if (intent === 'rules') {
    selected = AUTO_PROFILE.id;
    render();
  }
}

/**
 * @param {{ [key: string]: chrome.storage.StorageChange }} changes
 * @param {string} area
 */
function onStorageChanged(changes, area) {
  if (area === 'session') {
    if (typeof changes.intent?.newValue === 'string') void takeIntent();
    return;
  }
  if (area !== 'local') return;
  if (changes.activeId) {
    // Re-read rather than trust the event payload: loadAll() normalises.
    void loadAll().then((all) => {
      activeId = all.activeId;
      renderNav();
      if (!dirty) renderEditor();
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
  renderNav();
  renderEditor();
  renderBars();
}

function renderBars() {
  $('#save-bar').hidden = !dirty;
  $('#notice').hidden = !stale;
}

/**
 * A dot in the colour of a mode; hollow for Direct.
 *
 * @param {Profile} profile
 */
function dotFor(profile) {
  const dot = h('span', { class: 'dot' });
  paintDot(dot, profile);
  return dot;
}

/**
 * @param {HTMLElement} dot
 * @param {Profile} profile
 */
function paintDot(dot, profile) {
  const hollow = profile.type === 'direct';
  dot.className = hollow ? 'dot hollow' : 'dot';
  dot.style.background = hollow ? '' : profile.color;
}

/**
 * @param {string} id  What clicking it shows.
 * @param {HTMLElement} dot
 * @param {string} name
 * @param {string} detail
 */
function navItem(id, dot, name, detail) {
  return h(
    'button',
    {
      type: 'button',
      class: 'nav-item' + (id === selected ? ' selected' : ''),
      dataset: { id },
      onclick: () => {
        selected = id;
        renderNav();
        renderEditor();
      },
    },
    dot,
    h(
      'span',
      { class: 'text' },
      h('span', { class: 'name' }, name),
      h('span', { class: 'detail' }, detail),
    ),
    id === activeId && h('span', { class: 'tag in-use' }, 'in use'),
  );
}

/**
 * @param {string} label
 * @param {string} [id]  Id of the "Add" button, when the group has one.
 * @param {() => void} [onAdd]
 */
function navHead(label, id, onAdd) {
  return h(
    'div',
    { class: 'nav-head' },
    h('span', { class: 'label' }, label),
    onAdd && h('button', { type: 'button', id, onclick: onAdd }, 'Add'),
  );
}

function renderNav() {
  /** @param {UserProfile} profile */
  const item = (profile) =>
    navItem(
      profile.id,
      dotFor(profile),
      profile.name || 'Unnamed',
      describeProfile(profile, draft),
    );
  const proxies = draft.profiles.filter((profile) => profile.type === 'fixed');
  const scripts = draft.profiles.filter((profile) => profile.type === 'pac');
  const parts = [
    !draft.profiles.length &&
      navItem(START, h('span', { class: 'dot hollow' }), 'First steps', 'Three things to do'),
    navHead('Auto mode'),
    navItem(
      AUTO_PROFILE.id,
      dotFor(AUTO_PROFILE),
      'Rules by site',
      describeProfile(AUTO_PROFILE, draft),
    ),
    navHead('Proxies', 'add-proxy', () => addProfile('fixed')),
    proxies.length ? proxies.map(item) : h('p', { class: 'nav-empty' }, 'None yet.'),
    navHead('PAC scripts', 'add-script', () => addProfile('pac')),
    scripts.length
      ? scripts.map(item)
      : h('p', { class: 'nav-empty' }, 'None. Most people need none.'),
  ];
  $('#nav').replaceChildren(...flatten(parts));

  const mode = findProfile(draft, activeId) ?? SYSTEM_PROFILE;
  $('#mode-now').replaceChildren(
    h('span', { class: 'label' }, 'Mode'),
    dotFor(mode),
    h('span', { class: 'name' }, mode.name),
  );
}

function renderEditor() {
  afterTouch = [];
  const profile = draft.profiles.find((item) => item.id === selected);
  /** @type {Children[]} */
  let parts;
  if (profile?.type === 'fixed') parts = proxyEditor(profile);
  else if (profile?.type === 'pac') parts = scriptEditor(profile);
  else if (selected === START) parts = startPage();
  else parts = rulesEditor();
  $('#editor').replaceChildren(...flatten(parts));
}

/**
 * The button that puts a mode in force without going through the toolbar.
 *
 * @param {string} id
 * @param {string} label
 */
function useButton(id, label) {
  if (id === activeId) return h('span', { class: 'tag in-use', id: 'use-mode' }, 'In use');
  return h(
    'button',
    {
      type: 'button',
      id: 'use-mode',
      class: 'primary',
      onclick: async () => {
        // Something that is not saved yet cannot be in use.
        if (dirty) await save();
        if (dirty) return;
        activeId = id;
        await chrome.storage.local.set({ activeId: id });
        render();
      },
    },
    label,
  );
}

// ---------------------------------------------------------------- first steps

/** @returns {Children[]} */
function startPage() {
  return [
    h('div', { class: 'editor-head' }, h('h2', null, 'First steps')),
    h(
      'p',
      { class: 'lead' },
      'LibreProxy decides which proxy your browser uses, if any. Until you choose a mode from ',
      'its toolbar button, nothing about your connection changes.',
    ),
    h(
      'ol',
      { class: 'steps' },
      h(
        'li',
        null,
        h('strong', null, 'Add a proxy'),
        'Its protocol, host and port. You can add as many as you need.',
        h('br'),
        h(
          'button',
          {
            type: 'button',
            class: 'primary',
            id: 'start-add',
            onclick: () => addProfile('fixed'),
          },
          'Add a proxy',
        ),
      ),
      h(
        'li',
        null,
        h('strong', null, 'Use it for everything'),
        'Click the LibreProxy button in the toolbar and pick the proxy. Pick Direct to stop.',
      ),
      h(
        'li',
        null,
        h('strong', null, 'Or only for the sites you choose'),
        'Pick Auto instead. From then on the same button shows the site you are on and lets ',
        'you send it through a proxy with one click. The full list is under "Rules by site".',
      ),
    ),
  ];
}

// ------------------------------------------------------------- shared pieces

/**
 * Colour, name and the two buttons at the top of a proxy or a script.
 *
 * @param {UserProfile} profile
 */
function profileHead(profile) {
  return h(
    'div',
    { class: 'editor-head' },
    h('input', {
      type: 'color',
      class: 'color',
      value: profile.color,
      title: 'Colour',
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
      placeholder: 'Name',
      'aria-label': 'Name',
      oninput: (event) => {
        profile.name = event.currentTarget.value;
        touch();
      },
    }),
    useButton(profile.id, 'Use for everything'),
    h(
      'button',
      {
        type: 'button',
        class: 'danger',
        id: 'delete-profile',
        onclick: () => void removeProfile(profile),
      },
      'Delete',
    ),
  );
}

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
    ruleTargets(draft).map((profile) => h('option', { value: profile.id }, profile.name)),
  );
}

// ---------------------------------------------------------------- proxy editor

/**
 * The cells of one row of the servers grid.
 *
 * @param {string} label
 * @param {Server | null} server  Null for an override that is not set.
 * @param {((scheme: Scheme | null) => void) | null} onOverride  Null for the
 *   main server, which cannot be switched off and needs no title.
 * @returns {Children[]}
 */
function serverCells(label, server, onOverride) {
  const title = onOverride && h('div', null, label);
  const choices = [
    onOverride && h('option', { value: '' }, 'Same server'),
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
    return [title, picker, h('div', { class: 'same' }, 'Uses the server above.')];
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
      // Accept a pasted "host:port" or "socks5://host:port".
      const pasted = parseServerText(event.currentTarget.value);
      if (!pasted) return;
      if (pasted.scheme) {
        if (pasted.port === null) server.port = DEFAULT_PORTS[pasted.scheme];
        server.scheme = pasted.scheme;
        scheme.value = pasted.scheme;
      }
      if (pasted.port !== null) server.port = pasted.port;
      server.host = pasted.host;
      host.value = server.host;
      port.value = String(server.port);
      touch();
    },
  });

  return [title, scheme, host, port];
}

/**
 * @param {FixedProfile} profile
 * @returns {Children[]}
 */
function proxyEditor(profile) {
  /**
   * @param {'http' | 'https'} key
   * @returns {(scheme: Scheme | null) => void}
   */
  const override = (key) => (scheme) => {
    profile.overrides[key] = scheme ? blankServer(scheme) : null;
    touch();
    renderEditor();
  };
  const uses =
    draft.rules.filter((rule) => rule.target === profile.id).length +
    (draft.defaultTarget === profile.id ? 1 : 0);
  const usedBy = uses
    ? `${uses} Auto ${uses === 1 ? 'rule sends' : 'rules send'} sites through this proxy.`
    : 'No Auto rule sends sites through this proxy yet.';

  return [
    profileHead(profile),
    h(
      'div',
      { class: 'panel' },
      h('span', { class: 'label' }, 'Server'),
      h(
        'div',
        { class: 'servers main' },
        ['Protocol', 'Host', 'Port'].map((label) => h('div', { class: 'head' }, label)),
        serverCells('Server', profile.proxy, null),
      ),
      h(
        'p',
        { class: 'hint' },
        'You can paste host:port, or an address such as socks5://127.0.0.1:1080, into Host.',
      ),
      h(
        'p',
        { class: 'hint' },
        'LibreProxy saves no proxy login. If an HTTP or HTTPS proxy asks for one, the browser ',
        'asks you with its own prompt. SOCKS proxies must work without a login.',
      ),
    ),
    h(
      'p',
      { class: 'used-by', id: 'used-by' },
      usedBy,
      ' ',
      h(
        'button',
        {
          type: 'button',
          class: 'link',
          onclick: () => {
            selected = AUTO_PROFILE.id;
            renderNav();
            renderEditor();
          },
        },
        'See the rules',
      ),
    ),
    h('h2', null, 'Sites that skip this proxy'),
    h('textarea', {
      id: 'bypass',
      class: 'code',
      rows: 5,
      spellcheck: false,
      value: profile.bypass.join('\n'),
      'aria-label': 'Sites that skip this proxy',
      oninput: (event) => {
        profile.bypass = normalizeLines(event.currentTarget.value);
        touch();
      },
    }),
    h(
      'p',
      { class: 'hint' },
      'One per line; these are reached without the proxy. Examples: *.example.com, ',
      '192.168.0.0/16, intranet.example.com:8443, <local> (names without a dot).',
    ),
    h(
      'details',
      { id: 'overrides', open: Boolean(profile.overrides.http || profile.overrides.https) },
      h('summary', null, 'A different server for http:// or https:// sites'),
      h(
        'div',
        { class: 'servers' },
        serverCells('http:// sites', profile.overrides.http, override('http')),
        serverCells('https:// sites', profile.overrides.https, override('https')),
      ),
    ),
  ];
}

// --------------------------------------------------------------- script editor

/**
 * @param {PacProfile} profile
 * @returns {Children[]}
 */
function scriptEditor(profile) {
  return [
    profileHead(profile),
    h('h2', null, 'Script'),
    h(
      'p',
      { class: 'hint' },
      'Paste the script here. LibreProxy never downloads one: to use a script published at an ',
      'address, open that address, copy the text and paste it, and do so again when it changes.',
    ),
    h('textarea', {
      id: 'pac-script',
      class: 'code',
      rows: 18,
      spellcheck: false,
      value: profile.script,
      placeholder: 'function FindProxyForURL(url, host) {\n  return "DIRECT";\n}',
      'aria-label': 'PAC script',
      oninput: (event) => {
        profile.script = event.currentTarget.value;
        touch();
      },
    }),
    h(
      'p',
      { class: 'hint' },
      'A PAC script is a program. While it is in use, for everything or as the target of an ',
      'Auto rule, it chooses the proxy for your requests and sees the address of each one. ',
      'Only use scripts from a source you trust.',
    ),
  ];
}

// ---------------------------------------------------------------- rules editor

/**
 * One rule. Registers its row in `rows` so that the editor can mark it.
 *
 * @param {Rule} rule
 * @param {number} index
 * @param {Map<string, { row: HTMLElement, problem: HTMLElement }>} rows
 */
function ruleRow(rule, index, rows) {
  /** @param {number} delta */
  const move = (delta) => () => {
    const to = index + delta;
    if (to < 0 || to >= draft.rules.length) return;
    draft.rules.splice(index, 1);
    draft.rules.splice(to, 0, rule);
    touch();
    renderEditor();
  };
  const problem = h('div', { class: 'problem' });
  const dot = dotFor(findProfile(draft, rule.target) ?? DIRECT_PROFILE);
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
    onchange: () => {
      // Someone pasted an address where a site goes: keep the site.
      const site = rule.kind === 'host' ? cleanSite(rule.pattern) : '';
      if (!site || site === rule.pattern) return;
      rule.pattern = site;
      pattern.value = site;
      touch();
    },
  });
  const row = h(
    'div',
    { class: 'rule' + (rule.enabled ? '' : ' off'), dataset: { id: rule.id } },
    h('input', {
      type: 'checkbox',
      checked: rule.enabled,
      title: 'Enabled',
      'aria-label': `Rule ${index + 1}: enabled`,
      onchange: (event) => {
        rule.enabled = event.currentTarget.checked;
        row.classList.toggle('off', !rule.enabled);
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
    h('span', { class: 'arrow', 'aria-hidden': 'true' }, '→'),
    dot,
    targetSelect(rule.target, `Rule ${index + 1}: goes through`, (value) => {
      rule.target = value;
      paintDot(dot, findProfile(draft, value) ?? DIRECT_PROFILE);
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
          disabled: index === draft.rules.length - 1,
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
            draft.rules.splice(index, 1);
            touch();
            renderEditor();
          },
        },
        '✕',
      ),
    ),
    problem,
  );
  rows.set(rule.id, { row, problem });
  return row;
}

/**
 * The panel that adds one rule per line of pasted sites.
 */
function bulkPanel() {
  const first = draft.profiles[0]?.id ?? DIRECT_PROFILE.id;
  let target = first;
  const status = h('p', { class: 'hint', id: 'bulk-status', role: 'status' });
  const sites = h('textarea', {
    id: 'bulk-sites',
    class: 'code',
    rows: 6,
    spellcheck: false,
    placeholder: 'example.com\nintranet.example.org',
    'aria-label': 'Sites, one per line',
  });
  return h(
    'div',
    { class: 'panel', id: 'bulk', hidden: true },
    sites,
    h(
      'div',
      { class: 'side' },
      h('span', { class: 'label' }, 'Send them through'),
      targetSelect(first, 'Where the new rules go', (value) => {
        target = value;
      }),
      h(
        'button',
        {
          type: 'button',
          class: 'primary',
          id: 'bulk-add',
          onclick: () => {
            // "*.example.com" and "example.com" are the same rule.
            /** @param {string} pattern */
            const bare = (pattern) => cleanSite(pattern).replace(/^\*\./, '');
            const have = new Set(
              draft.rules.filter((rule) => rule.kind === 'host').map((rule) => bare(rule.pattern)),
            );
            let added = 0;
            for (const line of sites.value.split(/[\s,;]+/)) {
              const site = bare(line);
              if (!site || have.has(site)) continue;
              have.add(site);
              draft.rules.push({ ...createRule(target), pattern: site });
              added += 1;
            }
            if (!added) {
              status.textContent = 'Nothing new in there: no site, or sites that have a rule.';
              return;
            }
            touch();
            renderEditor();
          },
        },
        'Add rules',
      ),
      status,
    ),
  );
}

/** @returns {Children[]} */
function rulesEditor() {
  const targets = ruleTargetIds(draft);
  /** @type {Map<string, { row: HTMLElement, problem: HTMLElement }>} */
  const rows = new Map();
  const result = h('span', { class: 'test-result', id: 'test-result' });
  const probe = h('input', {
    type: 'text',
    id: 'test-url',
    class: 'code',
    placeholder: 'www.example.com, or a whole address',
    spellcheck: false,
    'aria-label': 'Address to check',
    oninput: refresh,
  });

  /** Marks the rules that cannot be saved and the one the address above hits. */
  function refresh() {
    for (const rule of draft.rules) {
      const found = rows.get(rule.id);
      if (!found) continue;
      const reason = showEmpty || rule.pattern.trim() ? ruleProblem(rule, targets) : '';
      found.row.classList.toggle('has-problem', Boolean(reason));
      found.row.classList.remove('hit');
      found.problem.textContent = reason && reason.charAt(0).toUpperCase() + reason.slice(1);
    }
    const value = probe.value.trim();
    if (!value) {
      result.replaceChildren();
      return;
    }
    const address = /^[a-z][a-z0-9+.-]*:\/\//i.test(value) ? value : `https://${value}`;
    const hit = resolveAuto(draft, address);
    if (!hit) {
      result.replaceChildren('That is not an address.');
      return;
    }
    const to = findProfile(draft, hit.target) ?? DIRECT_PROFILE;
    const rule = hit.index >= 0 ? draft.rules[hit.index] : null;
    if (rule) rows.get(rule.id)?.row.classList.add('hit');
    const why = rule ? `rule ${hit.index + 1}` : 'no rule matches';
    result.replaceChildren(dotFor(to), to.name, h('span', { class: 'why' }, why));
  }
  afterTouch.push(refresh);

  const restDot = dotFor(findProfile(draft, draft.defaultTarget) ?? DIRECT_PROFILE);
  const bulk = bulkPanel();
  const parts = [
    h(
      'div',
      { class: 'editor-head' },
      h('h2', null, 'Rules by site'),
      useButton(AUTO_PROFILE.id, 'Use Auto mode'),
    ),
    h(
      'p',
      { class: 'lead' },
      'In Auto mode every request is checked against these rules from the top, and the first ',
      'one that matches decides where it goes. You can also add a rule from the toolbar ',
      'button while you are on the site.',
    ),
    !draft.profiles.length &&
      h(
        'div',
        { class: 'notice', id: 'no-proxy' },
        h('p', null, 'There is no proxy to send sites through yet. Add one under "Proxies".'),
      ),
    h(
      'div',
      { class: 'panel' },
      h('span', { class: 'label' }, 'Check an address'),
      h('div', { class: 'tester' }, probe, result),
    ),
    h(
      'div',
      { id: 'rules' },
      h(
        'div',
        { class: 'rule head' },
        ['', 'Type', 'Site or pattern', '', '', 'Goes through', ''].map((label) =>
          h('span', null, label),
        ),
      ),
      draft.rules.map((rule, index) => ruleRow(rule, index, rows)),
      !draft.rules.length &&
        h(
          'p',
          { class: 'callout', id: 'no-rules' },
          'No rules yet. Add one here, or from the toolbar button while you are on a site.',
        ),
      h(
        'div',
        { class: 'rule rest' },
        h('span'),
        h('span', { class: 'what' }, 'Every other site'),
        h('span', { class: 'arrow', 'aria-hidden': 'true' }, '→'),
        restDot,
        targetSelect(draft.defaultTarget, 'Every other site goes through', (value) => {
          draft.defaultTarget = value;
          paintDot(restDot, findProfile(draft, value) ?? DIRECT_PROFILE);
          touch();
        }),
        h('span'),
      ),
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
            draft.rules.push(createRule(draft.profiles[0]?.id ?? DIRECT_PROFILE.id));
            touch();
            renderEditor();
            const inputs = $('#rules').querySelectorAll('input[type="text"]');
            /** @type {HTMLElement | undefined} */ (inputs[inputs.length - 1])?.focus();
          },
        },
        'Add rule',
      ),
      h(
        'button',
        {
          type: 'button',
          id: 'add-several',
          onclick: () => {
            bulk.hidden = !bulk.hidden;
            if (!bulk.hidden) bulk.querySelector('textarea')?.focus();
          },
        },
        'Add several sites',
      ),
    ),
    bulk,
    h(
      'details',
      null,
      h('summary', null, 'How patterns work'),
      h(
        'p',
        { class: 'hint' },
        'Site: example.com covers example.com and everything under it, such as ',
        'www.example.com. A * stands for any text: 192.168.*, *-test.example.com.',
      ),
      h(
        'p',
        { class: 'hint' },
        'URL wildcard: the whole address with * and ?, such as http://example.com/api/*. ',
        'URL regex: a regular expression tested against the address.',
      ),
      h(
        'p',
        { class: 'hint' },
        'For https:// pages the browser shows proxy rules the host only, never the path, so a ',
        'pattern that depends on the path only works for http:// pages.',
      ),
    ),
  ];
  refresh();
  return parts;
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

/** @param {UserProfileType} type */
function addProfile(type) {
  const profile = createProfile(
    type,
    uniqueName(type === 'fixed' ? 'Proxy' : 'Script'),
    COLORS[draft.profiles.length % COLORS.length],
  );
  draft.profiles.push(profile);
  selected = profile.id;
  dirty = true;
  render();
  // Straight to the first thing to fill in.
  const first = type === 'fixed' ? "[aria-label='Server: host']" : '#pac-script';
  /** @type {HTMLElement | null} */ ($('#editor').querySelector(first))?.focus();
}

/** @param {UserProfile} profile */
async function removeProfile(profile) {
  const used =
    draft.defaultTarget === profile.id || draft.rules.some((rule) => rule.target === profile.id);
  const consequence = used ? ' The Auto rules that use it will go Direct.' : '';
  if (!(await confirmDialog(`Delete "${profile.name}"?${consequence}`, 'Delete'))) return;

  draft.profiles = draft.profiles.filter((item) => item !== profile);
  for (const rule of draft.rules) if (rule.target === profile.id) rule.target = DIRECT_PROFILE.id;
  if (draft.defaultTarget === profile.id) draft.defaultTarget = DIRECT_PROFILE.id;
  selected = AUTO_PROFILE.id;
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

/**
 * @param {Config} config
 * @returns {string}  "2 proxies or scripts and 5 rules"
 */
function sizeOf(config) {
  return `${config.profiles.length} proxies or scripts and ${config.rules.length} rules`;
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
    `Replace what you have (${sizeOf(draft)}) with what is in "${file.name}" ` +
    `(${sizeOf(config)})? This cannot be undone.`;
  if (!(await confirmDialog(message, 'Replace'))) return;
  // Keep the mode that is in force if the backup still has it, and fall back
  // to "System" otherwise: importing a file never changes where traffic goes
  // behind the user's back.
  const keep = findProfile(config, activeId) ? activeId : SYSTEM_PROFILE.id;
  await chrome.storage.local.set({ config, activeId: keep });
  await reload();
}

// --------------------------------------------------------------------- wiring

function wire() {
  $('#save').addEventListener('click', () => void save());
  $('#discard').addEventListener('click', () => void reload());
  $('#reload').addEventListener('click', () => void reload());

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

  addEventListener('keydown', (event) => {
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
      event.preventDefault();
      if (dirty) void save();
    }
  });
  // Leaving with unsaved edits asks first.
  addEventListener('beforeunload', (event) => {
    if (dirty) event.preventDefault();
  });
  chrome.storage.onChanged.addListener(onStorageChanged);
}

wire();
void reload().then(takeIntent);
