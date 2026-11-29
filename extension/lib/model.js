// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 The LibreProxy authors
//
// Data model: the shapes of what is stored, normalisation of untrusted input
// (storage, imported backups) and validation of user edits. No chrome.* APIs
// in here.
//
// Everything that enters the extension from outside (a backup file, a stored
// value) passes through normalizeConfig() before any other module sees it.
//
// The words the interface uses:
//   proxy   a "fixed" profile: one server (optionally another for http:// or
//           https:// sites) and a list of hosts that skip it
//   script  a "pac" profile: a PAC script the user pasted
//   mode    what is in force: Direct, Auto, System, or one proxy or script
//           for everything
//   rule    in Auto mode, sends the sites that match a pattern to a proxy, a
//           script or Direct

/**
 * @typedef {'http' | 'https' | 'socks4' | 'socks5'} Scheme
 * @typedef {'host' | 'url' | 'regex'} RuleKind
 * @typedef {'fixed' | 'pac'} UserProfileType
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
 * A mode that always exists and cannot be removed. "auto" takes its rules
 * from the config itself.
 *
 * @typedef {object} BuiltinProfile
 * @property {'direct' | 'auto' | 'system'} id
 * @property {'direct' | 'auto' | 'system'} type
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
 * One rule of Auto mode.
 *
 * @typedef {object} Rule
 * @property {string} id
 * @property {boolean} enabled
 * @property {RuleKind} kind  "host": a site and its subdomains, or a host
 *   with wildcards. "url": a whole address with wildcards. "regex": a regular
 *   expression over the address.
 * @property {string} pattern
 * @property {string} target  "direct", or the id of a proxy or a script.
 */

/**
 * The part of the config that Auto mode runs on.
 *
 * @typedef {object} AutoRules
 * @property {Rule[]} rules  Checked from the top; the first match decides.
 * @property {string} defaultTarget  Where the sites that match no rule go.
 */

/**
 * @typedef {FixedProfile | PacProfile} UserProfile
 * @typedef {BuiltinProfile | UserProfile} Profile
 */

/**
 * What is kept under the `config` storage key and in backup files.
 *
 * @typedef {object} Config
 * @property {number} version
 * @property {UserProfile[]} profiles  The proxies and scripts.
 * @property {Rule[]} rules  See AutoRules.
 * @property {string} defaultTarget  See AutoRules.
 */

/**
 * Something that keeps a draft from being saved.
 *
 * @typedef {object} Problem
 * @property {string} where  The id of the proxy or script, or "auto".
 * @property {string} [ruleId]  The rule at fault, when it is one.
 * @property {string} [field]  The box at fault in a proxy or script: "name",
 *   "script", or "host" or "port" of the "server", "http" or "https" server,
 *   written "server.host", "http.port" and so on.
 * @property {string} message  For a list of problems: says which proxy or rule.
 * @property {string} detail  For the place itself: the same, without the name.
 */

export const CONFIG_VERSION = 2;
export const MAX_PAC_CHARS = 2_000_000;
/** Largest backup file the options page will read. */
export const MAX_BACKUP_BYTES = 20_000_000;

/** @type {readonly Scheme[]} */
export const SCHEMES = ['http', 'https', 'socks4', 'socks5'];
/** @type {Readonly<Record<Scheme, number>>} */
export const DEFAULT_PORTS = { http: 8080, https: 443, socks4: 1080, socks5: 1080 };
/** @type {readonly RuleKind[]} */
export const RULE_KINDS = ['host', 'url', 'regex'];
// The colours offered for a new proxy or script, in turn. Auto's purple and
// the blue of the interface itself are left out on purpose, and each one
// stands out from both the light and the dark background.
export const COLORS = [
  '#24a25a',
  '#d97319',
  '#009e9e',
  '#d6336c',
  '#b7850b',
  '#e5484d',
  '#7c8a2d',
  '#a8623c',
];

/** @type {BuiltinProfile} */
const DIRECT = { id: 'direct', type: 'direct', name: 'Direct', color: '#8a9099' };
/** @type {BuiltinProfile} */
const AUTO = { id: 'auto', type: 'auto', name: 'Auto', color: '#9b51e0' };
/** @type {BuiltinProfile} */
const SYSTEM = { id: 'system', type: 'system', name: 'System', color: '#687380' };

/** No proxy at all. */
export const DIRECT_PROFILE = Object.freeze(DIRECT);
/** Each site goes where the rules say. */
export const AUTO_PROFILE = Object.freeze(AUTO);
/** Leaves the browser's proxy settings alone; what a fresh install uses. */
export const SYSTEM_PROFILE = Object.freeze(SYSTEM);

/** @type {readonly BuiltinProfile[]} */
export const BUILTIN_PROFILES = Object.freeze([DIRECT_PROFILE, AUTO_PROFILE, SYSTEM_PROFILE]);

