// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 The LibreProxy authors
//
// Options page: the proxies, the rules of Auto mode, the PAC scripts, and
// "About". Edits go into a draft; nothing reaches storage (and so the
// browser's proxy settings) until "Save changes" passes validation.

import { $, errorText, flatten, h, icon, readTextFile, saveFile } from '../lib/dom.js';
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
import { routeOf } from '../lib/pac.js';
import { loadAll } from '../lib/store.js';
import { aboutPage } from './about.js';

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
/**
 * How the modes that are always there read in a list of choices.
 *
 * @type {Readonly<Record<string, string>>}
 */
const MODE_LABELS = {
  direct: 'Direct (no proxy)',
  auto: 'Auto (by rules)',
  system: 'System (browser settings)',
};
/** What can take the keyboard focus. */
const CAN_FOCUS = ':is(button, input, select, textarea, summary, a):not(:disabled)';
/** The page shown while there is nothing to edit yet. */
const START = 'start';
const ABOUT = 'about';
const VERSION = chrome.runtime.getManifest().version;
/** The width below which options.css puts the list above the page. */
const NARROW = '(max-width: 640px)';
/** Why a mode cannot be put in use while there are unsaved edits. */
const SAVE_FIRST = 'Save your changes first.';

let draft = normalizeConfig(null);
// What storage holds, as text and as settings: what we last read from it or
// wrote to it. The mode in use is looked up here, never in the draft.
let savedJson = JSON.stringify(draft);
let saved = normalizeConfig(null);
/** @type {string} */
let activeId = SYSTEM_PROFILE.id; // the mode in force
// What the main panel shows: the first steps, "About", the rules of Auto
// mode ("auto"), or one proxy or script (its id).
let selected = START;
let dirty = false;
let stale = false; // storage changed elsewhere while we had unsaved edits
let showEmpty = false; // after a refused save, boxes with nothing in them are marked too
let pointAt = ''; // the id of a rule the popup asked to see
/** @type {(() => void)[]} */
let afterTouch = []; // refreshers owned by the open editor
/**
 * The boxes of the open proxy or script that a problem can be about, each
 * with the line under it that says what is wrong. Keyed by Problem.field.
 *
 * @type {Map<string, { box: HTMLInputElement | HTMLTextAreaElement, note: HTMLElement }>}
 */
let fields = new Map();
let statusTimer = 0;

// ------------------------------------------------------------------- state

async function reload() {
  const all = await loadAll();
  draft = all.config;
  remember(draft);
  activeId = all.activeId;
  dirty = false;
  stale = false;
  showEmpty = false;
  const shown =
    selected === AUTO_PROFILE.id ||
    selected === ABOUT ||
    draft.profiles.some((item) => item.id === selected);
  if (!shown) selected = draft.profiles.length ? AUTO_PROFILE.id : START;
  showProblems([]);
  render();
}

/** @param {Config} config  What storage holds now. */
function remember(config) {
  savedJson = JSON.stringify(config);
  saved = normalizeConfig(JSON.parse(savedJson));
}

/**
 * Writes to storage and takes note of what is there now. A write the browser
 * refuses (the settings can be too large for it) changes nothing, and says so.
 *
 * @param {{ config?: Config, activeId?: string }} update
 * @param {string} failed  How the message starts when the write is refused.
 * @returns {Promise<boolean>}  Whether it was written.
 */
async function store(update, failed) {
  const before = { json: savedJson, mode: activeId };
  // Known before the write, so that the change it causes is seen as our own.
  if (update.config) savedJson = JSON.stringify(update.config);
  if (update.activeId) activeId = update.activeId;
  try {
    await chrome.storage.local.set(update);
  } catch (error) {
    savedJson = before.json;
    activeId = before.mode;
    showMessage(`${failed} The browser refused to store it: ${errorText(error)}`);
    return false;
  }
  showMessage('');
  if (update.config) remember(update.config);
  return true;
}

function touch() {
  dirty = true;
  // The list a refused save left on the page follows the edits.
  if (showEmpty) showProblems(validateConfig(draft));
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
  // settings back to the browser, and say so.
  let message = 'Saved.';
  if (!findProfile(config, activeId)) {
    const name = findProfile(saved, activeId)?.name ?? 'The mode';
    message = `${name} was in use and is gone. Mode is now System (the browser's own settings).`;
    update.activeId = SYSTEM_PROFILE.id;
  }
  // Nothing on the page changes until the browser has taken the settings.
  if (!(await store(update, 'Nothing was saved.'))) return;
  draft = config;
  dirty = false;
  stale = false;
  showEmpty = false;
  render();
  say(message);
}

/** @param {Problem[]} problems */
function showProblems(problems) {
  $('#problems').replaceChildren(...problems.map((problem) => h('li', null, problem.message)));
}

/**
 * Something that went wrong and stays on the page until the next attempt.
 *
 * @param {string} message
 */
function showMessage(message) {
  const box = $('#message');
  box.replaceChildren(...(message ? [icon('warning'), h('p', null, message)] : []));
  box.hidden = !message;
}

