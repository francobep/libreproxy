# Privacy

LibreProxy collects nothing. It has no server, no account, no analytics and no telemetry, and it
shows no ads. This applies to every browser it runs in, including Google Chrome and Microsoft Edge.

## What it stores, and where

Everything stays in the browser profile on your device (`chrome.storage.local`). Nothing is
synced to an account.

- What you set up: the names, hosts and ports of your proxies, the sites that skip them, the
  rules of Auto mode and pasted PAC scripts.
- Which mode is in use.

It stores no username and no password. LibreProxy has nowhere to enter one, and drops any it finds
in a file you import.

Removing the extension deletes all of it.

## What it sends

Nothing. LibreProxy makes no network request. Its content security policy makes the browser
refuse any request from the extension's pages or its background script, and the project's
automated checks fail if code is added that could reach the network in a way that policy does
not cover, such as WebRTC or a page opened by the extension itself (see
[docs/AUDIT.md](docs/AUDIT.md)).

The one way out of the extension is a link that you click. "About", in the options page, links
to this project's own pages (the source, these documents, the list of issues). A link opens in a
new tab only when you click it, the page it opens is not told where the click came from, and the
same automated checks hold the list of addresses a link may lead to.

When a proxy asks for a login, the browser asks you for it with its own prompt. LibreProxy takes
no part in that: it cannot see the request or what you type.

## What it can see

- The address of the current tab, when you click the toolbar button, to show where that site
  goes and to let you choose a proxy for it. The browser lends it for that one tab, after that
  click, and takes it back when the tab moves to another site or closes. It is used on the spot,
  and only the site's name is stored, in a rule, if you make a choice for it.
- Nothing else about your browsing. LibreProxy has access to no site and no content scripts, and
  does not read pages, history, cookies or requests.

## What others can see

Using a proxy means the proxy's operator sees your traffic: every plain `http://` request, and
the host name of every `https://` one. A PAC script sees the addresses it is asked to route.
LibreProxy lets you choose them; it cannot vouch for them.

## Backups

"Save backup" writes your proxies, rules and scripts to a plain JSON file that you choose where
to save. It holds what is listed above: proxy addresses, rules and scripts, and no passwords.

## Browser store policies

LibreProxy's handling of information follows the
[Chrome Web Store User Data Policy](https://developer.chrome.com/docs/webstore/program-policies/policies),
including its Limited Use requirements, and the
[Microsoft Edge Add-ons developer policies](https://learn.microsoft.com/legal/microsoft-edge/extensions/developer-policies).
In the stores' terms: the extension handles no authentication information, and the one piece of
browsing data it touches is the address of the current tab when you open the popup. That address
is used only for the feature described above, on your device. Nothing is collected, sold,
transferred to anyone, or used for advertising, profiling or any purpose unrelated to switching
proxies.

## Changes to this policy

Any change is made in this file, in the public history of this repository.
