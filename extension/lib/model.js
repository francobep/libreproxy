// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 The LibreProxy authors
//
// Data model: profile shapes, normalisation of untrusted input (storage,
// imported backups) and validation of user edits. No chrome.* APIs in here.
//
// Everything that enters the extension from outside (a backup file, a stored
// value) passes through normalizeConfig() before any other module sees it.

/**
 * @typedef {'http' | 'https' | 'socks4' | 'socks5'} Scheme
 * @typedef {'host' | 'url' | 'regex'} RuleKind
 * @typedef {'fixed' | 'pac' | 'switch'} UserProfileType
 */

/**
 * One proxy server. There is deliberately no username or password: LibreProxy
 * stores no login of any kind.
 *
 * @typedef {object} Server
 * @property {Scheme} scheme
 * @property {string} host  Lower case; IPv6 literals without brackets.
 * @property {number} port
 */

/**
 * A profile that always exists and cannot be edited.
 *
 * @typedef {object} BuiltinProfile
 * @property {'direct' | 'system'} id
 * @property {'direct' | 'system'} type
 * @property {string} name
 * @property {string} color
 */

/**
 * Sends traffic through one proxy server, optionally a different one for
 * http:// and https:// sites.
 *
 * @typedef {object} FixedProfile
 * @property {string} id
 * @property {'fixed'} type
 * @property {string} name
 * @property {string} color  "#rrggbb"
 * @property {Server} proxy
 * @property {{ http: Server | null, https: Server | null }} overrides
 * @property {string[]} bypass  Hosts reached without the proxy (Chrome's bypass syntax).
 */

/**
 * A PAC script the user pasted or typed. The extension never downloads one:
 * a script only gets here through the options page or a backup file.
 *
 * @typedef {object} PacProfile
 * @property {string} id
 * @property {'pac'} type
 * @property {string} name
 * @property {string} color
 * @property {string} script
 */

/**
 * One auto switch rule.
 *
 * @typedef {object} Rule
 * @property {string} id
 * @property {boolean} enabled
 * @property {RuleKind} kind
 * @property {string} pattern
 * @property {string} target  Id of a direct, fixed or pac profile.
 */

/**
 * Picks a profile per request with an ordered list of rules.
 *
 * @typedef {object} SwitchProfile
 * @property {string} id
 * @property {'switch'} type
 * @property {string} name
 * @property {string} color
 * @property {Rule[]} rules
 * @property {string} defaultTarget  Used when no rule matches.
 */

/**
 * @typedef {FixedProfile | PacProfile | SwitchProfile} UserProfile
 * @typedef {BuiltinProfile | UserProfile} Profile
 */

/**
 * What is kept under the `config` storage key and in backup files.
 *
 * @typedef {object} Config
 * @property {number} version
 * @property {UserProfile[]} profiles
 */

/**
 * @typedef {{ profileId: string, message: string }} Problem
 */

export const CONFIG_VERSION = 1;
export const MAX_PAC_CHARS = 2_000_000;
/** Largest backup file the options page will read. */
export const MAX_BACKUP_BYTES = 20_000_000;

/** @type {readonly Scheme[]} */
export const SCHEMES = ['http', 'https', 'socks4', 'socks5'];
/** @type {Readonly<Record<Scheme, number>>} */
export const DEFAULT_PORTS = { http: 8080, https: 443, socks4: 1080, socks5: 1080 };
/** @type {readonly RuleKind[]} */
export const RULE_KINDS = ['host', 'url', 'regex'];
export const COLORS = [
  '#2f80ed',
  '#27ae60',
  '#e67e22',
  '#9b51e0',
  '#eb5757',
  '#00a3a3',
  '#b8860b',
  '#d6336c',
];

/** @type {BuiltinProfile} */
const DIRECT = { id: 'direct', type: 'direct', name: 'Direct', color: '#8a9099' };
/** @type {BuiltinProfile} */
const SYSTEM = { id: 'system', type: 'system', name: 'System proxy', color: '#5b6470' };

/** Leaves the browser's proxy settings alone; what a fresh install uses. */
export const SYSTEM_PROFILE = Object.freeze(SYSTEM);

/** @type {readonly BuiltinProfile[]} */
export const BUILTIN_PROFILES = Object.freeze([Object.freeze(DIRECT), SYSTEM_PROFILE]);

// Ids become object keys, so they start with a letter or digit: "__proto__"
// can never be one.
const ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,39}$/;
// A host ends up inside a PAC result string ("PROXY host:port"), so it must
// not be able to hold a space or a semicolon.
const HOST_PATTERN = /^[a-z0-9._:-]+$/;

/**
 * @param {unknown} value
 * @returns {value is Record<string, unknown>}
 */
export function isObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * @template {string | number} T
 * @param {readonly T[]} list
 * @param {unknown} value
 * @returns {value is T}
 */
function oneOf(list, value) {
  return list.includes(/** @type {T} */ (value));
}

