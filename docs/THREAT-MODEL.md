# Threat model

What LibreProxy protects, from whom, how, and where the protection stops. Each defence names the
code that implements it and the check that would notice if it broke, so that nothing here has to
be taken on trust.

## What is worth protecting

1. **Where your traffic goes.** The extension sets the browser's proxy. Whoever controls that
   setting can route your traffic through a machine of their choice.
2. **What you browse.** The address of a tab or of a request says where you go.
3. **Your configuration.** Rule patterns and proxy host names say something about the sites and
   networks you use.
4. **The code itself.** What is installed must be what is published here.

## Where input comes from

The extension treats all of these as untrusted:

| Input                        | Enters through                                  | First thing that happens to it                                                   |
| ---------------------------- | ----------------------------------------------- | -------------------------------------------------------------------------------- |
| Stored settings              | `loadAll()` in `lib/store.js`                   | `normalizeConfig()`                                                              |
| A backup file being imported | `readBackup()` in `options/options.js`          | Size limit, `normalizeConfig()`, `validateConfig()`                              |
| What you type                | The options page and the popup                  | `validateConfig()` before anything is saved                                      |
| A PAC script                 | Pasted in the options page, or in a backup file | Size limit; must define `FindProxyForURL`; run only by the browser's PAC sandbox |
| The current tab's address    | `tabs.query` in the popup, after your click     | Parsed as a URL; anything but `http:` and `https:` is ignored                    |

Web pages are not on this list because they have no way in: there are no content scripts, no
web-accessible resources and no message listener of any kind. Neither is the network: the
extension downloads nothing.

## Threats and defences

### A web page tries to reach the extension

- **Defence:** the manifest exposes nothing to pages, and the extension has no message listener.
- **Checked by:** `tools/audit.py` (manifest keys, API list).

### Hostile data becomes code (injection)

Hostile data could arrive in a backup file someone sent you, or in storage.

- **Into a page (XSS).** The pages never parse HTML from a string. All nodes are built by `h()` in
  [`lib/dom.js`](../extension/lib/dom.js), which sets text as text and refuses any property outside
  a short allow-list. On top of that, the content security policy turns on Trusted Types with no
  policy defined, so the browser itself throws if any code assigns a string to `innerHTML` or a
  similar sink, and allows no inline script, no `eval` and no script from outside the package.
- **Into the generated PAC script.** Rule patterns, proxy hosts and bypass entries are written
  into the script with `JSON.stringify()`, so they are always string data. Proxy hosts are also
  restricted to host-name characters when they are read (`normalizeServer()`), so a host can never
  carry a second PAC directive.
- **Checked by:** tests "the DOM builder refuses properties that could carry markup", "Trusted
  Types: the browser itself rejects HTML from a string", "the content security policy blocks
  resources from the network", "the browser refuses to run code built from a string", "a hostile
  rule pattern cannot inject code into the generated PAC script" and "untrusted settings are
  normalised"; the linter and audit rules against `innerHTML`, `eval` and friends.

### A proxy login is stored or sent where it should not be

- **Defence:** LibreProxy holds no login and has no way to send one. A server is a protocol, a
  host and a port: `normalizeServer()` in [`lib/model.js`](../extension/lib/model.js) keeps nothing
  else from stored settings or an imported file, and no page has a field for a username or a
  password. The extension has no `webRequest` permission and registers no request listener, so it
  cannot see or answer a login challenge. When a proxy asks for a login, the browser asks you with
  its own prompt.
- **Checked by:** the audit ("no code or page holds, asks for or sends a username or password",
  "no request is observed, changed or answered", the pinned permissions); tests "a proxy that asks
  for a login gets no answer from the extension: the request does not go through", "...and no
  login is sent to it, not even one left in the stored settings", "the browser itself asks for
  that proxy's login", "a login in an imported file is dropped, not stored" and "a server keeps
  its protocol, host and port only: a username or password is dropped".
- **Limit:** what the browser does with a login you give it is the browser's business, not
  LibreProxy's.