/**
 * What just happened, in one line that goes away by itself. It is put into
 * a region that screen readers read out.
 *
 * @param {string} message
 */
function say(message) {
  const box = $('#status');
  box.replaceChildren(h('div', { class: 'toast' }, icon('check'), message));
  clearTimeout(statusTimer);
  statusTimer = setTimeout(() => box.replaceChildren(), 7000);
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
  } else if (intent === 'rules' || intent.startsWith('rule:')) {
    selected = AUTO_PROFILE.id;
    pointAt = intent.startsWith('rule:') ? intent.slice(5) : '';
    render();
  } else if (intent === 'about') {
    selected = ABOUT;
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
      if (all.activeId === activeId) return; // our own write
      activeId = all.activeId;
      const path = focusPath();
      renderNav();
      // Unsaved edits stay as they are; what says which mode is in use follows.
      if (dirty) for (const refresh of afterTouch) refresh();
      else renderEditor();
      focusOn(path);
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

/**
 * How to find again the control that has the keyboard focus, once the page
 * has been drawn anew: drawing replaces the controls, and the focus would
 * be lost with them.
 *
 * @returns {string}  A selector, or '' when nothing worth keeping has focus.
 */
function focusPath() {
  const el = document.activeElement;
  if (!(el instanceof HTMLElement) || el === document.body) return '';
  if (el.id) return `#${CSS.escape(el.id)}`;
  const { act, id } = el.dataset;
  const row = el.closest('.rule[data-id]');
  if (act && row instanceof HTMLElement) {
    return `.rule[data-id="${CSS.escape(row.dataset.id ?? '')}"] [data-act="${act}"]`;
  }
  if (id) return `.sidebar [data-id="${CSS.escape(id)}"]`;
  const label = el.getAttribute('aria-label');
  if (label) return `#editor [aria-label="${CSS.escape(label)}"]`;
  // Something of the page that cannot be found again: render() then falls
  // back to the entry of the page that is open.
  return el.closest('main') ? '#gone' : '';
}

/**
 * @param {string} path  From focusPath().
 * @returns {boolean}  Whether something took the focus.
 */
function focusOn(path) {
  const el = path ? document.querySelector(path) : null;
  // A hidden control (a button of the save bar once it is put away) cannot take it.
  if (!(el instanceof HTMLElement) || !el.matches(CAN_FOCUS) || !el.checkVisibility()) return false;
  el.focus();
  return true;
}

function render() {
  const path = focusPath();
  renderNav();
  renderEditor();
  renderBars();
  // A control that is gone (a button of the save bar, a deleted row) hands
  // the focus to the entry of the page that is open.
  if (path && !focusOn(path)) focusOn('.sidebar [aria-current]');
}

function renderBars() {
  $('#save-bar').hidden = !dirty;
  $('#notice').hidden = !stale;
}

/**
 * A dot in the colour of a mode; a ring for Direct.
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

/** @param {string} id  What the main panel should show. */
function show(id) {
  const other = id !== selected;
  selected = id;
  render();
  // Another page starts at its top, wherever the last one was left.
  if (other) scrollTo(0, 0);
  // In a narrow window the list is above the page it opens: bring the page up.
  if (matchMedia(NARROW).matches) $('#editor').scrollIntoView({ block: 'start' });
}

/**
 * @param {string} id  What clicking it shows.
 * @param {Node} mark  A dot or an icon.
 * @param {string} name
 * @param {string} detail
 */
function navItem(id, mark, name, detail) {
  return h(
    'button',
    {
      type: 'button',
      class: 'nav-item',
      'aria-current': id === selected ? 'page' : undefined,
      dataset: { id },
      onclick: () => show(id),
    },
    mark,
    h(
      'span',
      { class: 'text' },
      h('span', { class: 'name' }, name),
      h('span', { class: 'detail' }, detail),
    ),
    id === activeId && h('span', { class: 'tag accent' }, 'in use'),
  );
}

/**
 * @param {string} label
 * @param {string} [id]  Id of the "Add" button, when the group has one.
 * @param {string} [what]  What it adds, for a screen reader.
 * @param {() => void} [onAdd]
 */
function navHead(label, id, what, onAdd) {
  return h(
    'div',
    { class: 'nav-head' },
    h('h2', { class: 'label' }, label),
    onAdd &&
      h(
        'button',
        { type: 'button', class: 'small', id, 'aria-label': what, onclick: onAdd },
        icon('plus'),
        'Add',
      ),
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
  const list = [
    !draft.profiles.length && navItem(START, icon('arrowRight'), 'First steps', 'Two things to do'),
    navHead('Auto mode'),
    navItem(
      AUTO_PROFILE.id,
      dotFor(AUTO_PROFILE),
      'Auto rules',
      describeProfile(AUTO_PROFILE, draft),
    ),
    navHead('Proxies', 'add-proxy', 'Add a proxy', () => addProfile('fixed')),
    proxies.length ? proxies.map(item) : h('p', { class: 'nav-empty' }, 'None yet.'),
    navHead('PAC scripts', 'add-script', 'Add a PAC script', () => addProfile('pac')),
    scripts.length
      ? scripts.map(item)
      : h('p', { class: 'nav-empty' }, 'None. Most people need none.'),
  ];
  $('#nav').replaceChildren(...flatten(list));
  $('#about-nav').replaceChildren(
    navItem(ABOUT, icon('about'), 'About', 'What it can and cannot do'),
  );

  // The mode in use is what is saved, whatever the draft says. A proxy that
  // was deleted here stays in use until the deletion is saved.
  const mode = findProfile(saved, activeId) ?? SYSTEM_PROFILE;
  /** @param {Profile} to */
  const stop = (to) =>
    h(
      'button',
      {
        type: 'button',
        class: 'small',
        id: `mode-${to.id}`,
        title: MODE_LABELS[to.id],
        'aria-pressed': String(mode.id === to.id),
        onclick: () => void useMode(to.id),
      },
      to.name,
    );
  const parts = [
    h('h2', { class: 'label' }, 'Mode in use'),
    h('p', { class: 'mode-name', id: 'mode-name' }, dotFor(mode), mode.name || 'Unnamed'),
    !findProfile(draft, mode.id) &&
      h('p', { class: 'hint', id: 'mode-gone' }, 'Deleted here, and in use until you save.'),
    h(
      'div',
      { class: 'mode-stop', role: 'group', 'aria-label': 'Use no proxy' },
      stop(DIRECT_PROFILE),
      stop(SYSTEM_PROFILE),
    ),
  ];
  $('#mode-now').replaceChildren(...flatten(parts));
}

function renderEditor() {
  afterTouch = [];
  fields = new Map();
  const profile = draft.profiles.find((item) => item.id === selected);
  /** @type {Children[]} */
  let parts;
  if (profile?.type === 'fixed') parts = proxyEditor(profile);
  else if (profile?.type === 'pac') parts = scriptEditor(profile);
  else if (selected === START) parts = startPage();
  else if (selected === ABOUT) parts = aboutPage(aboutMark(), VERSION);
  else parts = rulesEditor();
  $('#editor').replaceChildren(...flatten(parts));
  if (fields.size) {
    markFields();
    afterTouch.push(markFields);
  }
}

/**
 * The project's mark for "About". The page's own HTML holds the picture;
 * h() does not load images.
 */
function aboutMark() {
  const mark = /** @type {HTMLImageElement} */ ($('#about-mark').cloneNode());
  mark.id = '';
  mark.hidden = false;
  return mark;
}

/**
 * Shows, at each box of the open proxy or script, what keeps it from being
 * saved. An empty box is left alone until a save was refused: nobody needs
 * to be told that a form they have just opened is not filled in.
 */
function markFields() {
  const problems = validateConfig(draft).filter((problem) => problem.where === selected);
  for (const [key, { box, note }] of fields) {
    const found = problems.find((problem) => problem.field === key);
    const shown = found && (showEmpty || box.value.trim() !== '') ? found.detail : '';
    box.setAttribute('aria-invalid', String(Boolean(shown)));
    note.textContent = shown;
    note.hidden = !shown;
  }
}

/**
 * Registers a box with markFields() and returns the line that goes under it.
 *
 * @param {string} key  A Problem.field.
 * @param {HTMLInputElement | HTMLTextAreaElement} box
 * @returns {HTMLElement}
 */
function problemLine(key, box) {
  const note = h('p', { class: 'problem', id: `problem-${key.replace('.', '-')}`, hidden: true });
  box.setAttribute('aria-describedby', note.id);
  fields.set(key, { box, note });
  return note;
}

// ------------------------------------------------------------- mode in use

/**
 * @param {Profile} mode
 * @returns {string}  What having put it in use means, as a sentence.
 */
function nowInUse(mode) {
  if (mode.type === 'direct') return 'Direct is now in use: no proxy.';
  if (mode.type === 'system') return "System is now in use: the browser's own settings decide.";
  if (mode.type === 'auto') return 'Auto is now in use: each site goes where the rules say.';
  if (mode.type === 'pac') return `The script ${mode.name} now decides for every site.`;
  return `${mode.name} is now used for every site.`;
}

/**
 * Puts a mode in use without going through the toolbar. It writes the mode
 * and nothing else: unsaved edits are never saved along the way, so a proxy
 * or rules that are not saved yet cannot be put in use. Stopping always can.
 *
 * @param {string} id
 */
async function useMode(id) {
  const stops = id === DIRECT_PROFILE.id || id === SYSTEM_PROFILE.id;
  if (dirty && !stops) return;
  // The button that was pressed turns into the other one of the pair.
  const from = document.activeElement?.id ?? '';
  if (!(await store({ activeId: id }, 'The mode was not changed.'))) return;
  render();
  if (from === 'use-mode') focusOn('#stop-mode');
  if (from === 'stop-mode') focusOn('#use-mode');
  say(nowInUse(findProfile(saved, id) ?? SYSTEM_PROFILE));
}

/**
 * What says whether a mode is in use, and puts it in use or stops it.
 *
 * @param {string} id
 * @param {string} label
 * @returns {Children[]}
 */
function useControl(id, label) {
  if (id === activeId) {
    return [
      h('span', { class: 'tag accent', id: 'use-mode' }, icon('check'), 'In use'),
      h(
        'button',
        { type: 'button', id: 'stop-mode', onclick: () => void useMode(DIRECT_PROFILE.id) },
        'Stop (go Direct)',
      ),
    ];
  }
  return [
    dirty && h('span', { class: 'hint', id: 'use-hint' }, SAVE_FIRST),
    h(
      'button',
      {
        type: 'button',
        id: 'use-mode',
        disabled: dirty,
        'aria-describedby': dirty ? 'use-hint' : undefined,
        onclick: () => void useMode(id),
      },
      label,
    ),
  ];
}

/**
 * The same, in a place of its own that follows the edits and the mode.
 *
 * @param {string} id
 * @param {string} label
 */
function useSlot(id, label) {
  const slot = h('span', { class: 'use-slot' });
  const fill = () => slot.replaceChildren(...flatten(useControl(id, label)));
  fill();
  afterTouch.push(fill);
  return slot;
}

// ---------------------------------------------------------------- first steps

/** @returns {Children[]} */
function startPage() {
  return [
    h('div', { class: 'editor-head' }, h('h1', null, 'First steps')),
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
        h('h2', null, 'Add a proxy'),
        h('p', null, 'Its protocol, host and port. You can add as many as you need.'),
        h(
          'button',
          {
            type: 'button',
            class: 'primary',
            id: 'start-add',
            onclick: () => addProfile('fixed'),
          },
          icon('plus'),
          'Add a proxy',
        ),
      ),
      h(
        'li',
        null,
        h('h2', null, 'Choose where to use it'),
        h('p', null, 'Click the LibreProxy button in the toolbar and pick a mode. Either:'),
        h(
          'div',
          { class: 'ways' },
          h(
            'div',
            { class: 'card' },
            h('h3', null, 'For every site'),
            h('p', null, 'Pick the proxy. Pick Direct to stop.'),
          ),
          h(
            'div',
            { class: 'card' },
            h('h3', null, 'Only for some sites'),
            h(
              'p',
              null,
              'Pick Auto. The same button then shows the site you are on and sends it through ',
              'a proxy with one click. The whole list is under "Auto rules".',
            ),
          ),
        ),
      ),
    ),
  ];
}

