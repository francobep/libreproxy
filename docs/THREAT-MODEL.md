# Threat model

What LibreProxy protects, from whom, how, and where the protection stops. Each defence names the
code that implements it and the check that would notice if it broke, so that nothing here has to
be taken on trust.

## What is worth protecting

1. **Where your traffic goes.** The extension sets the browser's proxy. Whoever controls that
   setting can route your traffic through a machine of their choice.
2. **Saved proxy credentials.** Usernames and passwords for HTTP and HTTPS proxies.
3. **Your configuration.** Rule patterns and proxy host names say something about the sites and
   networks you use.
4. **The code itself.** What is installed must be what is published here.

## Where input comes from

The extension treats all of these as untrusted:

| Input                        | Enters through                         | First thing that happens to it                         |
| ---------------------------- | -------------------------------------- | ------------------------------------------------------ |
| Stored settings              | `loadAll()` in `lib/store.js`          | `normalizeConfig()`, `normalizePacCache()`             |
| A backup file being imported | `readBackup()` in `options/options.js` | Size limit, `normalizeConfig()`, `validateConfig()`    |
| What you type                | The options page and the popup         | `validateConfig()` before anything is saved            |
| A downloaded PAC script      | `downloadPac()` in `background.js`     | Size limit; must define `FindProxyForURL`              |
| A proxy's login challenge    | `webRequest.onAuthRequired`            | Must be a proxy challenge from a saved host and port   |
| Messages                     | `runtime.onMessage` in `background.js` | Sender must be this extension; one message type exists |

Web pages are not on this list because they have no way in: there are no content scripts, no
web-accessible resources and no listener for outside messages.

## Threats and defences

### A web page tries to reach the extension

- **Defence:** the manifest exposes nothing to pages, and the only message listener ignores any
  sender but the extension itself.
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

### Saved credentials are sent to the wrong party

- **Defence:** `findCredentials()` answers only challenges that the browser marks as coming from a
  proxy, only when a saved server has exactly that host and port, and only once per request (a
  second challenge means the password was wrong, and the browser's own prompt takes over). Web
  sites asking for a login never get an answer from LibreProxy.
- **Checked by:** tests "stored credentials answer the proxy's 407 challenge" and "a proxy we hold
  no credentials for is left to the browser's own prompt".

### Data is sent somewhere without your knowledge

- **Defence:** the extension contains one network request, the PAC download, sent without cookies
  or referrer to the address you entered. There is no other channel in the code, and no synced
  storage.
- **Checked by:** the linter and the audit (exactly one `fetch`, in `background.js`; no
  `XMLHttpRequest`, `WebSocket`, `sendBeacon`, `storage.sync`, and so on).

### Importing a file changes where traffic goes

- **Defence:** an import keeps the profile that is active now if the file still has it, and
  otherwise falls back to "System proxy". A file can never activate a profile of its choosing.
  Importing also asks for confirmation and says how many profiles will be replaced.
- **Checked by:** tests "importing keeps the active profile" and "a rejected import changes
  nothing".

### A PAC script is replaced on its way to you

- **Defence:** the options page warns when a PAC address uses plain `http://` to another machine.
  A failed or malformed download never replaces the last good copy.
- **Checked by:** tests "a plain http:// PAC address is flagged as replaceable in transit" and "a
  failed download keeps the last good script".
- **Limit:** the warning does not stop you. See "A PAC script is trusted" below.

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

- **Passwords are stored unencrypted.** Browsers give extensions no secret store, so proxy
  passwords sit in the extension's local storage and in exported backups as plain text. Anyone who
  can read your browser profile, or a backup file, can read them.
- **A PAC script is trusted.** A PAC script is a program that you choose to run. The browser runs
  it in its own PAC sandbox, away from the extension's pages, storage and saved passwords. Inside
  that sandbox it sees the host of every request it is asked about (the full address for plain
  `http://`) and can leak what it sees, for example through DNS lookups. When a PAC profile is the
  target of an auto switch rule, its script is embedded in the generated script and shares that
  sandbox with it, so it could influence requests the rules meant for another profile. Treat a PAC
  script as trusted with all traffic while a profile that uses it is active.
- **The proxy sees your traffic.** That is what a proxy is: it sees every plain `http://` request
  and the host name of every `https://` one. LibreProxy chooses the proxy; it cannot make it
  trustworthy.
- **Broad permissions.** Access to all sites and `webRequest` are needed for proxy logins (see
  [PERMISSIONS.md](PERMISSIONS.md)), and would allow more than LibreProxy does. What keeps that in
  check is the pinned API list, not the browser.
- **A credential can be reused across profiles.** If the active profile has no login for a proxy
  that asks for one, a login saved in another profile for the same host and port is used.
- **Slow rules.** A regular expression rule that backtracks badly can make the browser slow to
  pick a proxy. Rules come from you or from a backup you chose to import.
- **A first download can be left to the browser.** If a PAC script has never been downloaded
  successfully, the browser is given its address and fetches it itself.
- **Out of scope:** malware or another person with access to your browser profile, another
  extension with the `proxy` permission (the popup shows when one is in control), and bugs in the
  browser.

## Reporting a problem

See [SECURITY.md](../SECURITY.md).
