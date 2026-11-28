# Privacy

LibreProxy collects nothing. It has no server, no account, no analytics and no telemetry, and it
shows no ads. This applies to every browser it runs in, including Google Chrome and Microsoft Edge.

## What it stores, and where

Everything stays in the browser profile on your device (`chrome.storage.local`). Nothing is
synced to an account.

- The profiles you create: names, proxy hosts and ports, bypass lists, rules, PAC script
  addresses and pasted PAC scripts.
- Proxy usernames and passwords, if you enter them. They are stored unencrypted, because browsers
  give extensions no secret store.
- The last downloaded copy of each PAC script.
- Which profile is active.

Removing the extension deletes all of it.

## What it sends

- **PAC script downloads.** If a PAC profile has a URL, LibreProxy requests that URL: when you
  add or change it, when you press "Download now", on the schedule you chose, and when the
  browser starts if an earlier download failed. The request carries no cookies and no referrer.
  The server sees your IP address, as with any request.
- **Proxy logins.** When a proxy asks for a login, LibreProxy answers with the username and
  password you saved for that proxy's exact host and port. They are sent to no one else.

That is all. LibreProxy makes no other network request, and the project's automated checks fail
if code that could make one is added (see [docs/AUDIT.md](docs/AUDIT.md)).

## What it can see

- The address of the current tab, when you open the popup while an auto switch profile is active,
  to suggest a rule for that site. It is used on the spot and not stored unless you add the rule.
- Nothing else about your browsing. LibreProxy has no content scripts and does not read pages,
  history, cookies or request contents.

## What others can see

Using a proxy means the proxy's operator sees your traffic: every plain `http://` request, and
the host name of every `https://` one. A PAC script sees the addresses it is asked to route.
LibreProxy lets you choose them; it cannot vouch for them.

## Exported backups

"Export" writes your profiles, saved passwords included, to a plain JSON file that you choose
where to save. Treat that file like a password list.

## Browser store policies

LibreProxy's handling of information follows the
[Chrome Web Store User Data Policy](https://developer.chrome.com/docs/webstore/program-policies/policies),
including its Limited Use requirements, and the
[Microsoft Edge Add-ons developer policies](https://learn.microsoft.com/legal/microsoft-edge/extensions/developer-policies).
In the stores' terms: the extension handles authentication information (the proxy logins you
save) and, when you open the popup, the address of the current tab. Both are used only for the
features described above, on your device. Nothing is collected, sold, transferred to anyone, or
used for advertising, profiling or any purpose unrelated to switching proxies.

## Changes to this policy

Any change is made in this file, in the public history of this repository.