// ------------------------------------------------------------- shared pieces

/**
 * What a proxy or a script starts with: what it is, its colour and name, and
 * the buttons that use or delete it.
 *
 * @param {UserProfile} profile
 * @param {Children} use  What says whether it is in use, and changes that.
 * @returns {Children[]}
 */
function profileHead(profile, use) {
  const name = h('input', {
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
  });
  return [
    h('h1', { class: 'label' }, profile.type === 'fixed' ? 'Proxy' : 'PAC script'),
    h(
      'div',
      { class: 'editor-head' },
      h('input', {
        type: 'color',
        class: 'color',
        value: profile.color,
        title: 'Colour',
        'aria-label': 'Colour',
        oninput: (event) => {
          profile.color = event.currentTarget.value;
          touch();
        },
      }),
      name,
      use,
      h(
        'button',
        {
          type: 'button',
          class: 'danger',
          id: 'delete-profile',
          onclick: () => void removeProfile(profile),
        },
        icon('trash'),
        'Delete',
      ),
    ),
    problemLine('name', name),
  ];
}

/**
 * @param {string} value
 * @param {string} label
 * @param {(id: string) => void} onChange
 * @param {string} [act]  Which control of its row this is.
 */
function targetSelect(value, label, onChange, act = 'target') {
  return h(
    'select',
    {
      value,
      'aria-label': label,
      dataset: { act },
      onchange: (event) => onChange(event.currentTarget.value),
    },
    ruleTargets(draft).map((profile) =>
      h('option', { value: profile.id }, MODE_LABELS[profile.id] ?? profile.name),
    ),
  );
}