### The extension learns what you browse

- **Defence:** LibreProxy has access to no site: no host permission, no `tabs` permission, no
  content scripts and no request listener. The one thing it can learn is the address of the tab
  you are on when you click its toolbar button, which the browser lends through `activeTab` and
  the popup uses to show where that site goes. Only the site's name is stored, in a rule, and
  only if you make a choice for it.
- **Checked by:** the audit (permissions are exactly `activeTab`, `proxy` and `storage`, with no
  host permission); tests "the extension cannot read a tab's address on its own", "a click on the
  toolbar button lends the popup the tab's address" and "the click lent that one tab only:
  another tab's address stays out of reach".

### Data is sent somewhere without your knowledge

- **Defence:** the extension makes no network request. There is no `fetch` or other network
  channel in the code, and the content security policy has no `connect-src`, so the browser
  refuses any request from the extension's pages and its service worker. Nothing is put in
  synced storage.
- **Checked by:** the linter and the audit (no `fetch`, `XMLHttpRequest`, `WebSocket`,
  `sendBeacon`, `RTCPeerConnection`, `storage.sync`, and so on; the policy text is pinned);
  tests "the extension's pages cannot make network requests" and "the service worker cannot
  make network requests"; and `tests/audit_catches.py`, which plants each forbidden thing in a
  copy of the project and checks that the audit fails.
- **Limit: WebRTC.** The content security policy does not cover WebRTC: a page of an extension
  can open such a connection, and the browser has no setting that an extension can use to
  forbid it to itself. Here the defence is the code alone. Nothing in LibreProxy uses WebRTC,
  and the audit and the linter fail if anything does.
- **Limit: navigation.** A content security policy stops requests, not navigation. A page of
  the extension can still take someone to another site through a link, and an address can
  carry data. So
  links are kept to one function and one list: `link()` in
  [`lib/dom.js`](../extension/lib/dom.js) accepts only `https://` addresses and opens them in a
  new tab that is told nothing about where the click came from, and every address it is given
  is a constant in [`lib/links.js`](../extension/lib/links.js), a page of this project. The
  audit fails if that list differs from the policy's, if it holds anything but plain
  addresses, if a link is made with anything but one of those constants, if `link()` or the
  list goes by another name, or if any other code makes a link, opens a window or changes a
  page's location ("the pages link only to the addresses in the policy", "the file of
  addresses holds plain strings and nothing else", "every link out of the extension is one of
  those", "only the DOM builder can make a link or open a window", "link() and the list of
  addresses go by no other name"); the tests compare the links that "About" really shows with
  the audit's list.

### Restoring a backup changes where traffic goes

- **Defence:** restoring keeps the mode that is in use if the file still has it, and
  otherwise falls back to "System". A file can never put a mode of its choosing in use.
  Restoring asks for confirmation and says how much will be replaced, and a file must be named
  `.json`, be under the size limit and pass the same checks as anything typed.
- **What it does change:** the mode stays, but what the mode means is replaced with everything
  else. While Auto is in use the rules in the file decide where sites go as soon as the
  restore is confirmed, and when a proxy or script is in use the file's version of it takes
  over. The confirmation says which of these applies before anything is replaced, and it works
  that out from what is saved, not from edits that are still unsaved.
- **Checked by:** tests "importing keeps the mode that is in force", "with Auto in use,
  restoring says that the file's rules will decide at once", "...and says that the proxy in
  use will change, and that the edits will be lost", "a file whose name does not end in .json
  is refused, whatever it holds" and "a rejected import changes nothing".

### The interface says one thing and the browser does another

- **Defence:** where a site goes is worked out in one place, `routeOf()` in
  [`lib/pac.js`](../extension/lib/pac.js), from the same compiled rules and the same skip-list
  function as the generated script; when one proxy is used for every site, it reads that
  proxy's skip list the way the browser does, from the last entry to the first. The options
  page names the mode in use from what is saved, never from unsaved edits. When a mode cannot
  be applied, or something else controls the proxy settings, the toolbar icon and its title
  show that, not the mode that was asked for.
