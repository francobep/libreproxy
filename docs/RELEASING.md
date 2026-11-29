# Releasing

A release is a signed tag. Pushing it makes the [release workflow](../.github/workflows/release.yml)
check the tag's signature, audit and test the tagged commit, build the archive, sign its build
provenance and publish it. A tag that is not annotated, or whose signature GitHub cannot verify
against the keys of the account that made it, publishes nothing. The archive is never built on
someone's computer.

## Steps

1. Choose the version. LibreProxy follows [Semantic Versioning](https://semver.org/): a fix is a
   patch, a new feature is a minor, and anything that changes stored settings in a way older
   versions cannot read, or that needs a new permission, is a major.
2. On a branch, set the version in `extension/manifest.json` and `package.json` (and run
   `npm install --package-lock-only` so the lock file follows).
3. In `CHANGELOG.md`, rename "Unreleased" to `## [X.Y.Z] - YYYY-MM-DD` and start a new, empty
   "Unreleased" section above it.
4. Open a pull request, wait for CI, merge.
5. Optional rehearsal: run the "Release" workflow by hand on `main` (Actions > Release > Run
   workflow). It audits, tests and builds, and publishes nothing.
6. Tag the merge commit and push the tag:

   ```sh
   git switch main && git pull
   git tag -s vX.Y.Z -m "LibreProxy X.Y.Z"
   git push origin vX.Y.Z
   ```

7. Watch the workflow. It refuses to publish if the tag, the manifest and the changelog disagree,
   if the audit fails or if a test fails.

The release page then has `libreproxy-X.Y.Z.zip`, `SHA256SUMS`, the changelog section and the
commands to verify the archive.

## Publishing to a browser store

Upload the same `libreproxy-X.Y.Z.zip` from the release page to the Chrome Web Store or the Edge
Add-ons dashboard. Do not build another archive: the point is that the store copy can be compared
with the release (see [AUDIT.md](AUDIT.md)).

Both stores ask why each permission is needed and what data is handled.
[PERMISSIONS.md](PERMISSIONS.md) and [PRIVACY.md](../PRIVACY.md) have the answers.

## If a release is bad

Do not move or delete a tag: version tags are protected, and other people may already have
verified against it. Fix the problem and release the next patch version. For a security problem,
follow [SECURITY.md](../SECURITY.md) and publish an advisory with the fix.
