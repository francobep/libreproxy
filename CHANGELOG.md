# Changelog

All notable changes to LibreProxy are recorded here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and versions follow
[Semantic Versioning](https://semver.org/).

## [Unreleased]

First public version.

### Added

- Modes chosen from the toolbar popup: Direct, Auto, one proxy or script for everything, or
  System.
- Proxies: HTTP, HTTPS, SOCKS4 and SOCKS5, a separate server for `http://` and
  `https://` sites, and a bypass list.
- PAC scripts: paste a script that picks the proxy.
- Auto mode: ordered rules by site (the site and everything under it), URL wildcard or URL
  regular expression, a choice for every other site, an address checker, and pasting many sites
  at once.
- One click per site: the popup shows where the site in the current tab goes and sends it
  through any proxy, for that host or a site above it, then offers to reload the tab.
- First steps in the options page and in the popup while there is no proxy yet, and, on a
  proxy that nothing uses yet, the two ways to use it.
- A keyboard shortcut that opens the popup.
- Saving and restoring everything as one JSON backup file.
- "About" in the options page: the version, what the extension does, what the browser keeps it
  from doing, what only its code keeps it from doing, what it stores, and links to the source,
  the documents and the list of issues. The popup and the
  options page show the version.
- The options page names the mode in use, from what is saved and never from unsaved edits, and
  can stop it (Direct, System) or put the open proxy, script or the Auto rules in use.
- A line that says what just happened after every change: saved, in use, restored.
- Answers that match what the browser does: the popup and the checker apply the skip list of
  the proxy a rule or the mode points at, and know that the browser never sends this device's
  own addresses to a proxy.
- Problems are shown at the box they are about, in plain words.
- A page of the options that is opened starts at its top.
- Keyboard and screen reader support: the focus stays where it was after every change, every
  control has a name, errors and changes of state are announced, and the options page reflows
  to one column in a narrow window.

### Security

- Strict content security policy with Trusted Types: no inline script, no code or HTML from
  strings, no resources from outside the package.
- Everything read from storage or from an imported file is normalised before use; proxy hosts are
  restricted to host-name characters.
- No username or password is stored, asked for or sent: when a proxy asks for a login, the
  browser's own prompt handles it.
- No access to sites and no request listener. The popup reads the address of the current tab
  through `activeTab`, only after a click on the toolbar button.
- The extension makes no network request: the content security policy allows none, the audit
  forbids what that policy does not cover (WebRTC, windows opened by code), and PAC scripts are
  only ever pasted, never downloaded.
- The audit is tested: `tests/audit_catches.py` makes some thirty forbidden changes to a copy
  of the project and expects the audit to fail on each.
- A release tag whose signature cannot be verified publishes nothing.
- Restored files are size-limited, must be named `.json`, and can never put a mode of their
  choosing in use. When restoring changes what the mode in use does (the rules of Auto, or the
  proxy in use itself), the confirmation says so.
- Links out of the extension are made in one place, accept only `https://` addresses, and may
  lead only to the project's own pages: the audit holds the list.
- When a mode cannot be applied, the toolbar icon and its title show the failure instead of the
  mode that was asked for.
