# Auditing LibreProxy

This guide is for someone who wants to check LibreProxy rather than trust it. It gives a reading
order, says where every sensitive operation lives, and shows how to confirm that a release or an
installed copy is the code in this repository.

The extension is small on purpose: about ten source files with no dependencies. Reading all of it
is an afternoon, not a project.

## 1. Run the checks

```sh
python3 tools/audit.py     # the promises in the README, checked against the source
python3 tests/run.py       # the real extension in a real browser, against local servers
```

Neither needs anything installed besides Python 3.10+ and Chrome or Edge. `tools/audit.py` is
about 350 lines of standard-library Python; read it first, because the rest of this guide leans
on it. Its `POLICY` block at the top is the extension's whole reach on one screen: permissions,
content security policy, every browser API call, and the fact that no file may use the network.

## 2. Read the code in this order

| File                           | What to look for                                                                            |
| ------------------------------ | ------------------------------------------------------------------------------------------- |
| `extension/manifest.json`      | Permissions and the content security policy. Compare with [PERMISSIONS.md](PERMISSIONS.md). |
| `extension/lib/model.js`       | `normalizeConfig()` and `normalizeServer()`: how untrusted data is cleaned.                 |
| `extension/background.js`      | The only code that changes the proxy. No request listener. See the next section.            |
| `extension/lib/pac.js`         | How user input reaches the generated PAC script (only through `JSON.stringify()`).          |
| `extension/lib/proxy.js`       | From the mode in force to a proxy configuration. Short.                                     |
| `extension/lib/dom.js`         | `h()` and its property allow-list: the reason there is no HTML injection. `link()`.         |
| `extension/lib/links.js`       | Every address outside the extension that a page links to. Ten lines.                        |
| `extension/lib/store.js`       | Storage reads; nothing is used before it is normalised.                                     |
| `extension/options/options.js` | `readBackup()` and `restoreBackup()`: what a restored file can and cannot do.               |
| `extension/popup/popup.js`     | The only use of `tabs.query`: the current tab's address, after a click on the toolbar.      |

## 3. Where the sensitive operations are

Each of these exists in exactly one place. A network request, a message listener, a request
listener and a stored login are not in the table because the extension has none of them: the
content security policy in the manifest has no `connect-src`, so the browser refuses any
request the extension's own code might attempt, and a proxy server is stored as a protocol, a
host and a port, with no username or password.

That policy stops requests. It does not stop navigation (a link in a page can still open another
site in a new tab when someone clicks it) and it does not stop WebRTC. Links are the one way
out that is used, which is why they are in the table; WebRTC, windows opened by code and changes
of a page's location are not used at all, and the audit fails on any of them.

### Does the audit catch what it says?

[`tests/audit_catches.py`](../tests/audit_catches.py) answers that. It copies the project, makes
one forbidden change at a time (a WebRTC connection, a link under another name, the extension
API reached through an alias, one more permission, and some thirty others), and expects the
audit to fail every time. CI runs it on every change, so a hole in the audit is itself a
failure.

| Operation                 | Location                               | What to confirm                                                                                                      |
| ------------------------- | -------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| Changing the proxy        | `applyProxy()` in `background.js`      | The only call to `proxy.settings.set` and `clear`                                                                    |
| Generating code           | `buildAutoPac()` in `lib/pac.js`       | User strings pass through `JSON.stringify()`; only pasted PAC scripts are embedded as code                           |
| Handing over a PAC script | `buildProxyConfig()` in `lib/proxy.js` | Always the text (`data`), never an address for the browser to download                                               |
| Reading a file from disk  | `readBackup()` in `options/options.js` | Size limit, then normalisation and validation; never puts a mode of its choosing in use                              |
| Linking out               | `link()` in `lib/dom.js`               | Only `https://`, a new tab, `noopener noreferrer`; every call names an entry of `lib/links.js`, which the audit pins |
| Reading a tab's address   | `main()` in `popup/popup.js`           | Only the current tab, only after a click on the toolbar button; only the site's name is stored, in a rule you choose |

Useful searches:

```sh
grep -rn "fetch(" extension/                 # no result
grep -rnE "chrome\.[a-zA-Z.]+" extension/ -o | sort | uniq -c   # the API surface
grep -rnE "username|password" extension/ --include="*.js" --include="*.html"   # comments and one hint only
```

## 4. Things you should not find

`tools/audit.py` fails on any of these, and the linter (`eslint.config.js`) has matching rules:

- `innerHTML`, `outerHTML`, `insertAdjacentHTML`, `document.write`, `eval`, `new Function`
- `fetch`, `XMLHttpRequest`, `WebSocket`, `EventSource`, `sendBeacon`, `RTCPeerConnection`
- `chrome.webRequest` or `chrome.declarativeNetRequest`; a host permission in the manifest
- `username`, `password`, `authCredentials` or `onAuthRequired` anywhere but in a comment
- a PAC script given to the browser as an address instead of as text
- a link to an address that is not in the policy's `links` list; a link, a new window or a
  change of location made anywhere but in `link()`; `link()` or the list of addresses under
  another name
- the extension API written any other way than `chrome.name` (an alias, a computed name), which
  would hide a call from the list of APIs
- a browser API in the policy that [PERMISSIONS.md](PERMISSIONS.md) does not list, or the reverse
- `chrome.storage.sync`, `localStorage`, `document.cookie`
- dynamic `import()`, or an import from anywhere but this folder
- inline scripts, inline styles or event-handler attributes in the HTML files
- content scripts, web-accessible resources or outside messaging in the manifest
- a file that is not readable source, an icon or the licence; a line over 160 characters

## 5. Confirm that a release is this source

A release archive is the `extension/` folder of its tag, zipped with no step in between.

```sh
git clone https://github.com/francobep/libreproxy && cd libreproxy
git checkout v1.2.3                           # the version you want to check

python3 tools/verify.py libreproxy-1.2.3.zip  # file by file against extension/
python3 tools/package.py                      # rebuild it; prints the checksum
sha256sum libreproxy-1.2.3.zip                # must print the same one

gh attestation verify libreproxy-1.2.3.zip --repo francobep/libreproxy
```

The last command checks the build provenance: a signed statement, recorded in a public
transparency log, that this exact file was produced by this repository's release workflow from
that commit. Release tags and the commits on `main` are signed as well; GitHub marks them
"Verified".

## 6. Confirm that what is installed is this source

Find the extension's id and version on `chrome://extensions`, then point the verifier at the
folder the browser keeps it in:

```sh
python3 tools/verify.py ~/.config/google-chrome/Default/Extensions/<id>/<version>_0
```

(On macOS the profile is under `~/Library/Application Support/Google/Chrome`, on Windows under
`%LOCALAPPDATA%\Google\Chrome\User Data`.) A browser store adds a `_metadata/` folder and the
`update_url` and `key` entries of `manifest.json`; the verifier sets those aside and reports any
other difference.

If you loaded the extension unpacked from a checkout, there is nothing to verify: the browser is
running the files you are reading.

## 7. What the automated checks do not cover

Be aware of the gaps:

- The tests drive HTTP and SOCKS5 proxies. HTTPS and SOCKS4 proxies are covered only as generated
  configuration, not with live traffic.
- Tests run on Linux, in Chrome and Edge.
- The limits listed in [THREAT-MODEL.md](THREAT-MODEL.md) are design limits; no check removes
  them.
