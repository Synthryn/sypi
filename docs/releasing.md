# Releasing

SyPi and SyTUI share one version. Every manifest in both repositories carries it, and
`pnpm run lint` fails when one here differs.

## Channels

| Channel | Branch    | Version                              | npm tag  | Git tag          |
| ------- | --------- | ------------------------------------ | -------- | ---------------- |
| Release | `master`  | `0.1.0-alpha.N`                      | `latest` | `vX.Y.Z-alpha.N` |
| Nightly | `staging` | `<last release>.next.<YYYYMMDD>`     | `next`   | none             |
| Dev     | `dev`     | unpublished, `<version> (dev <sha>)` | none     | none             |

After a stable release the nightly is `X.Y.(Z+1)-next.<YYYYMMDD>`; before any release it is
`0.1.0-alpha.0.next.<YYYYMMDD>`.

## Branches

Changes move `dev` → `staging` → `master` through pull requests. Once a pull request's
`green gate` check passes, an admin fast-forwards the target branch to it
(`git push origin dev:staging`), and GitHub marks the pull request merged. The branches keep the same
commits; the merge buttons are not used, because rebase and squash create new commits. A release is tagged on the
`master` commit after that.

## Order

Publish SyTUI version V first. Then SyPi pins `@synthryn/sytui` at exactly V and publishes V.

The Homebrew tap follows a release after a day because Homebrew enforces a one-day npm cooldown.

## Commands

```sh
node scripts/version.mjs current            # the version in the tree
node scripts/version.mjs next               # tonight's nightly version; needs the v* tags
node scripts/version.mjs set 0.1.0-alpha.2  # write it into every manifest
node scripts/version.mjs check
node scripts/version.mjs changelog 0.1.0-alpha.2  # date the Unreleased notes
```

`CHANGELOG.md` is written by hand: add what users will notice under `Unreleased`. The GitHub release
takes its notes from the section for its version; publishing a tag fails without one, before npm.

## Release build

A version change stales the plugin pins in `catalog/packages.json`, so commit it, rebuild and repin:

```sh
node scripts/version.mjs set 0.1.0-alpha.2
node scripts/version.mjs changelog 0.1.0-alpha.2
git commit -am "chore(release): 0.1.0-alpha.2"
SYPI_RELEASE=1 pnpm build
node scripts/catalog.mjs --repin
git commit -am "build(catalog): repin 0.1.0-alpha.2"
SYPI_RELEASE=1 pnpm build                   # packs the repinned catalog
```

`SYPI_RELEASE=1` makes `sypi --version` print the bare version. A nightly runs the same steps
without the changelog and never pushes its commits.
