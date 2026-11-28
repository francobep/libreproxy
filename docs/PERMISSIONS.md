# Permissions and browser APIs

This page lists everything LibreProxy asks the browser for, why, and what each permission would
allow that LibreProxy does not do. The lists are enforced: [`tools/audit.py`](../tools/audit.py)
holds the same permissions and the same API calls, and CI fails if the code and the lists disagree.

## Permissions

### `proxy`

Lets an extension set the browser's proxy configuration.

- **Used for:** applying the profile you pick (`applyProxy()` in
  [`background.js`](../extension/background.js)), and reading who controls the proxy settings so
  the popup can warn when another extension or a policy does.
- **Calls:** `proxy.settings.set`, `proxy.settings.clear`, `proxy.settings.get`,
  `proxy.onProxyError`.

### `storage`

Lets an extension keep data in the browser profile.

- **Used for:** your profiles and the active profile (`storage.local`); the last error to show
  in the popup (`storage.session`, cleared when the browser closes).
- **Not used:** `storage.sync`. Settings can hold proxy passwords, so they are never synced to an
  account. The linter and the audit reject any use of it.

### `webRequest` and `webRequestAuthProvider`

Together they let an extension answer HTTP authentication challenges.

- **Used for:** one listener, `webRequest.onAuthRequired`. When a _proxy_ asks for a login,
  LibreProxy answers with the username and password saved for that exact host and port.
  Challenges from web sites are passed through untouched.
- **What this permission would also allow:** with access to all sites, `webRequest` can observe
  the address and headers of every request. LibreProxy registers no other `webRequest` listener.
  This is the most important thing for a reviewer to confirm, and the audit pins it: the only
  allowed call is `webRequest.onAuthRequired.addListener`.

### Access to all sites (`<all_urls>`)

- **Needed because:**
  1. the browser only delivers a proxy's login challenge to an extension that has access to the
     site being requested, and a proxy can challenge on any request;
  2. the popup reads the address of the current tab to suggest a rule for it.
- **Not used for:** reading or changing pages. LibreProxy has no content scripts and does not ask
  for the `scripting`, `tabs`, `cookies`, `history` or `debugger` permissions, so it cannot inject
  code into a page or read its content.
- **Not used for:** network requests. Access to a site would let an extension fetch from it;
  LibreProxy's content security policy has no `connect-src`, so the browser refuses any connection
  from its pages and its service worker.

## Every browser API call

This is the complete list, grouped by where it is used. It is the `chrome_api` entry of the policy
in [`tools/audit.py`](../tools/audit.py).

| API                                          | Where                   | Purpose                                                 |
| -------------------------------------------- | ----------------------- | ------------------------------------------------------- |
| `proxy.settings.set`, `proxy.settings.clear` | service worker          | Apply the active profile, or hand control back          |
| `proxy.settings.get`                         | popup                   | Warn when something else controls the proxy             |
| `proxy.onProxyError.addListener`             | service worker          | Record the last proxy error for the popup               |
| `storage.local.get`, `storage.local.set`     | all                     | Profiles, active profile                                |
| `storage.session.get`, `storage.session.set` | service worker, popup   | Last error, kept only until the browser closes          |
| `storage.onChanged.addListener`              | service worker, options | React to a change made in another part of the extension |
| `webRequest.onAuthRequired.addListener`      | service worker          | Answer a proxy's login challenge                        |
| `action.setIcon`, `action.setTitle`          | service worker          | Toolbar icon in the active profile's colour             |
| `tabs.query`                                 | popup                   | Address of the current tab, to suggest a rule           |
| `runtime.onInstalled`, `runtime.onStartup`   | service worker          | Apply the stored profile when the browser starts        |
| `runtime.openOptionsPage`                    | popup                   | The "Options" button                                    |

## What the manifest does not contain

No `content_scripts`, `web_accessible_resources`, `externally_connectable`, `optional_permissions`,
`optional_host_permissions`, `devtools_page`, `chrome_url_overrides`, `sandbox`, `oauth2`,
`update_url` or `key`. The audit fails if any of them appears.
