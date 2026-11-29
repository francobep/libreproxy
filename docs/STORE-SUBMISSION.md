# Publishing to the browser stores

What the Chrome Web Store and Microsoft Edge Add-ons require of LibreProxy, where each
requirement stands, and what to enter in the submission forms.

This was checked against the published policies on 2026-11-28. Policies change: read them again
before each submission ([Chrome Web Store program policies](https://developer.chrome.com/docs/webstore/program-policies/policies),
[Edge Add-ons developer policies](https://learn.microsoft.com/legal/microsoft-edge/extensions/developer-policies)).

## Requirements on the code and the package

All of these are met. The ones marked "audit" or "tests" are enforced by CI.

- **Manifest V3 with `name`, `version`, `description` and `icons`.** Name at most 75 characters,
  description at most 132, version made of numbers. Enforced by the audit.
- **A 128x128 PNG icon in the package.** Present, with transparent padding around the artwork as
  the image guidelines recommend.
- **No remotely hosted code.** Every script is in the package and loaded as a local module;
  `eval`, `new Function` and dynamic `import()` are impossible under the content security policy.
  The extension makes no request of any kind (the browser refuses them), and PAC scripts are
  pasted by the user, never downloaded. The only way out is a link the user clicks in "About",
  to the project's own pages. Audit and tests. See "Decisions already made" below.
- **Readable code.** Nothing is minified, bundled or obfuscated. Audit.
- **The narrowest permissions that work.** Every permission is used and explained in
  [PERMISSIONS.md](PERMISSIONS.md). Audit.
- **The designated API for the job.** Proxy settings are changed only through the proxy API.
- **A single purpose:** switching the browser's proxy.
- **Settings change only when the user asks, and can be undone.** The proxy changes only when a
  mode is chosen; "System" hands control back. Tests.
- **No `update_url` or `key` in the manifest** (Edge requires `update_url` to be absent). Audit.
- **No other browser named in the extension's name, description or interface** (Edge policy
  1.1.2). The interface says "the browser".
- **A zip with `manifest.json` at its root.** That is what `tools/package.py` builds. Upload the
  archive from the release page, not a new one (see [RELEASING.md](RELEASING.md)).
- **A published privacy policy.** [PRIVACY.md](../PRIVACY.md). The popup reads the address of
  the current tab, and Chrome's user data FAQ (questions 3 and 14) asks for disclosure and a
  policy even when data is only processed on the device.
- **Minimum browser version 120.** It is tested in current Chrome and Edge; versions before 120
  are untested.

## What to enter in the forms

**Single purpose.** "LibreProxy switches the browser's proxy configuration between the modes the
user chooses: no proxy, one of the user's proxies or PAC scripts, or a proxy per site by the
user's rules."

**Permission justifications.**

- `proxy`: sets the browser's proxy to the mode the user chooses.
- `storage`: keeps the user's proxies and rules on the device.
- `activeTab`: when the user clicks the toolbar button, the popup reads the address of that tab
  to show where the site goes and to let the user choose a proxy for it. No page content is read
  or changed.
- Host permissions: none are requested.

**Remote code.** "No, I am not using remote code." Nothing the extension runs or hands to the
browser comes from the network. Mention in the notes for reviewers that a PAC script is one the
user pastes, and that the rules of Auto mode are turned into a PAC script on the device; both go
to the browser's proxy API, which runs PAC scripts in its own sandbox.

**Data use.** The extension reads the address of the current tab when the user opens the popup
("web browsing activity" in the words of Chrome's policy). It is used on the device to show where
the site goes; only the site's name is kept, in a rule, if the user makes a choice for it; and
it is never transmitted, sold or used for anything else. Declare it rather than answer "no data": Chrome's user data FAQ says data that is only
processed on the device must be disclosed too. The extension handles no authentication
information.

**Privacy policy URL.** `https://github.com/francobep/libreproxy/blob/main/PRIVACY.md`

**Listing text.** It must say that the extension changes the browser's proxy settings, and that
the popup reads the address of the current tab to show and choose where that site goes. Do not name other browsers in
the Edge listing, and do not use other extensions' names in either.

**Notes for reviewers.** How to test: add a proxy in the options page pointing at any HTTP
proxy, save, and press "Use for every site" (or pick it from the toolbar button); load a page;
pick "System" to undo. To see Auto mode, pick "Auto", open any site, click the toolbar button
and choose the proxy under "Rule for". If their proxy asks for a login, the browser asks for it
with its own prompt; the extension has no field for one. "About" in the options page lists what
the extension can and cannot do; its links lead to this repository and open only on a click.

**Listing text and images.** They are in [`store/`](../store/), ready to upload:

- `description.txt`: the long description. The short one is the manifest's `description`.
- `screenshot-1` to `screenshot-4`, 1280x800: Chrome asks for at least one and takes five;
  Edge takes the same size.
- `promo-small-440x280.png` and `promo-marquee-1400x560.png`: Chrome's promotional images. Both
  are optional, but a listing without the small one is shown after those that have it.
- `logo-300x300.png`: the square logo Edge asks for, drawn by `tools/make_icons.py`.

The screenshots are pictures of the real pages, taken from the released code with made-up
proxies and sites, and set on a background with a caption. Take them again when the interface
changes; `python3 tests/run.py --screenshots DIR` saves plain 1280x800 pictures of the pages to
start from.

## Decisions already made

**PAC scripts are pasted, never downloaded.** Both stores forbid Manifest V3 extensions from
executing remotely hosted code, and neither says whether a PAC script downloaded from an address
counts: the browser runs it in its own PAC sandbox, away from the extension, but the script would
still be code fetched from the network. Rather than depend on an interpretation, LibreProxy has
no way to download a PAC script and never gives the browser an address to download one from.
Someone who uses a script published at an address copies its text into the profile. Please do not
propose bringing the download back without a written answer from both stores.

**No proxy login is stored.** The stores have rules for stored credentials, as read on
2026-11-28:

- Chrome Web Store program policies: "Keep authentication information secure."
- Chrome's user data FAQ, question 9: "Extensions must transmit user data over a secure connection
  (e.g. HTTPS, WSS) and stored at rest using a strong encryption method such as RSA or AES."
- Edge Add-ons policy 1.2: extensions "must keep authentication information secure." Policy
  1.5.5: "Your extension must only use modern and secure cryptography methods to collect, store,
  or transmit personal information."

None of them says where an encryption key may be kept. Encrypting saved proxy passwords with a
key kept in the same browser profile would have met the letter of these rules without protecting
much, and a passphrase typed at every browser start is a lot to ask for a proxy login. Rather
than depend on an interpretation, LibreProxy stores no username or password at all, so there is
nothing to encrypt: a proxy server is a protocol, a host and a port, a login found in an imported
file is dropped, and when a proxy asks for a login the browser asks the user with its own prompt.
This also removed the `webRequest` and `webRequestAuthProvider` permissions and the access to all
sites that answering a login challenge needed. Please do not propose saving proxy logins again
without a design that clearly meets the rules above.
