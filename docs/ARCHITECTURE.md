# Architecture

LibreProxy is a Manifest V3 extension made of plain ES modules. There is no framework, no
dependency and no build step. This page explains how the pieces fit together.

## Files

```
extension/
  manifest.json        permissions, content security policy, entry points
  background.js        service worker: applies the mode in force, paints the icon
  lib/
    model.js           data shapes; normalises and validates everything that comes from outside
    pac.js             compiles rules and generates the PAC script of Auto mode
    proxy.js           turns the mode in force into the value chrome.proxy.settings expects
    store.js           reads storage (always through the normalisers)
    dom.js             the only code that creates DOM nodes, icons and links included
    icons.js           the drawings behind the icons: path data, nothing else
    links.js           every address outside the extension that a page links to
    base.css           shared styles
  popup/               toolbar popup: choose the mode, choose where the current site goes
  options/             options page: proxies, Auto rules, PAC scripts, backup, About
  icons/
```

## Words

- A **proxy** is a server with a name and a colour (type `fixed` in the code): one server,
  optionally another for `http://` or `https://` sites, and a list of sites that skip it.
- A **script** is a PAC script the user pasted (type `pac`).
- The **mode** is what is in force: Direct, Auto, System, or one proxy or script for everything.
  It is stored as `activeId`.
- A **rule** belongs to Auto mode: it sends the requests that match a pattern to a proxy, a
  script or Direct. Rules are an ordered list in the config, with one more choice for the sites
  that match none.

`lib/model.js` and `lib/pac.js` use no browser extension API. They are pure functions over plain
data, which is why the tests can exercise them directly.

## One direction of flow

```
 popup / options page                service worker                      browser
 --------------------                --------------                      -------
 edit a draft
 validateConfig()
 normalizeConfig()
 storage.local.set ---------------> storage.onChanged
                                     loadAll()  (normalises again)
                                     buildProxyConfig()
                                     proxy.settings.set ---------------> proxy stack
                                     action.setIcon / setTitle
```

The pages never set the proxy themselves. They write settings to storage; the service worker is
the only code that calls `proxy.settings.set`. So there is one place to read to know how a mode
becomes a proxy configuration (`applyProxy()` and `lib/proxy.js`), and it runs the same way
whether the change came from the popup, the options page, an import or a browser restart.

Everything that touches state in the service worker goes through one queue (`serial()`), so two
events that arrive together cannot interleave their reads and writes.

## Storage

All of it is `chrome.storage.local` (this device only) except the last line.

| Key                                            | Written by          | Content                                                                                |
| ---------------------------------------------- | ------------------- | -------------------------------------------------------------------------------------- |
| `config`                                       | options page, popup | `{ version, profiles, rules, defaultTarget }`. Shapes are documented in `lib/model.js` |
| `activeId`                                     | popup, options page | The mode in force. Missing means "System"                                              |
| `applyError`, `proxyError` (`storage.session`) | service worker      | Last error, for the popup. Gone when the browser closes                                |
| `intent` (`storage.session`)                   | popup               | What the options page should open: a new proxy, the rules, one rule, or "About"        |

Nothing read from storage is used as it is. `loadAll()` passes it through `normalizeConfig()`,
which drops unknown types, replaces malformed ids, bounds every string and list, restricts hosts
to host-name characters, and points dangling rule targets at "Direct".

## Modes

| Mode     | Becomes                                                                                    |
| -------- | ------------------------------------------------------------------------------------------ |
| Direct   | `{ mode: 'direct' }`                                                                       |
| System   | `proxy.settings.clear()`: the extension gives up control                                   |
| A proxy  | `{ mode: 'fixed_servers', rules }` with one server, or one per protocol, and a bypass list |
| A script | `{ mode: 'pac_script' }` with the pasted script as text, never as an address               |
| Auto     | `{ mode: 'pac_script' }` with a script generated by `buildAutoPac()`                       |

## Rules

`compileRule()` turns a rule into a regular expression and says what it is tested against:

- **Site** (`host`): the host name. `example.com` covers the site and everything under it, and
  `*.example.com` means the same; any other `*` is matched against the whole host name. Whatever
  is typed or pasted goes through `cleanSite()` first, which reduces an address to its host.
- **URL wildcard** (`url`) and **URL regex** (`regex`): the address. For `https://` pages the
  browser hands a PAC script the host only, so these can look at a path only on `http://` pages.

The first rule that matches decides. When the popup adds or changes a rule for the site in the
tab (`setRoute()`), it places it so that the choice takes effect: a new rule goes to the top,
but below rules for more specific hosts of the same site, which keep winning.