// Ids become object keys, so they start with a letter or digit: "__proto__"
// can never be one.
const ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,39}$/;
// Names the options page gives to its own pages. A proxy with one of these
// as its id (from a hand-made backup file) would be opened in their place.
const RESERVED_IDS = ['start', 'about'];
// A host ends up inside a PAC result string ("PROXY host:port"), so it must
// not be able to hold a space or a semicolon.
const HOST_PATTERN = /^[a-z0-9._:-]+$/;
// [protocol://]host[:port], as someone would paste it.
const SERVER_TEXT = /^(?:([a-z0-9]+):\/\/)?(\[[0-9a-f:.]+\]|[^:/\s]+)(?::(\d{1,5}))?\/?$/i;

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
 * What a rule can send a site to: Direct, a proxy or a script.
 *
 * @param {Config} config
 * @returns {Profile[]}
 */
export function ruleTargets(config) {
  return [DIRECT_PROFILE, ...config.profiles];
}

/**
 * One line that says what a mode does, for lists.
 *
 * @param {Profile} profile
 * @param {Config} config
 * @returns {string}
 */
export function describeProfile(profile, config) {
  switch (profile.type) {
    case 'direct':
      return 'No proxy';
    case 'system':
      return 'Browser or system settings';
    case 'pac':
      return 'PAC script';
    case 'fixed': {
      const { scheme, host, port } = profile.proxy;
      if (!host) return 'No server yet';
      const shown = host.includes(':') ? `[${host}]` : host;
      return `${scheme.toUpperCase()} ${shown}:${port}`;
    }
    case 'auto': {
      const live = config.rules.filter((rule) => rule.enabled && rule.pattern.trim()).length;
      const rest = findProfile(config, config.defaultTarget)?.name ?? DIRECT_PROFILE.name;
      if (!live) return `No rules: all sites go ${rest}`;
      return `${live} ${live === 1 ? 'rule' : 'rules'}, the rest ${rest}`;
    }
  }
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
  return { id, type, name, color, script: '' };
}

/**
 * @param {string} [target]
 * @returns {Rule}
 */
export function createRule(target = 'direct') {
  return { id: newId(), enabled: true, kind: 'host', pattern: '', target };
}

/**
 * Reads a server someone pasted into the host box: "proxy.example.com:3128",
 * "socks5://127.0.0.1:1080", "[::1]:8080".
 *
 * @param {string} value
 * @returns {{ scheme: Scheme | null, host: string, port: number | null } | null}
 *   Null when the text is a plain host name or nothing we recognise.
 */
export function parseServerText(value) {
  const match = SERVER_TEXT.exec(value.trim());
  if (!match || (!match[1] && !match[3])) return null;
  const named = match[1]?.toLowerCase() ?? '';
  const scheme = SCHEMES.find((item) => item === (named === 'socks' ? 'socks5' : named)) ?? null;
  if (named && !scheme) return null;
  return { scheme, host: normalizeHost(match[2]), port: match[3] ? Number(match[3]) : null };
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
  const seen = new Set([...BUILTIN_PROFILES.map((profile) => profile.id), ...RESERVED_IDS]);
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
    } else {
      continue;
    }
    seen.add(id);
  }

  // A rule whose target is gone falls back to Direct rather than to a guess.
  const targets = targetIds(profiles);
  const rules = normalizeRules(isObject(raw) ? raw.rules : null);
  for (const rule of rules) if (!targets.has(rule.target)) rule.target = DIRECT.id;
  const wanted = text(isObject(raw) ? raw.defaultTarget : '', 40);
  const defaultTarget = targets.has(wanted) ? wanted : DIRECT.id;
  return { version: CONFIG_VERSION, profiles, rules, defaultTarget };
}

/**
 * @param {UserProfile[]} profiles
 * @returns {Set<string>}
 */
function targetIds(profiles) {
  return new Set([DIRECT.id, ...profiles.map((profile) => profile.id)]);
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

  for (const profile of config.profiles) {
    const label = profile.name.trim();
    /**
     * @param {string} field
     * @param {string} detail  A whole sentence.
     */
    const add = (field, detail) => {
      const message = `${label || 'Unnamed'}: ${lowerFirst(detail)}`;
      problems.push({ where: profile.id, field, message, detail });
    };

    if (!label) add('name', 'Give it a name.');
    else if (names.has(label.toLowerCase())) add('name', 'This name is already in use.');
    names.add(label.toLowerCase());

    if (profile.type === 'fixed') {
      checkServer(profile.proxy, 'server', add);
      if (profile.overrides.http) checkServer(profile.overrides.http, 'http', add);
      if (profile.overrides.https) checkServer(profile.overrides.https, 'https', add);
    } else if (!profile.script.trim()) {
      add('script', 'Paste a PAC script.');
    } else if (!profile.script.includes('FindProxyForURL')) {
      add('script', 'The PAC script must define FindProxyForURL.');
    }
  }

  const targets = targetIds(config.profiles);
  config.rules.forEach((rule, index) => {
    const reason = ruleProblem(rule, targets);
    if (reason) {
      problems.push({
        where: AUTO.id,
        ruleId: rule.id,
        message: `Auto rule ${index + 1}: ${lowerFirst(reason)}`,
        detail: reason,
      });
    }
  });
  if (!targets.has(config.defaultTarget)) {
    const detail = 'Choose where every other site goes.';
    problems.push({ where: AUTO.id, message: `Auto rules: ${lowerFirst(detail)}`, detail });
  }
  return problems;
}

