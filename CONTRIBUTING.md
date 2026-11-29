# Contributing

Thanks for wanting to help. LibreProxy is meant to stay small enough to read in one sitting, so
the bar for adding things is deliberately high and the bar for making things clearer is low.

## Before you write code

- **Security problems:** do not open an issue. See [SECURITY.md](SECURITY.md).
- **Bugs and ideas:** open an issue first if the change is more than a small fix, so nobody
  writes something that will not be merged.

## Ground rules

These are what make the project easy to audit. A pull request that breaks one needs a very good
reason, stated up front.

1. **No dependencies and no build step in the extension.** What is in `extension/` is what runs.
2. **No new permission, browser API or network request** without updating
   [`tools/audit.py`](tools/audit.py), [docs/PERMISSIONS.md](docs/PERMISSIONS.md) and
   [docs/THREAT-MODEL.md](docs/THREAT-MODEL.md) in the same pull request. The audit fails until
   its policy is changed, on purpose: it makes such a change impossible to miss in review.
3. **No HTML from strings.** Build nodes with `h()` from `extension/lib/dom.js`.
4. **Everything from outside is normalised first**: storage and files. See
   `extension/lib/model.js`.
5. **Behaviour has a test.** `tests/run.py` drives the real extension in a real browser; add a
   check that fails without your change.
6. **Types are documented.** Functions carry JSDoc types, and `npm run typecheck` checks them.

## Setting up

The extension needs no setup: load `extension/` unpacked (see the README) and reload it after an
edit. For the checks you need Python 3.10+, Chrome or Edge, and Node 24.

```sh
npm ci                     # development tools only, pinned by package-lock.json
npm run check              # ESLint, TypeScript, Prettier
python3 tools/audit.py     # security promises
python3 tests/run.py       # end-to-end tests (add --browser edge)
```

`npm run format` fixes formatting. CI runs all of the above, on Chrome and Edge, plus CodeQL.
If you have no Node at hand, send the change anyway: when the formatting check fails, CI prints
what the formatter would change.

## Pull requests

- Keep each pull request to one change, with a description of what it does and how you checked it.
- Write commit subjects in the imperative, under about 70 characters ("Refuse PAC scripts over
  2 MB"); explain the why in the body when it is not obvious.
- Add a line to "Unreleased" in [CHANGELOG.md](CHANGELOG.md) if users will notice the change.
- Sign your commits if you can (`git commit -S`); the `main` branch only accepts signed commits,
  and a squash merge through GitHub satisfies that.

## Licence

LibreProxy is licensed under GPL-3.0-or-later. By contributing you agree that your contribution
is licensed the same way, and you confirm that you have the right to submit it. New files start
with the two-line SPDX header that the existing ones have.

Do not copy code from other extensions unless its licence is compatible with GPL-3.0-or-later,
and say so in the pull request when you do.
