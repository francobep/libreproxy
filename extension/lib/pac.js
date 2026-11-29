// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 The LibreProxy authors
//
// Turns the rules of Auto mode into a PAC script, and answers "where would
// this address go?" for the options page and the popup. Both paths go through
// compileRule(), so they cannot drift apart.
//
// How user input reaches the generated script:
//   - patterns, hosts and bypass entries are embedded with JSON.stringify(),
//     so they are always data, never code;
//   - the script of a PAC profile is embedded as code, on purpose: it is a
//     program the user chose to run. It shares one sandbox with the rest of
//     the generated script, so it must be trusted like any PAC script (see
//     docs/THREAT-MODEL.md).

import { DIRECT_PROFILE, cleanSite, findProfile } from './model.js';

/**
 * @typedef {import('./model.js').Server} Server
 * @typedef {import('./model.js').Rule} Rule
 * @typedef {import('./model.js').Profile} Profile
 * @typedef {import('./model.js').FixedProfile} FixedProfile
 * @typedef {import('./model.js').AutoRules} AutoRules
 * @typedef {import('./model.js').Config} Config
 */

/**
 * A compiled rule.
 *
 * @typedef {object} CompiledRule
 * @property {'host' | 'url'} on  What the expression is tested against.
 * @property {string} source  Regular expression source.
 * @property {string} flags
 */

/**
 * A parsed bypass list, before it is written into a PAC script.
 *
 * @typedef {object} CompiledBypass
 * @property {boolean} local  The list contains <local>.
 * @property {{ source: string, scheme: string, port: number }[]} hosts
 * @property {[base: number, bits: number][]} cidrs  IPv4 blocks.
 */

/**
 * The same list as pacBypass() sees it inside the PAC script.
 *
 * @typedef {object} PacBypassTable
 * @property {boolean} local
 * @property {[pattern: RegExp, scheme: string, port: number][]} hosts
 * @property {[base: number, bits: number][]} cidrs
 */

/** @type {Readonly<Record<import('./model.js').Scheme, string>>} */
const PAC_KEYWORD = { http: 'PROXY', https: 'HTTPS', socks4: 'SOCKS', socks5: 'SOCKS5' };
const DIRECT_TARGET = 'function () { return "DIRECT"; }';

/**
 * "PROXY host:port" style entry for one server.
 *
 * @param {Server} server
 * @returns {string}
 */
export function pacServer(server) {
  const host = server.host.includes(':') ? `[${server.host}]` : server.host;
  return `${PAC_KEYWORD[server.scheme]} ${host}:${server.port}`;
}

/**
 * chrome.proxy rejects PAC data that is not pure ASCII. A \uXXXX escape means
 * the same thing in strings, regular expressions, identifiers and comments,
 * so escaping every other character keeps the script's behaviour.
 *
 * @param {string} source
 * @returns {string}
 */
export function toAscii(source) {
  // Without the "u" flag a class matches single UTF-16 code units, so this
  // covers everything outside ASCII, astral characters included.
  return source.replace(
    /[\u0080-￿]/g,
    (ch) => '\\u' + ch.charCodeAt(0).toString(16).padStart(4, '0'),
  );
}

/**
 * Converts a pattern with * and ? wildcards into regular expression source.
 *
 * @param {string} pattern
 * @returns {string}
 */
export function wildcardToRegExpSource(pattern) {
  // Escape everything that is special in a regular expression except the two
  // wildcards, then translate those.
  const escaped = pattern.replace(/[\\^$.|+()[\]{}/-]/g, '\\$&');
  return escaped.replace(/\*/g, '.*').replace(/\?/g, '.');
}

/**
 * @param {string} source
 * @returns {boolean}
 */
function isRegExp(source) {
  try {
    new RegExp(source);
    return true;
  } catch {
    return false;
  }
}

/**
 * Compiles one rule. Returns null when the rule cannot match anything (empty
 * or invalid pattern).
 *
 * A site rule covers the site and everything under it, which is what people
 * mean: "example.com" matches example.com, www.example.com and
 * a.b.example.com, but not badexample.com. "*.example.com" means the same.
 * Any other use of * or ? is matched against the whole host name.
 *
 * @param {Rule} rule
 * @returns {CompiledRule | null}
 */
