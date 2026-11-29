# Permissions and browser APIs

This page lists everything LibreProxy asks the browser for, why, and what each permission would
allow that LibreProxy does not do. The lists are enforced: [`tools/audit.py`](../tools/audit.py)
holds the same permissions and the same API calls, and CI fails if the code and the lists disagree.

## Permissions

### `proxy`

Lets an extension set the browser's proxy configuration.

- **Used for:** applying the mode you choose (`applyProxy()` in
  [`background.js`](../extension/background.js)), and reading who controls the proxy settings so
  the popup can warn when another extension or a policy does.
- **Calls:** `proxy.settings.set`, `proxy.settings.clear`, `proxy.settings.get`,
  `proxy.onProxyError`.

### `storage`

Lets an extension keep data in the browser profile.

- **Used for:** your proxies, rules and scripts, and the mode in force (`storage.local`); the
  last error to show
  in the popup (`storage.session`, cleared when the browser closes).
- **Not used:** `storage.sync`. Settings stay on this device and are never synced to an account.
  The linter and the audit reject any use of it.

### `activeTab`

Lends an extension the tab you are looking at when you invoke the extension, here by clicking its
toolbar button. The loan ends when that tab moves to another site or closes. It shows no warning
when the extension is installed.

- **Used for:** one call, `tabs.query`, in the popup, which reads the address of the current tab
  to show where that site goes and to let you choose a proxy for it. The popup can also reload
  that tab (`tabs.reload`) after you change where the site goes; reloading needs no permission.
- **What this permission would also allow:** during the loan, an extension that also had the
  `scripting` permission could run code in that tab. LibreProxy does not ask for `scripting`, has
  no content scripts, and the audit rejects any use of that API.
- **Without the click there is nothing:** opened any other way, the popup gets no address and
  leaves the part about the site out. The tests check all three cases: no address before the click,
  the address after it, and no address for a different tab.

## What LibreProxy does not ask for

- **Access to sites.** There is no host permission, so the extension cannot read or change a
  page, cannot fetch from a site, and cannot see a tab's address on its own. The audit fails if
  the manifest gains one.
- **`webRequest` or `declarativeNetRequest`.** LibreProxy sees no request and answers no login
  challenge. When a proxy asks for a login, the browser asks you with its own prompt; LibreProxy
  stores no username or password. The audit rejects any use of these APIs.
- **`tabs`, `scripting`, `cookies`, `history`, `debugger`.** Nothing in LibreProxy reads your
  browsing.

## Every browser API call

This is the complete list, grouped by where it is used. It is the `chrome_api` entry of the policy
in [`tools/audit.py`](../tools/audit.py).

| API                                          | Where                   | Purpose                                                                                                |
| -------------------------------------------- | ----------------------- | ------------------------------------------------------------------------------------------------------ |
| `proxy.settings.set`, `proxy.settings.clear` | service worker          | Apply the mode in force, or hand control back                                                          |
| `proxy.settings.get`                         | popup                   | Warn when something else controls the proxy                                                            |
| `proxy.onProxyError.addListener`             | service worker          | Record the last proxy error for the popup                                                              |
| `storage.local.get`, `storage.local.set`     | all                     | Proxies, rules, scripts and the mode in force                                                          |
| `storage.session.get`, `storage.session.set` | all                     | Last error, and the popup's note about what the options page should open; gone when the browser closes |
| `storage.onChanged.addListener`              | service worker, options | React to a change made in another part of the extension                                                |
| `action.setIcon`, `action.setTitle`          | service worker          | Toolbar icon in the colour of the mode in force                                                        |
| `tabs.query`                                 | popup                   | Address of the current tab, to show where the site goes                                                |
| `tabs.reload`                                | popup                   | The "Reload this tab" button, after a change                                                           |
| `runtime.onInstalled`, `runtime.onStartup`   | service worker          | Apply the stored mode when the browser starts                                                          |
| `runtime.openOptionsPage`                    | popup                   | "Options", "Add a proxy", "Auto rules", "Show rule" and the line that opens "About"                    |
| `runtime.getManifest`                        | popup, options          | The version number shown in the popup and in "About". Needs no permission                              |

## Links out of the extension

The content security policy stops the extension's pages and its worker from making any request.
It does not stop WebRTC, which the code does not use and the audit forbids, and it does not stop
navigation: a link that someone clicks opens in a new tab. "About" has such
links, and they are the only way out of the extension. They are made by one function, `link()`
in [`lib/dom.js`](../extension/lib/dom.js), which accepts only `https://` addresses and opens
them with `noopener noreferrer`; every address is in
[`lib/links.js`](../extension/lib/links.js), all of them pages of this project; and the audit
fails if that list differs from its own, or if anything else in the code makes a link, opens a
window or changes the location of a page.

## What the manifest does not contain

No `content_scripts`, `web_accessible_resources`, `externally_connectable`, `optional_permissions`,
`optional_host_permissions`, `devtools_page`, `chrome_url_overrides`, `sandbox`, `oauth2`,
`update_url` or `key`. The audit fails if any of them appears.