## Saying where a site goes

The popup ("This site") and the checker in the options page answer the same question: where
does this address go? Both ask `routeOf()` in `lib/pac.js`, which follows what the browser does
step by step: the rule that matches (`resolveAuto()`), then the skip list of the proxy that the
rule or the mode points at, checked with the very `pacBypass()` that the generated script runs.
It also knows what the browser does by itself: this device's own addresses (`localhost`,
`127.0.0.1` and the like) never go to a proxy, whatever the settings say. The tests compare
its answers with real requests, in Auto mode and with one proxy for every site.

## The generated PAC script

The browser takes one PAC script, so the rules of Auto mode are compiled into one. Its shape:

```js
var __libreProxy = (function () {
  function pacBypass(b, url, host) {
    /* bypass list matching, copied from lib/pac.js */
  }
  var __lpTargets = [
    /* one function (url, host) per proxy or script that a rule or the last choice points at */
  ];
  var __lpRules = [
    [0, new RegExp('^(?:.*\\.)?example\\.com$', 'i'), 1], // [test the URL?, pattern, target index]
  ];
  return function (url, host) {
    /* first matching rule wins; otherwise the default target */
  };
})();
function FindProxyForURL(url, host) {
  return __libreProxy(url, host);
}
```

- Every rule is compiled to a regular expression by `compileRule()`. The address checker in the
  options page and the popup (`resolveAuto()`) use the same function, so what they show and what
  the script does cannot disagree.
- A proxy becomes a function that applies its bypass list and returns `"PROXY host:port"` (or
  `HTTPS`, `SOCKS`, `SOCKS5`).
- A pasted script is embedded in its own function scope and its `FindProxyForURL` is
  called. The scope keeps names apart; it is not a security boundary (see
  [THREAT-MODEL.md](THREAT-MODEL.md)).
- User-controlled strings (patterns, hosts, bypass entries) enter the script only through
  `JSON.stringify()`.
- The result is escaped to pure ASCII, which `chrome.proxy` requires.

## The service worker's events

| Event                              | What happens                   |
| ---------------------------------- | ------------------------------ |
| `runtime.onInstalled`, `onStartup` | Apply the stored mode          |
| `storage.onChanged`                | Apply again                    |
| `proxy.onProxyError`               | Record the error for the popup |

When applying a mode fails, or when the browser takes the setting but something else (another
extension, a policy) is in control of the proxy at that moment, the worker records why for the
popup and paints the toolbar icon red and crossed out, with a title that says the mode is not in
use. Control taken by something else later is seen the next time a mode is applied; the popup
checks it each time it opens.

Of a proxy error the worker keeps the browser's error code and nothing else: the longer
description can quote the address a PAC script failed on.

There is no request listener. The worker never sees a request, and a proxy that asks for a login
is answered by the browser's own prompt, not by LibreProxy.

## Pages

Both pages build their interface with `h()` from `lib/dom.js`; the HTML files contain only static
structure and a module script tag.

- **Options page.** A list on the left (the mode in use, Auto rules, proxies, scripts, backup,
  About) and one page on the right. Edits go into a draft. Nothing reaches storage, and so the
  browser's proxy settings, until "Save changes" passes `validateConfig()`, whose problems are
  shown at the box they are about. The mode in use is always read from what is saved, never
  from the draft, and putting a mode in use writes the mode and nothing else: while there are
  unsaved edits only Direct and System can be chosen. A write the browser refuses changes
  nothing on the page and is reported (`store()`). While there is no proxy it opens on the first steps. One
  line (`say()`) tells what just happened after every change of state.
- **Popup.** The list of modes; choosing one writes `activeId`. Below it, the site in the
  current tab: where it goes now and why, and the rule for it in Auto mode, as one button per
  proxy or as a list when there are many, which writes a rule straight to storage. The tab's
  address comes through the `activeTab` permission, so it is there only when the popup was
  opened by a click on the toolbar button; without it that part of the popup stays hidden.
- **About** (`options/about.js`). The version (from the manifest), what the extension does,
  what the browser keeps it from doing, what only its code keeps it from doing, what it
  stores, and links to the project's pages. A link is made by `link()` in `lib/dom.js` from an
  address in `lib/links.js`; see [PERMISSIONS.md](PERMISSIONS.md).

Drawing a page anew replaces its controls, so both pages remember which control had the
keyboard focus (`focusPath()`) and give it back afterwards.

## Types

The code is JavaScript with JSDoc types. `npm run typecheck` runs the TypeScript compiler over it
in strict mode without emitting anything, so the types are checked but there is still no build.