/**
 * A string of at most `max` characters; anything that is not text becomes ''.
 *
 * @param {unknown} value
 * @param {number} max
 * @returns {string}
 */
function text(value, max) {
  if (typeof value === 'number') return String(value).slice(0, max);
  return typeof value === 'string' ? value.slice(0, max) : '';
}

/** @returns {string} */
export function newId() {
  return 'p' + crypto.randomUUID().replaceAll('-', '').slice(0, 12);
}

/**
 * @param {Config} config
 * @returns {Profile[]}
 */
export function allProfiles(config) {
  return [...BUILTIN_PROFILES, ...config.profiles];
}

/**
 * @param {Config} config
 * @param {string} id
 * @returns {Profile | null}
 */
export function findProfile(config, id) {
  return allProfiles(config).find((profile) => profile.id === id) ?? null;
}

/**
 * Auto switch rules can only point at profiles that a PAC script can express.
 *
 * @param {Profile} profile
 * @returns {boolean}
 */
export function isSwitchTarget(profile) {
  return profile.type === 'direct' || profile.type === 'fixed' || profile.type === 'pac';
}

/**
 * @param {Scheme} [scheme]
 * @returns {Server}
 */
export function blankServer(scheme = 'http') {
  return { scheme, host: '', port: DEFAULT_PORTS[scheme] };
}

/**
 * @param {UserProfileType} type
 * @param {string} name
 * @param {string} color
 * @returns {UserProfile}
 */
export function createProfile(type, name, color) {
  const id = newId();
  if (type === 'fixed') {
    return {
      id,
      type,
      name,
      color,
      proxy: blankServer(),
      overrides: { http: null, https: null },
      bypass: ['localhost', '127.0.0.1', '[::1]'],
    };
  }
  if (type === 'pac') return { id, type, name, color, script: '' };
  return { id, type, name, color, rules: [], defaultTarget: 'direct' };
}

/**
 * @param {string} [target]
 * @returns {Rule}
 */
export function createRule(target = 'direct') {
  return { id: newId(), enabled: true, kind: 'host', pattern: '', target };
}

/**
 * @param {unknown} value
 * @returns {string}
 */
export function normalizeHost(value) {
  let host = text(value, 255).trim().toLowerCase();
  if (host.startsWith('[') && host.endsWith(']')) host = host.slice(1, -1);
  return host;
}

/**
 * @param {unknown} value
 * @returns {string}
 */
export function normalizeColor(value) {
  return typeof value === 'string' && /^#[0-9a-fA-F]{6}$/.test(value)
    ? value.toLowerCase()
    : COLORS[0];
}

/**
 * Splits a textarea value or a stored list into trimmed, non-empty ASCII entries.
 *
 * @param {unknown} value
 * @returns {string[]}
 */
export function normalizeLines(value) {
  /** @type {unknown[]} */
  const parts = Array.isArray(value) ? value : text(value, 100_000).split(/[\n,;]/);
  const out = [];
  for (const part of parts) {
    const entry = text(part, 255).trim();
    if (entry && /^[\x21-\x7e]+$/.test(entry) && !/[,;]/.test(entry)) out.push(entry);
  }
  return out.slice(0, 2000);
}

/**
 * Keeps the protocol, host and port and nothing else. A username or password
 * found in stored data or in an imported file is dropped here.
 *
 * @param {unknown} raw
 * @returns {Server}
 */
export function normalizeServer(raw) {
  const source = isObject(raw) ? raw : {};
  const scheme = oneOf(SCHEMES, source.scheme) ? source.scheme : 'http';
  const host = normalizeHost(source.host);
  const port = Number(source.port);
  return {
    scheme,
    // A host with unexpected characters is dropped, never passed on.
    host: HOST_PATTERN.test(host) ? host : '',
    port: Number.isInteger(port) && port >= 1 && port <= 65535 ? port : DEFAULT_PORTS[scheme],
  };
}

/**
 * @param {unknown} list
 * @returns {Rule[]}
 */
function normalizeRules(list) {
  const ids = new Set();
  const rules = [];
  for (const rule of (Array.isArray(list) ? list : []).slice(0, 5000)) {
    if (!isObject(rule)) continue;
    let id = text(rule.id, 40);
    if (!ID_PATTERN.test(id) || ids.has(id)) id = newId();
    ids.add(id);
    rules.push({
      id,
      enabled: rule.enabled !== false,
      kind: oneOf(RULE_KINDS, rule.kind) ? rule.kind : 'host',
      pattern: text(rule.pattern, 2000).trim(),
      target: text(rule.target, 40),
    });
  }
  return rules;
}

/**
 * Turns anything (stored data, an imported file, the options page draft) into
 * a well-formed config. Unknown profile types are dropped and dangling
 * references fall back to Direct.
 *
 * @param {unknown} raw
 * @returns {Config}
 */
