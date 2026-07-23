# DRAFT — the author is rewriting this by hand, do not polish or finalize this file.

# philosophy

Notes toward "why does jardopi exist." Rough. Rewrite this properly later.

## what this is

jardopi is my own set of Pi coding-agent extensions. Personal setup, not a
product. It runs on top of Pi (`@earendil-works/pi-coding-agent`) — Pi is
the host/framework, jardopi is what I've built on it.

## the actual reason it exists

Lots of Pi extensions already exist for the things I want (memory, LSP,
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
  just reading. Installing/importing their code as a dependency is the
  thing I don't do here. The line is "learn from it" vs "depend on it."

So: reference other extensions' behavior/approach freely. Never `npm
install` or import one. Every extension in this repo is a from-scratch
implementation of a feature, even a feature that's one `pi install` away
in someone else's package.

## why GPLv2 (L8)

Copyleft, on purpose. If jardopi code gets reused, the reuse has to stay
open too — same spirit as "don't quietly depend on closed work," applied
in the other direction. Whatever forks or borrows from jardopi owes the
same openness back.

## why the rules are this strict (L1-L10 in CLAUDE.md)

Because "personal setup I fully own and understand" only stays true if
enforced mechanically, not just intended. The design laws (independence
between extensions, no repo state, terse caveman UX baked in, rtk-forced
shell, first-party identity on OAuth, TypeScript+jiti no-build, GPLv2,
uniform storage/seeding conventions) are what keep a growing pile of
extensions from turning into an unaccountable mess — each one stays
small, standalone, inspectable, and replaceable without the others
noticing.

## in one line

jardopi is what happens when instead of installing the extension, you
build it yourself, on purpose, every time.

---

TODO for rewrite: probably want a short "who is this for" (answer: just
me, but written so it'd make sense to someone else reading the repo)
and maybe cut the L8 section down, feels like it's padding.
