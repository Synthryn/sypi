# @synthryn/sypi-server

Experimental. This package is under active development and may change or be removed without notice. Its CLI, APIs, and behavior are not yet stable.

Server package for sypi.

## CLI

```bash
sypi-server --help
```

## Trust boundary

The server listens on a unix domain socket under the state directory
(`SYPI_SERVER_DIR`, otherwise `<agent dir>/server/server.sock`). Both the
directory and the socket are created owner-only (`0700`), and **that file
permission is the entire access control**. There is no token, handshake, or
per-request credential: any process running as the same user may connect, spawn
and stop agent instances, and open an RPC stream into a live session. An agent
session reaches the bash tool, so a same-user process reaching this socket can
run commands with the session's approval posture.

This is deliberate. A token would have to be stored in a file the same user can
read, so it would not raise the bar against the only attacker the socket faces.
Treat "same user" as the security boundary: do not run the server as a user
shared with untrusted processes, and do not relax the directory mode or expose
the socket through a proxy that accepts other users' connections.
