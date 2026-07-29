# DRAFT — the author is rewriting this by hand, do not polish or finalize this file.

# philosophy

Notes toward "why does sypi exist." Rough. Rewrite this properly later.

## what this is

sypi is a hard fork of an upstream MIT-licensed coding-agent monorepo,
vendored straight into the repo, with no upstream remote to track anymore.
The inherited core stays a third party's work, credited under its own
license; everything layered on top of it — the extensions, the shared
core modules, the conventions in `AGENTS.md` — is my own, original,
built my way.

## the actual reason it exists

Lots of extensions already exist for the things I want (memory, LSP,
skills, profiles, whatever). I don't install them. I rebuild the feature
myself, in my own extension, my own way.

Why bother, if the feature already exists elsewhere?

- I want to understand exactly what's running and why. Not trusting a
  black box someone else wrote, even a well-intentioned one.
- I want it built the way I'd build it — my storage conventions, my UI
  conventions, my constraints (no in-repo state, one tool per domain,
  etc). Someone else's extension was designed around their own opinions,
  not mine, and retrofitting it is more work than just writing it.
- It's a way of actually learning the problem space instead of consuming
  a solution to it. Building the LSP tool, the memory store, the OAuth
  flow myself means I understand how those things work, not just how to
  configure them.
- Looking at someone else's source for ideas is fine and normal — that's
  just reading. Installing/importing someone else's ready-made extension
  as a dependency is the thing I don't do here. The line is "learn from
  it" vs "depend on it."

So: reference other extensions' behavior/approach freely. Never `npm
install` or import one. Every extension in this repo is a from-scratch
implementation of a feature.

The fork itself is a different call. Forking means owning the core
directly — editing it, not just building against it from arm's length —
and that's deliberate too: once the extensions needed things the
upstream host didn't expose cleanly, staying a pure extension layer on
somebody else's release cadence stopped making sense.

## why it's all MIT, and why that's still two licenses

The vendored core keeps the permissive license it arrived under — that's
a condition of using it at all, not a preference, and it's credited in
`LICENSE` and the third-party notice file for exactly that reason.
Everything I've actually written — the extensions, the shared core
modules built for them — is MIT too. Take it, fork it, sell it, close
your fork; the only thing asked is that the notices come along.

Same license, still two grants, and that part does not blur together.
The upstream notice belongs to a different copyright holder than mine.
Matching license text is not a shared notice, so neither one covers the
other and they never get folded into a single block — `LICENSE` carries
both, in full, and a copy of this software carries both.

## why the rules are this strict (the design laws in AGENTS.md)

Because "a setup I fully own and understand" only stays true if enforced
mechanically, not just intended. The design laws — crediting what's
inherited without claiming it, domain independence, no repo state, terse
prompt style on by default, rtk-forced shell, first-party identity on OAuth,
strict TypeScript, uniform storage/seeding conventions, the green gate —
are what keep a growing pile of extensions from turning into an
unaccountable mess — each one stays small, standalone, inspectable, and
replaceable without the others noticing.

## in one line

sypi is what happens when instead of installing the extension, you
build it yourself, on purpose, every time — now with the ground it
stands on owned outright instead of rented.

---

TODO for rewrite: probably want a short "who is this for" (answer: just
me, but written so it'd make sense to someone else reading the repo)
and maybe cut the license section down, feels like it's padding.