export function compileRule(rule) {
  const pattern = rule.pattern.trim();
  if (!pattern) return null;
  if (rule.kind === 'regex') {
    return isRegExp(pattern) ? { on: 'url', source: pattern, flags: '' } : null;
  }
  if (rule.kind === 'url') {
    return { on: 'url', source: `^${wildcardToRegExpSource(pattern)}$`, flags: 'i' };
  }
  const site = cleanSite(pattern);
  if (!site) return null;
  const bare = site.startsWith('*.') ? site.slice(2) : site;
  if (!/[*?]/.test(bare)) {
    return { on: 'host', source: `^(?:.*\\.)?${wildcardToRegExpSource(bare)}$`, flags: 'i' };
  }
  return { on: 'host', source: `^${wildcardToRegExpSource(site)}$`, flags: 'i' };
}

/**
 * Parses a bypass list into the pieces pacBypass() needs. Follows Chrome's own
 * bypass syntax: [scheme://]host[:port] with wildcards, ".suffix", IPv4 CIDR
 * blocks and <local>. Entries a PAC script cannot express (IPv6 CIDR blocks,
 * other <...> keywords) are skipped.
 *
 * @param {readonly string[]} list
 * @returns {CompiledBypass}
 */
export function compileBypass(list) {
  /** @type {CompiledBypass} */
  const out = { local: false, hosts: [], cidrs: [] };
  for (const raw of list) {
    let entry = String(raw).trim().toLowerCase();
    if (!entry) continue;
    if (entry === '<local>') {
      out.local = true;
      continue;
    }
    if (entry.startsWith('<')) continue;

    let scheme = '';
    const separator = entry.indexOf('://');
    if (separator > 0) {
      scheme = entry.slice(0, separator);
      entry = entry.slice(separator + 3);
    }

    const cidr = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})\/(\d{1,2})$/.exec(entry);
    if (cidr) {
      const [a, b, c, d, bits] = cidr.slice(1).map(Number);
      if (a <= 255 && b <= 255 && c <= 255 && d <= 255 && bits <= 32) {
        out.cidrs.push([((a << 24) | (b << 16) | (c << 8) | d) >>> 0, bits]);
      }
      continue;
    }
    if (entry.includes('/')) continue;

    let host = entry;
    let port = 0;
    if (entry.startsWith('[')) {
      const close = entry.indexOf(']');
      if (close < 0) continue;
      host = entry.slice(1, close);
      const rest = entry.slice(close + 1);
      if (/^:\d+$/.test(rest)) port = Number(rest.slice(1));
      else if (rest) continue;
    } else {
      const withPort = /^([^:]*):(\d+)$/.exec(entry);
      if (withPort) {
        host = withPort[1];
        port = Number(withPort[2]);
      }
    }
    if (!host) continue;
    if (host.startsWith('.')) host = '*' + host;
    out.hosts.push({ source: `^${wildcardToRegExpSource(host)}$`, scheme, port });
  }
  return out;
}

/**
 * Runs inside the generated PAC script: its source is embedded with
 * Function.prototype.toString(). It must stay self-contained (no imports, no
 * closures, nothing but its arguments).
 *
 * @param {PacBypassTable} b
 * @param {string} url
 * @param {string} rawHost
 * @returns {boolean}
 */
export function pacBypass(b, url, rawHost) {
  let host = rawHost.toLowerCase();
  if (host.charAt(0) === '[') host = host.slice(1, -1);
  if (b.local && host.indexOf('.') < 0 && host.indexOf(':') < 0) return true;

  const scheme = url.substring(0, url.indexOf(':')).toLowerCase();
  let authority = url.substring(url.indexOf('://') + 3).split('/')[0];
  authority = authority.substring(authority.lastIndexOf('@') + 1);
  const explicit = /:(\d+)$/.exec(authority);
  let port = -1;
  if (explicit) port = parseInt(explicit[1], 10);
  else if (scheme === 'http' || scheme === 'ws') port = 80;
  else if (scheme === 'https' || scheme === 'wss') port = 443;
  else if (scheme === 'ftp') port = 21;

  for (let i = 0; i < b.hosts.length; i++) {
    const entry = b.hosts[i];
    if (entry[1] && entry[1] !== scheme) continue;
    if (entry[2] && entry[2] !== port) continue;
    if (entry[0].test(host)) return true;
  }

  if (b.cidrs.length) {
    const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
    if (m) {
      const n = ((+m[1] << 24) | (+m[2] << 16) | (+m[3] << 8) | +m[4]) >>> 0;
      for (let i = 0; i < b.cidrs.length; i++) {
        const block = b.cidrs[i];
        if (block[1] === 0 || (n ^ block[0]) >>> (32 - block[1]) === 0) return true;
      }
    }
  }
  return false;
}

/**
 * @param {FixedProfile} profile
 * @returns {string}  Source of an expression that evaluates to function (url, host).
 */
