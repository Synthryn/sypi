<!-- Read CONTRIBUTING.md and AGENTS.md before opening a PR. -->
<!-- Base this on `dev`. `master` is the default branch but receives releases
     only, so GitHub will have preselected the wrong base. -->

## What changed

<!-- What this PR does and why. Link the issue it addresses, if any. -->

## How it was verified

<!-- Tests added or updated, and any manual steps taken. -->

## Checklist

- [ ] This PR is based on `dev`, not `master`
- [ ] `npm run check` is green locally -- CI runs the same gate on this PR
- [ ] Change is surgical: no refactors, renames, or reformatting beyond what
      the task requires (`AGENTS.md` L18)
- [ ] Scoped to one extension or core where possible; commit subjects follow
      Conventional Commits
- [ ] New or changed behavior is covered by tests that use `test/harness.ts`
      and a temporary state directory, never real user state
- [ ] Vendored tree under `packages/` is untouched unless the task targets it;
      if it is touched, its copyright notices are intact (`AGENTS.md` L1)
- [ ] Any code here that I did not write myself is identified above, with
      where it came from and under what licence (`AGENTS.md` L1)
- [ ] Docs updated where user-visible behavior changed
