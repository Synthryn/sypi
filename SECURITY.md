# Security

## Reporting a vulnerability

Report vulnerabilities privately through GitHub: open the repository's
[Security tab](https://github.com/Synthryn/sypi/security) and choose "Report a vulnerability".
Do not open a public issue, and do not put credentials or personal data in any report.

Include the SyPi version (`sypi --version`), your platform and Node.js version, the steps to
reproduce, and the impact you expect.

## Supported versions

Fixes go into the latest release. SyPi is in alpha, so older releases are not patched.

## Security model

The runtime enforces permissions, but these are **not an OS sandbox**: official plugins and command servers
run with your user's access. On macOS and Linux an operating-system sandbox, on by default, confines the
other plugins. Install only plugins you trust. See
[docs/security.md](docs/security.md) and [docs/permissions.md](docs/permissions.md).