function fixedTarget(profile) {
  const fallback = pacServer(profile.proxy);
  const http = profile.overrides.http ? pacServer(profile.overrides.http) : fallback;
  const https = profile.overrides.https ? pacServer(profile.overrides.https) : fallback;
  const bypass = compileBypass(profile.bypass);
  const hosts = bypass.hosts
    .map(
      (entry) =>
        `[new RegExp(${JSON.stringify(entry.source)},"i"),${JSON.stringify(entry.scheme)},${Number(entry.port)}]`,
    )
    .join(',');
  const cidrs = bypass.cidrs.map(([base, bits]) => `[${Number(base)},${Number(bits)}]`).join(',');
  return [
    '(function () {',
    `var b = {local:${bypass.local ? 'true' : 'false'},hosts:[${hosts}],cidrs:[${cidrs}]};`,
    'return function (url, host) {',
    '  if (pacBypass(b, url, host)) return "DIRECT";',
    '  var s = url.substring(0, url.indexOf(":")).toLowerCase();',
    `  if (s === "http" || s === "ws") return ${JSON.stringify(http)};`,
    `  if (s === "https" || s === "wss") return ${JSON.stringify(https)};`,
    `  return ${JSON.stringify(fallback)};`,
    '};',
    '})()',
  ].join('\n');
}

/**
 * A nested PAC script gets its own function scope so that its
 * FindProxyForURL and helpers do not collide with ours or with another
 * nested script. This is tidiness, not a security boundary.
 *
 * @param {string} script
 * @returns {string}
 */
function pacTarget(script) {
  return [
    '(function () {',
    script,
    ';return typeof FindProxyForURL === "function" ? FindProxyForURL : function () { return "DIRECT"; };',
    '})()',
  ].join('\n');
}

/**
 * @param {Profile | null} profile
 * @returns {string}
 */
function targetSource(profile) {
  if (profile?.type === 'fixed') return fixedTarget(profile);
  if (profile?.type === 'pac' && profile.script.trim()) return pacTarget(profile.script);
  return DIRECT_TARGET;
}

/**
 * Builds the PAC script of Auto mode.
 *
 * @param {AutoRules} profile
 * @param {(id: string) => Profile | null} lookup
 * @returns {string}  Pure ASCII PAC script.
 */
export function buildAutoPac(profile, lookup) {
  /** @type {string[]} */
  const targets = [];
  /** @type {Map<string, number>} */
  const indexById = new Map();
  /** @param {string} id */
  const ref = (id) => {
    let index = indexById.get(id);
    if (index === undefined) {
      index = targets.length;
      indexById.set(id, index);
      targets.push(targetSource(lookup(id)));
    }
    return index;
  };

  const rules = [];
  for (const rule of profile.rules) {
    if (!rule.enabled) continue;
    const compiled = compileRule(rule);
    if (!compiled) continue;
    const regexp = `new RegExp(${JSON.stringify(compiled.source)},${JSON.stringify(compiled.flags)})`;
    rules.push(`[${compiled.on === 'url' ? 1 : 0},${regexp},${ref(rule.target)}]`);
  }
  const fallback = ref(profile.defaultTarget);

  return toAscii(
    [
      'var __libreProxy = (function () {',
      pacBypass.toString(),
      `var __lpTargets = [\n${targets.join(',\n')}\n];`,
      `var __lpRules = [\n${rules.join(',\n')}\n];`,
      'return function (url, host) {',
      // An IPv6 address may arrive in brackets; site rules are written without.
      '  var name = host.charAt(0) === "[" ? host.slice(1, -1) : host;',
      '  for (var i = 0; i < __lpRules.length; i++) {',
      '    var rule = __lpRules[i];',
      '    if (rule[1].test(rule[0] ? url : name)) return __lpTargets[rule[2]](url, host);',
      '  }',
      `  return __lpTargets[${fallback}](url, host);`,
      '};',
      '})();',
      'function FindProxyForURL(url, host) { return __libreProxy(url, host); }',
    ].join('\n'),
  );
}

/**
 * An address as the browser hands it to proxy rules: for https:// and wss://
 * only the origin is visible, never the path or query.
 *
 * @param {string} rawUrl
 * @returns {{ host: string, seen: string } | null}  Null when it is not an
 *   address. `host` has no brackets around an IPv6 address.
 */
function asRulesSeeIt(rawUrl) {
  let url;
  try {
    url = new URL(rawUrl);
  } catch {
    return null;
  }
  const hidesPath = url.protocol === 'https:' || url.protocol === 'wss:';
  const seen = hidesPath
    ? `${url.protocol}//${url.host}/`
    : `${url.protocol}//${url.host}${url.pathname}${url.search}`;
  return { host: url.hostname.replace(/^\[|\]$/g, ''), seen };
}

