# Contributing to jardopi

Thanks for helping out. jardopi is a personal Pi coding-agent setup built as a
collection of independent Pi extensions. This guide is the short version of the
contribution rules. The full, binding laws live in [`CLAUDE.md`](./CLAUDE.md).
Read it before you open a PR.

## The gate

Every change must pass the gate before it lands. Run:

```
npm run check
```

This is `typecheck && lint && format:check && test`, in that order:

- `npm run typecheck` -- `tsc --noEmit`
- `npm run lint` -- `oxlint --deny-warnings` (warnings are errors)
- `npm run format:check` -- `oxfmt --check .` (run `npm run format` to fix)
- `npm run test` -- `vitest run`

A change is not done until `check` is green. Do not open a PR, add an extension
to the manifest, or commit on red. `oxfmt` also formats Markdown, so run
`npm run format` after editing any docs or the `format:check` step fails.

CI runs the same `npm run check` on every PR and on pushes to `master`
(`.github/workflows/ci.yml`).

## Local commit hooks

Optional but recommended: install the versioned hooks in `scripts/git-hooks/`
so bad commits get caught before they leave your machine.

```
git config core.hooksPath scripts/git-hooks
```

This wires up two hooks (no husky, plain POSIX `sh`):

- `commit-msg` -- rejects a commit subject that isn't Conventional Commits
  format (see "Commit conventions" below).
- `pre-commit` -- runs `oxlint` on staged `.ts`/`.tsx` files only. This is a
  fast subset, not the full gate -- it does not run `typecheck`, `format:check`,
  or `test`. Run `npm run check` yourself before opening a PR.

## Extension architecture

Each extension is one directory under `extensions/` and owns one domain. The
rules that keep them independent:

- **Import only the core.** An extension may import from `../../core` and
  nothing else in this repo. Never import another extension. Removing any one
  extension must break nothing else.
- **At most one model-facing tool per extension.** Register a single tool per
  domain and branch behaviors on an `op:` parameter. No tool floods. (Restyling
  Pi's own built-in tools by re-registering their names is allowed -- it adds
  zero tools to the model's surface.)
- **Zero in-repo state.** Runtime state goes to the session via
  `pi.appendEntry()` or to global `~/.pi/agent/jardopi/`. Never write agent
  state, config, or scratch files into this repo or the user's project.
- **No build step.** Extensions load as TypeScript via jiti. Keep them
  dependency-free except through the core.

## TypeScript expectations

TypeScript runs at maximum strictness (`strict: true` plus every extra flag --
see `CLAUDE.md` and `tsconfig.json`).

- **No `any`.** Use `unknown` plus narrowing, or a real type. No `as any`, no
  `@ts-ignore` / `@ts-expect-error` without a one-line justification comment.
- **No non-null assertions (`!`)** to silence the compiler. Handle `undefined`;
  `noUncheckedIndexedAccess` is on for exactly this reason.
- Every exported function gets an explicit return type. No implicit `any`
  params.
- Prefer `type` aliases and discriminated unions. Validate external and tool
  input with Typebox schemas -- do not trust `unknown` blindly.
- Throw `Error` subclasses with messages. Never swallow errors; no empty
  `catch`.

## Glyph policy

Terminal icons are **Nerd Font glyphs only** -- no emoji, no dingbats, no
geometric shapes. The user runs a Nerd Font-patched terminal, so pick a Nerd
Font codepoint (see the statusline extension's icon set for verified picks)
instead of a pictograph. This is enforced by a test in `npm run check`.

Markdown is different: docs render on GitHub in a browser, where Nerd Font
private-use codepoints show as tofu. **Docs use ASCII** (`[x]`, `-`) and must
contain no emoji. Typographic punctuation (em-dash, ellipsis, arrows, box
drawing) stays legal everywhere.

## Commit conventions

- Conventional Commits, present tense, scoped to one extension where possible:
  `feat(hashline): ...`, `fix(core): ...`, `docs: ...`.
- Commit only when asked. Never commit with `check` red.
- Never commit agent/tool config, state, session, or scratch files. See
  `CLAUDE.md` for the full list of banned paths.

## Adding a new extension

1. Create `extensions/jardopi-<name>/` with an `index.ts` that registers the
   extension (at most one model-facing tool; import only from `../../core`).
2. Add a `test.ts` using the fake `pi`/`ctx` harness in `test/harness.ts` --
   assert your tool and hook behavior, plus a CLI smoke test for anything that
   shells out. Tests run against a temp agent dir, never real `~/.pi`.
3. Add a one-paragraph `README.md` in the extension folder describing what it
   does and its done criteria.
4. Add a gate-before-import stub `extensions/jardopi-<name>/entry.ts` (copy an
   existing one and change the extension name it passes to `lazyExtension`),
   and add that entry path (`extensions/jardopi-<name>/entry.ts`) to the
   `pi.extensions` array in `package.json`. The stub keeps a profile-disabled
   extension from ever being transpiled at startup; `test/entry-stubs.test.ts`
   enforces the pairing.
5. Run `npm run check` and confirm it is green.

An extension is "shipped" once it is listed in the `pi.extensions` manifest,
has a `README.md`, and the gate passes.

## Where the full rules live

This guide is a summary. When it and the source of truth disagree, the source
of truth wins:

- [`CLAUDE.md`](./CLAUDE.md) -- hard project rules: the design laws (L1-L10), the
  gate, banned paths, strictness flags, storage model, and conventions.
