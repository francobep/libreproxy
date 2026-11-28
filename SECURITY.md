# Security policy

## Reporting a vulnerability

Please report security problems privately, not in a public issue:

**[Report a vulnerability](https://github.com/francobep/libreproxy/security/advisories/new)**
(GitHub's private reporting; only the maintainer sees it).

It helps to include the version, the browser, what an attacker needs (a hostile web page, a
backup file, a PAC script, a proxy), and steps to reproduce. A proof of concept is welcome but
not required.

You will get a reply as soon as the maintainer has read the report. Once a fix is ready it is
released as a new version together with a published advisory that credits you, unless you prefer
otherwise. Please give the fix a chance to ship before making details public.

## Supported versions

Only the latest release gets fixes. There are no maintenance branches.

## What counts

In scope, for example:

- a web page, PAC script, proxy or imported file making the extension run code, leak your
  settings, or change the mode that is in force;
- the extension storing or sending a proxy login, or learning the address of a tab other than the
  one you clicked its toolbar button on;
- a way around one of the promises in [README.md](README.md) or a check in
  [`tools/audit.py`](tools/audit.py);
- a release archive that does not match its tag.

Known and documented, so not vulnerabilities on their own (see
[docs/THREAT-MODEL.md](docs/THREAT-MODEL.md)): a PAC script you add is trusted with your traffic;
a proxy sees the traffic sent through it; someone with access to your browser profile can read
your settings, which are stored as plain text.

## How the project protects itself

No dependencies and no build step in the extension; pinned development tools and GitHub Actions;
read-only workflow tokens; CodeQL and OpenSSF Scorecard on every change; signed commits and tags;
reproducible release archives with build provenance. Details are in
[docs/AUDIT.md](docs/AUDIT.md).
