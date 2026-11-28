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
under 300 lines of standard-library Python; read it first, because the rest of this guide leans
on it. Its `POLICY` block at the top is the extension's whole reach on one screen: permissions,
content security policy, every browser API call, and the one file allowed to use the network.

## 2. Read the code in this order

| File                           | What to look for                                                                            |
| ------------------------------ | ------------------------------------------------------------------------------------------- |
| `extension/manifest.json`      | Permissions and the content security policy. Compare with [PERMISSIONS.md](PERMISSIONS.md). |
| `extension/lib/model.js`       | `normalizeConfig()` and `normalizeServer()`: how untrusted data is cleaned.                 |
| `extension/background.js`      | The sensitive file. See the next section.                                                   |
| `extension/lib/pac.js`         | How user input reaches the generated PAC script (only through `JSON.stringify()`).          |
| `extension/lib/proxy.js`       | Profile to proxy configuration. Short.                                                      |
| `extension/lib/dom.js`         | `h()` and its property allow-list: the reason there is no HTML injection.                   |
| `extension/lib/store.js`       | Storage reads; nothing is used before it is normalised.                                     |
| `extension/options/options.js` | `readBackup()` and `importBackup()`: what an imported file can and cannot do.               |
| `extension/popup/popup.js`     | The only use of `tabs.query`.                                                               |

## 3. Where the sensitive operations are

Each of these exists in exactly one place.

| Operation                | Location                                                                 | What to confirm                                                                             |
| ------------------------ | ------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------- |
| Network request          | `downloadPac()` in `background.js`                                       | The address comes from a PAC profile; no cookies, no referrer; size is bounded              |
| Use of saved passwords   | `findCredentials()` and the `onAuthRequired` listener in `background.js` | Proxy challenges only; exact host and port; once per request                                |
| Changing the proxy       | `applyProxy()` in `background.js`                                        | The only call to `proxy.settings.set` and `clear`                                           |
| Generating code          | `buildSwitchPac()` in `lib/pac.js`                                       | User strings pass through `JSON.stringify()`; only PAC profile scripts are embedded as code |
| Reading a file from disk | `readBackup()` in `options/options.js`                                   | Size limit, then normalisation and validation; never activates a profile                    |
| Receiving a message      | `runtime.onMessage` listener in `background.js`                          | Sender is this extension; one message type; the argument is only used as a lookup key       |

Useful searches:

```sh
grep -rn "fetch(" extension/                 # one result
grep -rnE "chrome\.[a-zA-Z.]+" extension/ -o | sort | uniq -c   # the API surface
grep -rn "password" extension/               # every place a password is touched
```

## 4. Things you should not find

`tools/audit.py` fails on any of these, and the linter (`eslint.config.js`) has matching rules:

- `innerHTML`, `outerHTML`, `insertAdjacentHTML`, `document.write`, `eval`, `new Function`
- `XMLHttpRequest`, `WebSocket`, `EventSource`, `sendBeacon`, or a second `fetch`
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
- A scheduled PAC refresh is tested up to the alarm being registered; the refresh itself is
  tested through the "Download now" path, which runs the same function.
- Tests run on Linux, in Chrome and Edge.
- The limits listed in [THREAT-MODEL.md](THREAT-MODEL.md) are design limits; no check removes
  them.