// ---------------------------------------------------------------- proxy editor

/**
 * The cells of one row of the servers grid.
 *
 * @param {'server' | 'http' | 'https'} which  The main server, or the one for
 *   http:// or https:// sites.
 * @param {Server | null} server  Null for an override that is not set.
 * @param {((scheme: Scheme | null) => void) | null} onOverride  Null for the
 *   main server, which cannot be switched off and needs no title.
 * @returns {Children[]}
 */
function serverCells(which, server, onOverride) {
  const label = which === 'server' ? 'Server' : `${which}:// sites`;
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
  const notes = h(
    'div',
    { class: 'notes' },
    problemLine(`${which}.host`, host),
    problemLine(`${which}.port`, port),
  );

  return [title, scheme, host, port, notes];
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
    /** @type {HTMLDetailsElement} */ ($('#overrides')).open = true;
    focusOn(`#editor [aria-label="${key}:// sites: protocol"]`);
  };
  const showRules = () => show(AUTO_PROFILE.id);

  // Who uses this proxy. It follows the edits. A proxy that is saved and that
  // nothing uses yet gets the two ways to use it side by side, in place of
  // the button at the top.
  const usage = h('div', { id: 'used-by' });
  const slot = h('span', { class: 'use-slot' });
  const fillUsage = () => {
    const uses =
      draft.rules.filter((rule) => rule.target === profile.id).length +
      (draft.defaultTarget === profile.id ? 1 : 0);
    const idle = profile.id !== activeId && !uses && !dirty;
    slot.replaceChildren(...flatten(idle ? [] : useControl(profile.id, 'Use for every site')));
    if (profile.id === activeId) {
      usage.replaceChildren(
        h('p', { class: 'hint' }, 'Every site goes through this proxy, except the ones below.'),
      );
    } else if (uses) {
      usage.replaceChildren(
        h(
          'p',
          { class: 'hint' },
          `${uses} Auto ${uses === 1 ? 'rule sends' : 'rules send'} sites through this proxy. `,
          h(
            'button',
            { type: 'button', class: 'link', id: 'show-rules', onclick: showRules },
            'Show the Auto rules',
          ),
        ),
      );
    } else if (!idle) {
      usage.replaceChildren();
    } else {
      usage.replaceChildren(
        h(
          'div',
          { class: 'notice info next' },
          icon('about'),
          h('p', null, 'This proxy is not in use yet.'),
          h(
            'button',
            {
              type: 'button',
              class: 'primary',
              id: 'use-mode',
              onclick: () => void useMode(profile.id),
            },
            'Use for every site',
          ),
          h(
            'button',
            {
              type: 'button',
              id: 'use-some',
              title: 'Adds an Auto rule that sends a site through this proxy',
              onclick: () => {
                selected = AUTO_PROFILE.id;
                addRule(profile.id);
              },
            },
            'Use for some sites',
          ),
        ),
      );
    }
  };
  fillUsage();
  afterTouch.push(fillUsage);

  return [
    profileHead(profile, slot),
    h('h2', null, 'Server'),
    h(
      'div',
      { class: 'panel' },
      h(
        'div',
        { class: 'servers main' },
        ['Protocol', 'Host', 'Port'].map((label) => h('div', { class: 'head' }, label)),
        serverCells('server', profile.proxy, null),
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
    usage,
    h('h2', null, 'Sites that skip this proxy (bypass list)'),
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
      '192.168.0.0/16, intranet.example.com:8443, <local> (names without a dot). The browser ',
      "never sends this device's own addresses, such as localhost, to a proxy.",
    ),
    h(
      'details',
      { id: 'overrides', open: Boolean(profile.overrides.http || profile.overrides.https) },
      h('summary', null, 'A different server for http:// or https:// sites'),
      h(
        'div',
        { class: 'servers' },
        serverCells('http', profile.overrides.http, override('http')),
        serverCells('https', profile.overrides.https, override('https')),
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
  const script = h('textarea', {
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
  });
  return [
    profileHead(profile, useSlot(profile.id, 'Use for every site')),
    h('h2', null, 'Script'),
    h(
      'p',
      { class: 'hint above' },
      'Paste the script here. LibreProxy never downloads one: to use a script published at an ',
      'address, open that address, copy the text and paste it, and do so again when it changes.',
    ),
    script,
    problemLine('script', script),
    h(
      'p',
      { class: 'hint' },
      'A PAC script is a program. While it is in use, for every site or as the target of an ',
      'Auto rule, it chooses the proxy for your requests and sees the address of each one. ',
      'Only use scripts from a source you trust.',
    ),
  ];
}

// ---------------------------------------------------------------- rules editor

/**
 * Adds a rule at the end of the list and puts the cursor in it.
 *
 * @param {string} target
 */
function addRule(target) {
  const rule = createRule(target);
  draft.rules.push(rule);
  dirty = true;
  render();
  focusOn(`.rule[data-id="${rule.id}"] [data-act="pattern"]`);
}

/**
 * One rule. Registers its row in `rows` so that the editor can mark it.
 *
 * @param {Rule} rule
 * @param {number} index
 * @param {Map<string, { row: HTMLElement, pattern: HTMLElement, problem: HTMLElement }>} rows
 */
function ruleRow(rule, index, rows) {
  const number = index + 1;
  const mine = `.rule[data-id="${rule.id}"]`;
  /** @param {number} delta */
  const move = (delta) => () => {
    const to = index + delta;
    if (to < 0 || to >= draft.rules.length) return;
    draft.rules.splice(index, 1);
    draft.rules.splice(to, 0, rule);
    touch();
    renderEditor();
    // Stay on the same rule's button; at either end, on its other one.
    const [first, second] = delta < 0 ? ['up', 'down'] : ['down', 'up'];
    if (!focusOn(`${mine} [data-act="${first}"]`)) focusOn(`${mine} [data-act="${second}"]`);
  };
  const remove = () => {
    const next = draft.rules[index + 1] ?? draft.rules[index - 1];
    draft.rules.splice(index, 1);
    touch();
    renderEditor();
    if (!next || !focusOn(`.rule[data-id="${next.id}"] [data-act="remove"]`)) {
      focusOn('#add-rule');
    }
  };

  const problem = h('div', { class: 'problem', id: `problem-${rule.id}` });
  const dot = dotFor(findProfile(draft, rule.target) ?? DIRECT_PROFILE);
  const pattern = h('input', {
    type: 'text',
    class: 'code',
    value: rule.pattern,
    placeholder: KIND_PLACEHOLDERS[rule.kind],
    spellcheck: false,
    'aria-label': `Rule ${number}: pattern`,
    'aria-describedby': problem.id,
    dataset: { act: 'pattern' },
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
  /**
   * @param {string} act
   * @param {string} what
   * @param {string} mark
   * @param {boolean} disabled
   * @param {() => void} onclick
   */
  const button = (act, what, mark, disabled, onclick) =>
    h(
      'button',
      {
        type: 'button',
        class: act === 'remove' ? 'icon small quiet danger' : 'icon small quiet',
        title: what,
        'aria-label': `Rule ${number}: ${what.toLowerCase()}`,
        disabled,
        dataset: { act },
        onclick,
      },
      icon(mark),
    );

  const row = h(
    'div',
    { class: 'rule' + (rule.enabled ? '' : ' off'), dataset: { id: rule.id } },
    h('span', { class: 'number' }, String(number)),
    h('input', {
      type: 'checkbox',
      checked: rule.enabled,
      title: 'On',
      'aria-label': `Rule ${number}: on`,
      dataset: { act: 'on' },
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
        'aria-label': `Rule ${number}: type`,
        dataset: { act: 'kind' },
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
    h('span', { class: 'arrow' }, icon('arrowRight')),
    dot,
    targetSelect(rule.target, `Rule ${number}: where it goes`, (value) => {
      rule.target = value;
      paintDot(dot, findProfile(draft, value) ?? DIRECT_PROFILE);
      touch();
    }),
    h(
      'div',
      { class: 'rule-buttons' },
      button('up', 'Move up', 'up', index === 0, move(-1)),
      button('down', 'Move down', 'down', index === draft.rules.length - 1, move(1)),
      button('remove', 'Remove rule', 'close', false, remove),
    ),
    h('div', { class: 'match' }, icon('check'), 'matches the address above'),
    problem,
  );
  rows.set(rule.id, { row, pattern, problem });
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
      h('h3', { class: 'label' }, 'Where they go'),
      targetSelect(
        first,
        'Where the new rules go',
        (value) => {
          target = value;
        },
        'bulk-target',
      ),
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
            focusOn('#add-several');
            say(`Added ${added} ${added === 1 ? 'rule' : 'rules'}. Save to put them in use.`);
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
  /** @type {Map<string, { row: HTMLElement, pattern: HTMLElement, problem: HTMLElement }>} */
  const rows = new Map();
  const result = h('span', { class: 'test-result', id: 'test-result', role: 'status' });
  const note = h('p', { class: 'hint', id: 'test-note' });
  const probe = h('input', {
    type: 'text',
    id: 'test-url',
    class: 'code',
    placeholder: 'www.example.com, or a whole address',
    spellcheck: false,
    'aria-label': 'URL or site to check',
    oninput: refresh,
  });

  /**
   * Shows the answer. It is read out when it changes, so it is written again
   * only when it says something new, not on every edit of a rule.
   *
   * @param {string} key  Tells one answer from another.
   * @param {(string | Node)[]} parts
   */
  function answer(key, parts) {
    if (result.dataset.key === key) return;
    result.dataset.key = key;
    result.replaceChildren(...parts);
  }

  // Rules that nothing uses are easy to mistake for rules at work.
  const idle = h(
    'div',
    { class: 'notice info', id: 'auto-idle' },
    icon('about'),
    h(
      'p',
      null,
      'Auto is not in use: these rules do nothing yet. "Use Auto mode", above, puts them to work.',
    ),
  );

  /** Marks the rules that cannot be saved and the one the address above hits. */
  function refresh() {
    idle.hidden = activeId === AUTO_PROFILE.id || !draft.rules.length;
    for (const rule of draft.rules) {
      const found = rows.get(rule.id);
      if (!found) continue;
      const reason = showEmpty || rule.pattern.trim() ? ruleProblem(rule, targets) : '';
      found.row.classList.toggle('has-problem', Boolean(reason));
      found.row.classList.remove('hit');
      found.pattern.setAttribute('aria-invalid', String(Boolean(reason)));
      found.problem.textContent = reason;
    }
    const value = probe.value.trim();
    note.textContent = '';
    if (!value) {
      answer('', []);
      return;
    }
    // What happens in Auto mode, skip lists included: the same answer the
    // generated script gives.
    const typed = /^[a-z][a-z0-9+.-]*:\/\//i.test(value);
    const route = routeOf(draft, AUTO_PROFILE, typed ? value : `https://${value}`);
    if (!route) {
      answer('none', ['That is not an address.']);
      return;
    }
    const rule = route.rule >= 0 ? draft.rules[route.rule] : null;
    if (rule) rows.get(rule.id)?.row.classList.add('hit');
    const by = rule ? `rule ${route.rule + 1}` : 'no rule matches';
    let why = by;
    if (route.skipped === 'own') {
      why = 'an address of this device: the browser never sends those to a proxy';
    } else if (route.skipped === 'list') {
      const name = route.past?.name ?? '';
      const chose = rule ? `${by} chose ${name}` : `${by}, so it would go ${name}`;
      why = `on ${name}'s skip list (${chose})`;
    }
    answer(`${route.to.id} ${route.to.name} ${route.to.color} ${why}`, [
      dotFor(route.to),
      h('span', { class: 'to' }, route.to.name),
      h('span', { class: 'why' }, why),
    ]);
    const hidden = /^https:|^wss:/i.test(route.seen)
      ? ' On https:// the rules see the site only, never the path.'
      : '';
    const assumed = !typed || (hidden && route.seen !== value);
    if (assumed) note.textContent = `Checked as ${route.seen}.${hidden}`;
  }
  afterTouch.push(refresh);

  const restDot = dotFor(findProfile(draft, draft.defaultTarget) ?? DIRECT_PROFILE);
  const bulk = bulkPanel();
  const several = h(
    'button',
    {
      type: 'button',
      id: 'add-several',
      'aria-expanded': 'false',
      onclick: () => {
        bulk.hidden = !bulk.hidden;
        several.setAttribute('aria-expanded', String(!bulk.hidden));
        if (!bulk.hidden) bulk.querySelector('textarea')?.focus();
      },
    },
    'Add several sites',
  );
  const parts = [
    h(
      'div',
      { class: 'editor-head' },
      h('h1', null, 'Auto rules'),
      useSlot(AUTO_PROFILE.id, 'Use Auto mode'),
    ),
    h(
      'p',
      { class: 'lead' },
      'In Auto mode every request is checked against these rules from the top, and the first ',
      'one that matches decides where it goes. You can also add a rule from the toolbar ',
      'button while you are on the site.',
    ),
    idle,
    !draft.profiles.length &&
      h(
        'div',
        { class: 'notice', id: 'no-proxy' },
        icon('about'),
        h('p', null, 'There is no proxy to send sites through yet. Add one under "Proxies".'),
      ),
    h('h2', null, 'Check a URL or site'),
    h('div', { class: 'panel' }, h('div', { class: 'tester' }, probe, result), note),
    h('h2', null, 'Rules'),
    h(
      'div',
      { id: 'rules' },
      h(
        'div',
        { class: 'rule head', 'aria-hidden': 'true' },
        ['', '', 'Type', 'Site or pattern', ''].map((label) => h('span', null, label)),
        h('span', { class: 'wide' }, 'Where it goes'),
        h('span'),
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
        h('span', { class: 'what' }, 'Every other site'),
        h('span', { class: 'arrow' }, icon('arrowRight')),
        restDot,
        targetSelect(
          draft.defaultTarget,
          'Every other site: where it goes',
          (value) => {
            draft.defaultTarget = value;
            paintDot(restDot, findProfile(draft, value) ?? DIRECT_PROFILE);
            touch();
          },
          'rest',
        ),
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
          onclick: () => addRule(draft.profiles[0]?.id ?? DIRECT_PROFILE.id),
        },
        icon('plus'),
        'Add rule',
      ),
      several,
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

  // The popup asked for one rule: bring it into view once the page is drawn.
  const wanted = rows.get(pointAt);
  pointAt = '';
  if (wanted) {
    wanted.row.classList.add('shown');
    queueMicrotask(() => {
      wanted.row.scrollIntoView({ block: 'center' });
      wanted.pattern.focus();
    });
  }
  return parts;
}

// ------------------------------------------------------------ profile actions

/**
 * Asks before something that cannot be undone.
 *
 * @param {string} message
 * @param {string} okLabel
 * @param {string} [detail]  What else will happen, in smaller letters.
 * @returns {Promise<boolean>}  True when the user confirmed.
 */
function confirmDialog(message, okLabel, detail = '') {
  const dialog = /** @type {HTMLDialogElement} */ ($('#confirm-dialog'));
  $('#confirm-message').textContent = message;
  $('#confirm-detail').textContent = detail;
  $('#confirm-detail').hidden = !detail;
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
  focusOn(type === 'fixed' ? '#editor [aria-label="Server: host"]' : '#pac-script');
}

/** @param {UserProfile} profile */
async function removeProfile(profile) {
  const used =
    draft.defaultTarget === profile.id || draft.rules.some((rule) => rule.target === profile.id);
  const detail = [
    used && 'The Auto rules that use it will go Direct.',
    profile.id === activeId &&
      "It is in use: once you save, the mode becomes System (the browser's own settings).",
  ];
  const sure = await confirmDialog(
    `Delete "${profile.name}"?`,
    'Delete',
    detail.filter(Boolean).join(' '),
  );
  if (!sure) return;

  draft.profiles = draft.profiles.filter((item) => item !== profile);
  for (const rule of draft.rules) if (rule.target === profile.id) rule.target = DIRECT_PROFILE.id;
  if (draft.defaultTarget === profile.id) draft.defaultTarget = DIRECT_PROFILE.id;
  selected = AUTO_PROFILE.id;
  dirty = true;
  render();
  focusOn('.sidebar [aria-current]');
}

// ---------------------------------------------------------- backup and restore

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
 * @param {number} number
 * @param {string} one
 * @param {string} many
 * @returns {string}  "1 rule", "5 rules"
 */
function count(number, one, many) {
  return `${number} ${number === 1 ? one : many}`;
}

/**
 * @param {Config} config
 * @returns {string}  "2 proxies, 1 script and 5 rules"
 */
function sizeOf(config) {
  const scripts = config.profiles.filter((profile) => profile.type === 'pac').length;
  const parts = [count(config.profiles.length - scripts, 'proxy', 'proxies')];
  if (scripts) parts.push(count(scripts, 'script', 'scripts'));
  return `${parts.join(', ')} and ${count(config.rules.length, 'rule', 'rules')}`;
}

/**
 * What restoring a backup does to the traffic, when it does anything. The
 * mode itself never changes to one the file chose, but what the mode in use
 * means can: the rules of Auto, or the very proxy or script that is in use.
 *
 * @param {Config} config  The backup.
 * @returns {string}
 */
function restoreEffect(config) {
  const mode = findProfile(saved, activeId) ?? SYSTEM_PROFILE;
  if (mode.type === 'auto') {
    return 'Auto is in use: the rules in this file decide where sites go as soon as you confirm.';
  }
  if (mode.type === 'direct' || mode.type === 'system') return '';
  if (!findProfile(config, mode.id)) {
    return (
      `${mode.name} is in use and is not in this file: ` +
      "the mode becomes System (the browser's own settings) as soon as you confirm."
    );
  }
  return `${mode.name} is in use: the file's version of it takes over as soon as you confirm.`;
}

/** @param {File} file */
async function restoreBackup(file) {
  let config;
  try {
    // The file picker only suggests .json files; this is what refuses the others.
    if (!/\.json$/i.test(file.name)) {
      throw new Error('Choose a backup file: its name ends in .json.');
    }
    config = readBackup(await readTextFile(file, MAX_BACKUP_BYTES));
  } catch (error) {
    showMessage(`Nothing was restored. ${errorText(error)}`);
    return;
  }
  showMessage('');
  const message =
    `Replace what is saved (${sizeOf(saved)}) with what is in "${file.name}" ` +
    `(${sizeOf(config)})? This cannot be undone.`;
  const detail = [restoreEffect(config), dirty && 'Your unsaved changes will be lost.'];
  if (!(await confirmDialog(message, 'Replace', detail.filter(Boolean).join(' ')))) return;
  // Keep the mode that is in use if the backup still has it, and fall back
  // to "System" otherwise: a file never puts a mode of its choosing in use.
  const before = findProfile(saved, activeId) ?? SYSTEM_PROFILE;
  const keep = findProfile(config, activeId) ? activeId : SYSTEM_PROFILE.id;
  if (!(await store({ config, activeId: keep }, 'Nothing was restored.'))) return;
  await reload();
  const mode =
    keep === before.id
      ? `Mode unchanged: ${before.name}.`
      : `${before.name} is not in the file, so the mode is now System.`;
  say(`Restored ${sizeOf(config)} from ${file.name}. ${mode}`);
}

// --------------------------------------------------------------------- wiring

function wire() {
  $('#save').addEventListener('click', () => void save());
  $('#discard').addEventListener('click', () => void reload());
  $('#reload').addEventListener('click', () => void reload());
  $('#version').textContent = `LibreProxy ${VERSION} · GPL-3.0-or-later`;

  $('#export').addEventListener('click', async () => {
    const backup = await buildBackup();
    const day = backup.exportedAt.slice(0, 10);
    saveFile(`libreproxy-backup-${day}.json`, JSON.stringify(backup, null, 2));
    say(
      dirty
        ? 'Saved a backup of what is saved. Your unsaved changes are not in the file.'
        : `Saved a backup: ${sizeOf(backup.config)}.`,
    );
  });
  const fileInput = /** @type {HTMLInputElement} */ ($('#import-file'));
  $('#import').addEventListener('click', () => fileInput.click());
  fileInput.addEventListener('change', async () => {
    const file = fileInput.files?.[0];
    fileInput.value = '';
    if (file) await restoreBackup(file);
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
