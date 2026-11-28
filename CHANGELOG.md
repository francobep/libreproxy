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
- First steps in the options page and in the popup while there is no proxy yet.
- A keyboard shortcut that opens the popup.
- Export and import of everything as one JSON file.

### Security

- Strict content security policy with Trusted Types: no inline script, no code or HTML from
  strings, no resources from outside the package.
- Everything read from storage or from an imported file is normalised before use; proxy hosts are
  restricted to host-name characters.
- No username or password is stored, asked for or sent: when a proxy asks for a login, the
  browser's own prompt handles it.
- No access to sites and no request listener. The popup reads the address of the current tab
  through `activeTab`, only after a click on the toolbar button.
- The extension makes no network request: the content security policy allows no connection, and
  PAC scripts are only ever pasted, never downloaded.
- Imported files are size-limited and can never change the mode that is in force.