- **Checked by:** tests "Auto: the answer for a site follows the rules and the chosen proxy's
  skip list", "one proxy for every site: the answer follows that proxy's skip list", "...but
  the browser reaches this device's own addresses directly", "the popup knows the skip list of
  the proxy in use", "one proxy whose skip list ends in "<-loopback>": this device's own
  addresses go to it too", "a proxy in use that is deleted but not saved is still named as the
  mode in use" and "a mode that could not be applied is shown as failed in the toolbar, not as
  in use".
- **Limit:** a skip list is given to the browser as it is when one proxy is used for every
  site, and the browser's reading of it has entries the checker cannot follow (IPv6 blocks).
  What a pasted PAC script or the system settings decide is not predicted at all: the
  interface says that the script, or the browser, decides.

### A PAC script changes without your knowledge

- **Defence:** LibreProxy never downloads a PAC script, and never gives the browser an address to
  download one from. A PAC profile holds the text you pasted; it changes only when you paste
  something else or import a backup. An address found in an imported file is dropped.
- **Checked by:** the audit ("a PAC script is never given to the browser as an address"); tests
  "the browser is given the script itself, never an address to download it from" and "an address
  in an imported PAC profile is dropped: nothing is ever downloaded from it".
- **Limit:** what you paste is still a program. See "A PAC script is trusted" below.

### The published extension is not this source

- **Defence:** there is no build: the release archive is the `extension/` folder. It is built by
  the release workflow from the tagged commit, is reproducible bit for bit, and carries a build
  provenance attestation. `tools/verify.py` compares a release archive or an installed copy with a
  checkout.
- **Checked by:** CI job "Reproducible package". See [AUDIT.md](AUDIT.md) for the commands.

### A dependency or a build tool is compromised

- **Defence:** the extension has no dependencies. The development tools (linter, type checker,
  formatter) never touch what ships; they are pinned by `package-lock.json` and installed without
  running install scripts. GitHub Actions are pinned to full commit hashes, and workflows run with
  read-only tokens unless a job states otherwise.
- **Checked by:** OpenSSF Scorecard and Dependabot.

## Known limits

These are real, and worth knowing before you rely on LibreProxy.

- **No automatic proxy login.** LibreProxy stores no login, so it cannot log in to a proxy for
  you. The browser's own prompt asks instead.
- **Settings are stored as plain text.** Profiles sit in the extension's local storage and in
  exported backups unencrypted. They hold proxy addresses, rules and scripts, and no passwords, but
  anyone who can read your browser profile or a backup file can read them.
- **A PAC script is trusted.** A PAC script is a program that you choose to run. The browser runs
  it in its own PAC sandbox, away from the extension's pages and storage. Inside
  that sandbox it sees the host of every request it is asked about (the full address for plain
  `http://`) and can leak what it sees, for example through DNS lookups. When a script is the
  target of an Auto rule, it is embedded in the generated script and shares that sandbox with
  it, so it could influence requests the rules meant for something else. Treat a PAC script as
  trusted with all traffic while it is in use, for everything or by a rule in Auto mode.
- **The proxy sees your traffic.** That is what a proxy is: it sees every plain `http://` request
  and the host name of every `https://` one. LibreProxy chooses the proxy; it cannot make it
  trustworthy.
- **The `proxy` permission is broad by nature.** An extension that has it can route all of the
  browser's traffic. That LibreProxy only applies the profile you pick is a property of its code,
  which is why the code is short and pinned by the audit; the browser does not enforce it.
- **Slow rules.** A regular expression rule that backtracks badly can make the browser slow to
  pick a proxy. Rules come from you or from a backup you chose to import.
- **Out of scope:** malware or another person with access to your browser profile, another
  extension with the `proxy` permission (the popup shows when one is in control), and bugs in the
  browser.

## Reporting a problem

See [SECURITY.md](../SECURITY.md).
