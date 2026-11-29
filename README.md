# LibreProxy

[![CI](https://github.com/francobep/libreproxy/actions/workflows/ci.yml/badge.svg)](https://github.com/francobep/libreproxy/actions/workflows/ci.yml)
[![CodeQL](https://github.com/francobep/libreproxy/actions/workflows/codeql.yml/badge.svg)](https://github.com/francobep/libreproxy/actions/workflows/codeql.yml)
[![OpenSSF Scorecard](https://api.scorecard.dev/projects/github.com/francobep/libreproxy/badge)](https://scorecard.dev/viewer/?uri=github.com/francobep/libreproxy)
[![Licence: GPL-3.0-or-later](https://img.shields.io/badge/licence-GPL--3.0--or--later-blue.svg)](LICENSE)

A proxy switcher for Chrome, Edge and other Chromium browsers, written to be read.

LibreProxy switches the browser's proxy in one click: all traffic through a proxy, none, or a
proxy chosen site by site. It is free software, has no dependencies and no build step. The
[`extension/`](extension) folder of this repository is, file for file, what runs in your browser.

## What it does

- **Modes**, chosen from the toolbar button: **Direct** (no proxy), **Auto** (each site goes
  where your rules say), one of your proxies for everything, or **System** (the browser's own
  settings).
- **Auto mode**: rules that send a site and everything under it, a URL wildcard or a URL regular
  expression through a proxy, a script or Direct. Every other site goes where you say. The first
  rule that matches decides.
- **One click per site**: the popup shows where the site in the current tab goes and lets you
  send it through any of your proxies, for that host or for a site above it, and reload the tab.
- **Proxies**: HTTP, HTTPS, SOCKS4 or SOCKS5; optionally a different server for `http://` and
  `https://` sites; a list of sites that skip the proxy. Paste `host:port` or
  `socks5://host:port` and the fields fill themselves.
- **Auto rules** in the options page: reorder, switch off, paste many sites at once, and check
  any URL or site against the rules as you type. The answer is the one the browser will give,
  each proxy's skip list included.
- **PAC scripts**: paste a script that picks the proxy. LibreProxy never downloads one.
- **Save backup** and **Restore backup** keep and bring back everything as one JSON file.
- **About**, in the options page: the version, what the extension does, what the browser keeps
  it from doing and what only its code keeps it from doing, what it
  stores, and links to the source and to where problems are reported.
- A keyboard shortcut opens the popup: Alt+Shift+P unless you change it on the browser's
  extension shortcuts page.

Until you choose a mode, LibreProxy leaves the browser's proxy settings alone.

## Why you can check it yourself

A proxy switcher decides where all of your traffic goes. This one is built so that you do not
have to take anyone's word for what it does.

| What we say                                                                                       | What holds us to it                                                                                                                                           |
| ------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| What you read is what runs: no bundler, no minifier, no third-party code.                         | Releases are `extension/` zipped as it is. [`tools/verify.py`](tools/verify.py) compares any copy, even an installed one, with the source.                    |
| It makes no network request, ever. The only way out is a link you click, to this project's pages. | The content security policy makes the browser refuse any request; the tests try. What that policy does not cover (links, new tabs, WebRTC) the audit forbids. |
| No telemetry, no analytics, no account. Settings never leave the device.                          | There is no code for it, and [`tools/audit.py`](tools/audit.py) rejects every network channel and synced storage.                                             |
| Web pages cannot talk to it or load its files.                                                    | No content scripts, no web-accessible resources, no listener for outside messages. The audit rejects a manifest that adds one.                                |
| It cannot run code from a string, or turn a string into HTML.                                     | A strict content security policy and Trusted Types make the browser itself refuse. The tests try, and check that it does.                                     |
| It stores no username or password, and sends none.                                                | A server is a protocol, a host and a port ([`normalizeServer()`](extension/lib/model.js) drops the rest). The tests use a proxy that asks for a login.        |
| It has access to no site, and sees no request.                                                    | No host permission and no request listener; the audit rejects both. The tests check that only your click on the toolbar button reveals a tab's address.       |
| It uses 17 browser API calls, and they are listed.                                                | The list is in [`tools/audit.py`](tools/audit.py). A new API, a new permission or a wider policy fails CI until the list is changed in review.                |
| Every release can be rebuilt by anyone, bit for bit, and is signed by the workflow that built it. | [`tools/package.py`](tools/package.py) is deterministic; releases carry a checksum and a build provenance attestation.                                        |

If you want to review the code, start with [docs/AUDIT.md](docs/AUDIT.md): it gives a reading
order, says where each sensitive thing lives, and shows how to verify a release. The limits of
all this are written down too, in [docs/THREAT-MODEL.md](docs/THREAT-MODEL.md).

## Install

1. Get the code: clone this repository, or download and unzip a release archive from the
   [releases page](https://github.com/francobep/libreproxy/releases).
2. Open `chrome://extensions` (or `edge://extensions`) and turn on **Developer mode**.
3. Choose **Load unpacked** and pick the `extension/` folder (or the folder you unzipped).

It needs Chrome or Edge 120 or newer.

## Permissions

| Permission  | Why it is needed                                                                                                                                |
| ----------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| `proxy`     | To set the browser's proxy. This is the whole point.                                                                                            |
| `storage`   | To keep your proxies and rules, on this device only.                                                                                            |
| `activeTab` | So that the popup can read the address of the current tab, after you click the toolbar button, to show where that site goes and let you choose. |

LibreProxy asks for access to no site. [docs/PERMISSIONS.md](docs/PERMISSIONS.md) says exactly
what each permission is used for, and what it would allow that LibreProxy does not do.

## Good to know

- **Proxy logins are left to the browser.** LibreProxy stores no username or password. When an
  HTTP or HTTPS proxy asks for a login, the browser asks you for it with its own prompt, and
  LibreProxy takes no part in that. Chrome does not send a username and password to SOCKS proxies.
- **A site rule covers the site and everything under it.** `example.com` also matches
  `www.example.com` and `a.b.example.com`, but not `badexample.com`. Rules are checked from the
  top, and a choice made in the popup for a more specific host keeps winning over one for the
  site above it.
- **A proxy's skip list always applies.** A site on the list of the proxy that a rule or the
  mode points at goes Direct, and the popup and the checker say so. The browser also never sends
  this device's own addresses, such as `localhost`, to a proxy.
- **Restoring a backup can change routes at once.** It never puts a mode of its choosing in use,
  but while Auto is in use the rules in the file decide as soon as you confirm, and the dialog
  says so.
- **A PAC script is a program.** While a script is in use, for everything or as the target of an
  Auto rule, it chooses the proxy for your requests and sees the address of each one. Only
  paste scripts from a source you trust. LibreProxy never downloads a script, so one cannot change
  unless you paste a new version.
- **Rules see less on secure sites.** For `https://` pages Chrome shows a PAC script only
  `https://host/`, never the path, so URL rules cannot match on paths there.

## Development

The extension needs nothing: edit a file, reload it in the browser. The checks need Python 3.10+
and Chrome or Edge; the linter, type checker and formatter need Node 24.

```sh
python3 tests/run.py                 # end-to-end tests in a real browser (--browser edge)
python3 tools/audit.py               # the security promises above, checked against the source
npm ci && npm run check              # ESLint, TypeScript (checks the JSDoc types), Prettier
python3 tools/package.py             # dist/libreproxy-<version>.zip, reproducible
```

`package.json` lists development tools only. Nothing from `node_modules` is ever part of the
extension. See [CONTRIBUTING.md](CONTRIBUTING.md).

## Documentation

- [docs/AUDIT.md](docs/AUDIT.md): how to review the code and verify a release
- [docs/THREAT-MODEL.md](docs/THREAT-MODEL.md): what is defended, what is not, and why
- [docs/PERMISSIONS.md](docs/PERMISSIONS.md): every permission and every browser API in use
- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md): how the pieces fit together
- [docs/RELEASING.md](docs/RELEASING.md): how a release is made
- [docs/STORE-SUBMISSION.md](docs/STORE-SUBMISSION.md): browser store requirements and form answers
- [PRIVACY.md](PRIVACY.md): what data is handled (none leaves your device)
- [SECURITY.md](SECURITY.md): how to report a vulnerability
- [CHANGELOG.md](CHANGELOG.md)

## Licence and origins

GPL-3.0-or-later; see [LICENSE](LICENSE).

LibreProxy was written from scratch. It covers the core of what
[ZeroOmega](https://github.com/zero-peak/ZeroOmega) and SwitchyOmega do, and contains no code,
names or artwork from them.
