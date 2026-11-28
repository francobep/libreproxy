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
- **No remotely hosted code in the extension.** Every script is in the package and loaded as a
  local module; `eval`, `new Function` and dynamic `import()` are impossible under the content
  security policy. Audit and tests. See the open question about PAC scripts below.
- **Readable code.** Nothing is minified, bundled or obfuscated. Audit.
- **The narrowest permissions that work.** Every permission is used and explained in
  [PERMISSIONS.md](PERMISSIONS.md). Audit.
- **The designated API for the job.** Proxy settings are changed only through the proxy API.
- **A single purpose:** switching the browser's proxy.
- **Settings change only when the user asks, and can be undone.** The proxy changes only when a
  profile is picked; "System proxy" hands control back. Tests.
- **No `update_url` or `key` in the manifest** (Edge requires `update_url` to be absent). Audit.
- **No other browser named in the extension's name, description or interface** (Edge policy
  1.1.2). The interface says "the browser".
- **A zip with `manifest.json` at its root.** That is what `tools/package.py` builds. Upload the
  archive from the release page, not a new one (see [RELEASING.md](RELEASING.md)).
- **A published privacy policy.** [PRIVACY.md](../PRIVACY.md). Required by both stores because
  the extension handles authentication information, even though it never leaves the device.
- **Minimum browser version 120.** The proxy login feature needs the `webRequestAuthProvider`
  permission. It is tested in current Chrome and Edge; versions before 120 are untested.

## What to enter in the forms

**Single purpose.** "LibreProxy switches the browser's proxy configuration between profiles the
user defines: proxy servers, PAC scripts and per-site rules."

**Permission justifications.**

- `proxy`: sets the browser's proxy to the profile the user picks.
- `storage`: keeps the user's profiles on the device.
- `alarms`: refreshes a PAC script on the schedule the user chooses.
- `webRequest`, `webRequestAuthProvider`: answers a proxy's login challenge with the username
  and password the user saved for that proxy. No other request event is observed.
- Host permission (all sites): a proxy can ask for a login on a request to any site; a PAC
  script is downloaded from the address the user enters; the popup reads the current tab's
  address to suggest a rule for it. No page content is read or changed.

**Data use.** The extension handles authentication information (saved proxy logins) and reads
the address of the current tab when the popup is opened. Neither is transmitted, sold or used for
anything but the feature. Declare them rather than answer "no data": the stores count data that
is only stored locally.

**Privacy policy URL.** `https://github.com/francobep/libreproxy/blob/main/PRIVACY.md`

**Listing text.** It must say that the extension changes the browser's proxy settings, and that
the popup can suggest a rule from the address of the current tab. Do not name other browsers in
the Edge listing, and do not use other extensions' names in either.

**Notes for reviewers.** How to test without a proxy of their own: create a "Proxy server"
profile pointing at any HTTP proxy, pick it in the popup, load a page; pick "System proxy" to
undo. A login is only needed if their proxy asks for one.

**Images** (not in this repository yet). Chrome: at least one screenshot of 1280x800 or 640x400.
Edge: a square logo (300x300 recommended) and screenshots of 1280x800 or 640x480.
`python3 tests/run.py --screenshots DIR` saves 1280x800 screenshots of the real options page.

## Open questions

These are not settled by the published policies. Each needs a decision by the publisher.

1. **Is a PAC script downloaded from a URL "remote code"?** Both stores forbid Manifest V3
   extensions from executing remotely hosted code, and neither says anything about PAC scripts.
   LibreProxy never runs a PAC script itself: it hands the text to the browser's proxy API, which
   runs it in the browser's own PAC sandbox, away from the extension. The proxy API documents
   loading PAC scripts from a URL, and other published proxy switchers do the same. Still, the
   Chrome dashboard asks whether the extension uses remote code and rejects undeclared use, so the
   honest course is to describe exactly this in that field, or to ask Chrome Web Store support
   beforehand. If a store objects, the fallback is to drop the download and accept pasted
   scripts only.
2. **Must saved proxy passwords be encrypted at rest?** The Chrome policy says to handle
   authentication information securely; its FAQ goes further and says user data must be stored
   with strong encryption, and the Edge policy asks for secure cryptography when storing personal
   information. LibreProxy stores passwords in the extension's local storage unencrypted, like
   other proxy switchers, because an extension has nowhere to keep a key that the same storage
   does not expose. This is documented in the README and in the options page. If a store insists,
   the options are encryption with a key the user types at each start, or encryption with a
   non-exportable key kept by the browser (which raises the bar but does not protect against
   someone who controls the browser profile).