export function normalizeConfig(raw) {
  /** @type {unknown[]} */
  const input = isObject(raw) && Array.isArray(raw.profiles) ? raw.profiles : [];
  /** @type {Set<string>} */
  const seen = new Set(BUILTIN_PROFILES.map((profile) => profile.id));
  /** @type {UserProfile[]} */
  const profiles = [];

  for (const item of input.slice(0, 500)) {
    if (!isObject(item)) continue;
    let id = text(item.id, 40);
    if (!ID_PATTERN.test(id) || seen.has(id)) id = newId();
    const name = text(item.name, 60).trim() || 'Unnamed';
    const color = normalizeColor(item.color);

    if (item.type === 'fixed') {
      const overrides = isObject(item.overrides) ? item.overrides : {};
      profiles.push({
        id,
        type: 'fixed',
        name,
        color,
        proxy: normalizeServer(item.proxy),
        overrides: {
          http: isObject(overrides.http) ? normalizeServer(overrides.http) : null,
          https: isObject(overrides.https) ? normalizeServer(overrides.https) : null,
        },
        bypass: normalizeLines(item.bypass),
      });
    } else if (item.type === 'pac') {
      // Only the script is kept. An address in an imported file is ignored:
      // there is no code path that would download from it.
      profiles.push({ id, type: 'pac', name, color, script: text(item.script, MAX_PAC_CHARS) });
    } else if (item.type === 'switch') {
      profiles.push({
        id,
        type: 'switch',
        name,
        color,
        rules: normalizeRules(item.rules),
        defaultTarget: text(item.defaultTarget, 40),
      });
    } else {
      continue;
    }
    seen.add(id);
  }

  const targets = switchTargetIds(profiles);
  for (const profile of profiles) {
    if (profile.type !== 'switch') continue;
    for (const rule of profile.rules) if (!targets.has(rule.target)) rule.target = 'direct';
    if (!targets.has(profile.defaultTarget)) profile.defaultTarget = 'direct';
  }
  return { version: CONFIG_VERSION, profiles };
}

/**
 * @param {UserProfile[]} profiles
 * @returns {Set<string>}
 */
function switchTargetIds(profiles) {
  const ids = new Set(['direct']);
  for (const profile of profiles) {
    if (profile.type === 'fixed' || profile.type === 'pac') ids.add(profile.id);
  }
  return ids;
}

/**
 * Checks a draft before it is saved. Returns human readable problems; an empty
 * list means the draft can be normalised and stored.
 *
 * @param {Config} config
 * @returns {Problem[]}
 */
export function validateConfig(config) {
  /** @type {Problem[]} */
  const problems = [];
  const names = new Set(BUILTIN_PROFILES.map((profile) => profile.name.toLowerCase()));
  const targets = switchTargetIds(config.profiles);

  for (const profile of config.profiles) {
    const label = profile.name.trim();
    /** @param {string} message */
    const add = (message) => {
      problems.push({
        profileId: profile.id,
        message: `${label || 'Unnamed profile'}: ${message}`,
      });
    };

    if (!label) add('the profile needs a name.');
    else if (names.has(label.toLowerCase())) add('another profile already uses this name.');
    names.add(label.toLowerCase());

    if (profile.type === 'fixed') {
      checkServer(profile.proxy, 'default server', add);
      if (profile.overrides.http) checkServer(profile.overrides.http, 'HTTP server', add);
      if (profile.overrides.https) checkServer(profile.overrides.https, 'HTTPS server', add);
    } else if (profile.type === 'pac') {
      if (!profile.script.trim()) add('paste a PAC script.');
      else if (!profile.script.includes('FindProxyForURL')) {
        add('the PAC script must define FindProxyForURL.');
      }
    } else {
      profile.rules.forEach((rule, index) => {
        const pattern = rule.pattern.trim();
        if (!pattern) {
          add(`rule ${index + 1} has an empty pattern.`);
        } else if (rule.kind === 'regex') {
          const reason = regExpError(pattern);
          if (reason) add(`rule ${index + 1} is not a valid regular expression (${reason}).`);
        }
        if (!targets.has(rule.target)) {
          add(`rule ${index + 1} points at a profile that no longer exists.`);
        }
      });
      if (!targets.has(profile.defaultTarget)) add('the default profile no longer exists.');
    }
  }
  return problems;
}

/**
 * Why `source` is not a regular expression, or '' when it is one.
 *
 * @param {string} source
 * @returns {string}
 */
export function regExpError(source) {
  try {
    new RegExp(source);
    return '';
  } catch (error) {
    return error instanceof Error ? error.message : 'invalid';
  }
}

/**
 * @param {Server} server
 * @param {string} label
 * @param {(message: string) => void} add
 */
function checkServer(server, label, add) {
  const host = normalizeHost(server.host);
  if (!host) add(`the ${label} needs a host.`);
  else if (!HOST_PATTERN.test(host)) {
    add(
      `the ${label} host must be a bare hostname or IP address (use Punycode for international names).`,
    );
  }
  const port = Number(server.port);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    add(`the ${label} port must be between 1 and 65535.`);
  }
}