/**
 * @param {string} sentence
 * @returns {string}  The same with a small first letter, to follow a colon.
 */
function lowerFirst(sentence) {
  return sentence.charAt(0).toLowerCase() + sentence.slice(1);
}

/**
 * Why a rule cannot be saved, as a sentence, or '' when it can.
 *
 * @param {Rule} rule
 * @param {ReadonlySet<string>} targets  The ids a rule may point at.
 * @returns {string}
 */
export function ruleProblem(rule, targets) {
  const pattern = rule.pattern.trim();
  if (!pattern) {
    const what = { host: 'a site', url: 'an address', regex: 'a regular expression' };
    return `Write ${what[rule.kind]}, or remove the rule.`;
  }
  if (rule.kind === 'regex') {
    const reason = regExpError(pattern);
    if (reason) return `Not a valid regular expression: ${reason}.`;
  } else if (rule.kind === 'host' && !cleanSite(pattern)) {
    return 'This is not a site name.';
  }
  if (!targets.has(rule.target)) return 'The proxy it used no longer exists.';
  return '';
}

/**
 * The ids a rule of this config may point at.
 *
 * @param {Config} config
 * @returns {Set<string>}
 */
export function ruleTargetIds(config) {
  return targetIds(config.profiles);
}

/**
 * Reduces what someone typed or pasted as a site to a host pattern:
 * "https://WWW.Example.com:8443/path" -> "www.example.com". Wildcards (* and
 * ?) are kept. International names become Punycode, which is what the
 * browser hands to a PAC script.
 *
 * @param {string} value
 * @returns {string}  '' when no host pattern can be made of it.
 */
export function cleanSite(value) {
  let site = value.trim().toLowerCase();
  site = site.replace(/^[a-z][a-z0-9+.-]*:\/\//, '').split(/[/?#]/)[0];
  site = site.slice(site.lastIndexOf('@') + 1);
  // A port comes after the one colon of "host:port". An IPv6 address written
  // without brackets has several colons, and none of them starts a port.
  if (site.startsWith('[')) site = site.slice(1).split(']')[0];
  else if (site.indexOf(':') === site.lastIndexOf(':')) site = site.replace(/:\d*$/, '');
  site = site.replace(/^\.+|\.+$/g, '');
  if (!site || /\s/.test(site)) return '';
  if (/[*?]/.test(site) || site.includes(':')) return /^[a-z0-9.:*?_-]+$/.test(site) ? site : '';
  try {
    const { hostname } = new URL(`http://${site}`);
    return HOST_PATTERN.test(hostname) ? hostname : '';
  } catch {
    return '';
  }
}

/**
 * Why `source` is not a regular expression, in a few words ("unterminated
 * group"), or '' when it is one.
 *
 * @param {string} source
 * @returns {string}
 */
export function regExpError(source) {
  try {
    new RegExp(source);
    return '';
  } catch (error) {
    // The browser's sentence repeats the whole expression before the reason.
    const whole = error instanceof Error ? error.message : '';
    const reason = whole.slice(whole.lastIndexOf(': ') + 2).replace(/\.$/, '');
    return reason ? lowerFirst(reason) : 'it cannot be read';
  }
}

/**
 * @param {Server} server
 * @param {'server' | 'http' | 'https'} which  The main server, or the one for
 *   http:// or https:// sites.
 * @param {(field: string, detail: string) => void} add
 */
function checkServer(server, which, add) {
  const whose = which === 'server' ? "The server's" : `The ${which}:// server's`;
  const host = normalizeHost(server.host);
  if (!host) {
    add(`${which}.host`, `Enter ${lowerFirst(whose)} host.`);
  } else if (!HOST_PATTERN.test(host)) {
    const wanted = 'a bare host name or IP address (use Punycode for international names)';
    add(`${which}.host`, `${whose} host must be ${wanted}.`);
  }
  const port = Number(server.port);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    add(`${which}.port`, `${whose} port must be between 1 and 65535.`);
  }
}
