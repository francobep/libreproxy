## What this changes

<!-- What does a user or a reviewer need to know? Link the issue if there is one. -->

## How it was checked

<!-- Commands you ran, or what you did in the browser. -->

## Checklist

- [ ] `npm run check`, `python3 tools/audit.py` and `python3 tests/run.py` pass.
- [ ] New behaviour has a test in `tests/run.py`.
- [ ] No new dependency, build step, permission or network request. If there is one, `tools/audit.py`,
      `docs/PERMISSIONS.md` and `docs/THREAT-MODEL.md` are updated in this pull request.
- [ ] `CHANGELOG.md` has a line under "Unreleased" if users will notice the change.
