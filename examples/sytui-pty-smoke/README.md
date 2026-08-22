# SyTUI POSIX PTY smoke

This private example mounts a small application through the public `sytui`
facade and drives it inside a real POSIX pseudo-terminal. It is intentionally
separate from SyPi product code and does not import any SyPi module.

The smoke verifies all of the boundaries that an in-memory stream test cannot:

- a terminal-hosted frame reaches the PTY output;
- `Enter` reaches a public action binding;
- a PTY resize reaches the source through the public interaction surface;
- `q`, raw Ctrl-C, and canonical-mode EOF all finish the run; and
- each exit path restores the alternate screen, cursor, mouse, and bracketed
  paste modes while the app's close operation remains idempotent.

## Run

Build the SyTUI package `dist` directories first, then run:

```sh
npm run sytui:test
```

The test prefers the already-installed `node-pty` test helper because it
allocates a real POSIX PTY and exposes deterministic keyboard writes and resize
operations. When that helper is unavailable it tries the system `expect`
command, then the system `script` command as a real-PTY fallback. The fallback
drives the PTY master while changing the slave dimensions with `stty` and
`SIGWINCH`.

On non-POSIX hosts, or POSIX hosts without a usable PTY primitive, the test
reports a clear skip rather than pretending that pipes are a PTY. A skipped
test is not evidence of terminal compatibility; CI should provide `node-pty`,
`expect`, or `script` for the full smoke.

The package is private incubation material. It has no SyPi runtime dependency
and is not a public compatibility promise.