/**
 * Which rule an address hits in Auto mode. Mirrors what the browser hands to
 * a PAC script (see asRulesSeeIt()).
 *
 * @param {AutoRules} profile
 * @param {string} rawUrl
 * @returns {{ index: number, target: string } | null}  index -1 means no rule
 *   matched and the default applies; null means the address cannot be parsed.
 */
export function resolveAuto(profile, rawUrl) {
  const address = asRulesSeeIt(rawUrl);
  if (!address) return null;
  for (const [index, rule] of profile.rules.entries()) {
    if (!rule.enabled) continue;
    const compiled = compileRule(rule);
    if (!compiled) continue;
    const subject = compiled.on === 'url' ? address.seen : address.host;
    if (new RegExp(compiled.source, compiled.flags).test(subject)) {
      return { index, target: rule.target };
    }
  }
  return { index: -1, target: profile.defaultTarget };
}

/**
 * Whether the browser reaches this host directly whatever proxy is set: the
 * device's own names and addresses, and link-local addresses. The browser
 * does this by itself, for fixed servers and for PAC scripts alike (the
 * tests check it against the real thing).
 *
 * @param {string} host  Without brackets.
 * @returns {boolean}
 */
function isOwnAddress(host) {
  const name = host.toLowerCase().replace(/\.$/, '');
  if (name === 'localhost' || name.endsWith('.localhost')) return true;
  if (/^127\.\d+\.\d+\.\d+$/.test(name) || /^169\.254\.\d+\.\d+$/.test(name)) return true;
  return name === '::1' || /^fe[89ab][0-9a-f]:/.test(name);
}

/**
 * Whether a proxy's own skip list sends this address direct. It runs the
 * very function the generated PAC script runs, over the same parsed list.
 *
 * @param {FixedProfile} profile
 * @param {{ host: string, seen: string }} address
 * @returns {boolean}
 */
function onSkipList(profile, address) {
  const { local, hosts, cidrs } = compileBypass(profile.bypass);
  /** @type {PacBypassTable['hosts']} */
  const patterns = hosts.map(({ source, scheme, port }) => [new RegExp(source, 'i'), scheme, port]);
  return pacBypass({ local, hosts: patterns, cidrs }, address.seen, address.host);
}

/**
 * Where a request ends up, and how that was decided.
 *
 * @typedef {object} Route
 * @property {Profile} to  A proxy, a script, Direct or System.
 * @property {number} rule  The Auto rule that decided, counted from 0, or -1.
 * @property {'' | 'list' | 'own'} skipped  Why it goes direct although a proxy
 *   was chosen: the address is on that proxy's skip list, or it is one of
 *   this device's own addresses, which the browser never sends to a proxy.
 * @property {Profile | null} past  The proxy or script that was skipped.
 * @property {string} seen  The address as proxy rules see it.
 */

/**
 * Where a request for an address goes while `mode` is in force: the answer
 * the address checker and the popup show. It follows the generated PAC
 * script and the browser's fixed-server settings step by step, skip lists
 * included, so that what the interface says is what happens.
 *
 * @param {Config} config
 * @param {Profile} mode  The mode in force.
 * @param {string} rawUrl
 * @returns {Route | null}  Null when `rawUrl` is not an address.
 */
export function routeOf(config, mode, rawUrl) {
  const address = asRulesSeeIt(rawUrl);
  if (!address) return null;
  const { seen } = address;
  /** @type {Route} */
  const plain = { to: mode, rule: -1, skipped: '', past: null, seen };
  if (mode.type === 'direct' || mode.type === 'system') return plain;

  let chosen = mode;
  let rule = -1;
  if (mode.type === 'auto') {
    const hit = resolveAuto(config, rawUrl);
    if (!hit) return null;
    rule = hit.index;
    chosen = findProfile(config, hit.target) ?? DIRECT_PROFILE;
    if (chosen.type === 'direct') return { ...plain, to: chosen, rule };
  }
  // "<-loopback>" in a list given to the browser switches its own exception
  // off. A PAC script has no such list, so in Auto mode it always applies.
  const keepsOwn = mode.type === 'fixed' && mode.bypass.includes('<-loopback>');
  if (isOwnAddress(address.host) && !keepsOwn) {
    return { to: DIRECT_PROFILE, rule, skipped: 'own', past: chosen, seen };
  }
  if (chosen.type === 'fixed' && onSkipList(chosen, address)) {
    return { to: DIRECT_PROFILE, rule, skipped: 'list', past: chosen, seen };
  }
  return { ...plain, to: chosen, rule };
}
