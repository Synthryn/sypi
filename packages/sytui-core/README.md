# @sytui/core

Owns the framework-neutral semantic host, immutable values, lifecycle, and
recovery reference path. It may depend inward on `@sytui/spec`; it never owns a
TTY, framework lifecycle, or terminal byte encoder.

P0-04 provides the first host-owned semantic boundary: `SemanticHost` validates
and canonicalizes a complete `SceneSnapshot`, checks session generation and
base revision, and publishes an immutable committed revision only after every
check succeeds. A rejected candidate returns a typed redacted error and leaves
the previous state and invalidation epoch unchanged.

The package remains framework-neutral and terminal-free. Layout, focus,
controllers, terminal sessions, and renderer behavior arrive in later PLAN
phases behind this admission boundary.
