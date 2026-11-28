# Changelog

All notable changes to LibreProxy are recorded here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and versions follow
[Semantic Versioning](https://semver.org/).

## [Unreleased]

First public version.

### Added

- Proxy server profiles: HTTP, HTTPS, SOCKS4 and SOCKS5, a separate server for `http://` and
  `https://` sites, and a bypass list.
- PAC script profiles: paste a script that picks the proxy.
- Auto switch profiles: ordered rules by host wildcard, URL wildcard or URL regular expression,
  with a default profile and a rule tester.
- Toolbar popup to switch profile and to add a rule for the site in the current tab.
- Export and import of all profiles as one JSON file.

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
- Imported files are size-limited and can never change which profile is active.
