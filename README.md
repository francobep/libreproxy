# LibreProxy

[![CI](https://github.com/francobep/libreproxy/actions/workflows/ci.yml/badge.svg)](https://github.com/francobep/libreproxy/actions/workflows/ci.yml)
[![CodeQL](https://github.com/francobep/libreproxy/actions/workflows/codeql.yml/badge.svg)](https://github.com/francobep/libreproxy/actions/workflows/codeql.yml)
[![OpenSSF Scorecard](https://api.scorecard.dev/projects/github.com/francobep/libreproxy/badge)](https://scorecard.dev/viewer/?uri=github.com/francobep/libreproxy)
[![Licence: GPL-3.0-or-later](https://img.shields.io/badge/licence-GPL--3.0--or--later-blue.svg)](LICENSE)

A proxy switcher for Chrome, Edge and other Chromium browsers, written to be read.

LibreProxy switches the browser's proxy in one click: fixed proxy servers, PAC scripts, and rules
that pick a proxy per site. It is free software, has no dependencies and no build step. The
[`extension/`](extension) folder of this repository is, file for file, what runs in your browser.

## What it does

- **Proxy server** profiles: HTTP, HTTPS, SOCKS4 or SOCKS5; optionally a different server for
  `http://` and `https://` sites; a bypass list; a username and password for HTTP and HTTPS proxies.
- **PAC script** profiles: pasted, or downloaded from a URL and refreshed on a schedule. If a
  refresh fails, the last good copy stays in use.
- **Auto switch** profiles: an ordered list of rules (host wildcard, URL wildcard, URL regular
  expression) that each pick a profile, plus a default. The options page can try a URL against
  the rules before you save.
- The toolbar popup switches profile in one click and, while an auto switch profile is active,
  adds a rule for the site in the current tab.
- **Export** and **Import** back up and restore every profile as one JSON file.

Until you pick a profile, LibreProxy leaves the browser's proxy settings alone.

## Why you can check it yourself

A proxy switcher decides where all of your traffic goes and may hold proxy passwords. This one is
built so that you do not have to take anyone's word for what it does.

| What we say                                                                                       | What holds us to it                                                                                                                            |
| ------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| What you read is what runs: no bundler, no minifier, no third-party code.                         | Releases are `extension/` zipped as it is. [`tools/verify.py`](tools/verify.py) compares any copy, even an installed one, with the source.     |
| It makes one kind of network request: downloading a PAC script from an address you typed.         | One `fetch` call, in [`background.js`](extension/background.js). The linter and [`tools/audit.py`](tools/audit.py) fail on a second one.       |
| No telemetry, no analytics, no account. Settings never leave the device.                          | There is no code for it, and the audit rejects every other network channel and synced storage.                                                 |
| Web pages cannot talk to it or load its files.                                                    | No content scripts, no web-accessible resources, no listener for outside messages. The audit rejects a manifest that adds one.                 |
| It cannot run code from a string, or turn a string into HTML.                                     | A strict content security policy and Trusted Types make the browser itself refuse. The tests try, and check that it does.                      |
| A saved password is only ever sent to the proxy it was saved for.                                 | [`findCredentials()`](extension/background.js) matches the exact host and port of a proxy challenge. The tests run it against real proxies.    |
| It uses 23 browser API calls, and they are listed.                                                | The list is in [`tools/audit.py`](tools/audit.py). A new API, a new permission or a wider policy fails CI until the list is changed in review. |
| Every release can be rebuilt by anyone, bit for bit, and is signed by the workflow that built it. | [`tools/package.py`](tools/package.py) is deterministic; releases carry a checksum and a build provenance attestation.                         |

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

| Permission                             | Why it is needed                                                                                |
| -------------------------------------- | ----------------------------------------------------------------------------------------------- |
| `proxy`                                | To set the browser's proxy. This is the whole point.                                            |
| `storage`                              | To keep your profiles, on this device only.                                                     |
| `alarms`                               | To refresh downloaded PAC scripts on the schedule you choose.                                   |
| `webRequest`, `webRequestAuthProvider` | To answer a proxy's login challenge with the username and password you saved for it.            |
| Access to all sites (`<all_urls>`)     | A proxy can ask for a login on a request to any site, and a PAC script can live at any address. |

[docs/PERMISSIONS.md](docs/PERMISSIONS.md) says exactly what each one is used for, and what it
would allow that LibreProxy does not do.

## Good to know

- **Passwords are stored unencrypted.** Browsers give extensions no secret store. Proxy passwords
  sit in the extension's local storage and appear as plain text in exported backups.
- **A PAC script is a program.** While a PAC profile is in use, on its own or as the target of an
  auto switch rule, it chooses the proxy for your requests and sees the address of each one. Only
  use scripts from a source you trust, and prefer `https://` addresses: LibreProxy warns when a
  script would be downloaded without encryption.
- **Rules see less on secure sites.** For `https://` pages Chrome shows a PAC script only
  `https://host/`, never the path, so URL rules cannot match on paths there.
- **Logins work for HTTP and HTTPS proxies only.** Chrome does not send a username and password to
  SOCKS proxies.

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
