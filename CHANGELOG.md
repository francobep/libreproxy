# Changelog

All notable changes to LibreProxy are recorded here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and versions follow
[Semantic Versioning](https://semver.org/).

## [Unreleased]

First public version.

### Added

- Proxy server profiles: HTTP, HTTPS, SOCKS4 and SOCKS5, a separate server for `http://` and
  `https://` sites, a bypass list, and saved logins for HTTP and HTTPS proxies.
- PAC script profiles, pasted or downloaded from a URL with a scheduled refresh that keeps the
  last good copy when a download fails.
- Auto switch profiles: ordered rules by host wildcard, URL wildcard or URL regular expression,
  with a default profile and a rule tester.
- Toolbar popup to switch profile and to add a rule for the site in the current tab.
- Export and import of all profiles as one JSON file.

### Security

- Strict content security policy with Trusted Types: no inline script, no code or HTML from
  strings, no resources from outside the package.
- Everything read from storage or from an imported file is normalised before use; proxy hosts are
  restricted to host-name characters.
- Saved logins are sent only to the proxy with the exact host and port they were saved for.
- A warning when a PAC script would be downloaded over unencrypted `http://`.
- Imported files are size-limited and can never change which profile is active.
