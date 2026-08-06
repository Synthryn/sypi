# Report a security problem

Open a private GitHub security advisory on this repository. Do not open a
public issue and do not post the details in a discussion.

Include the version (`npm start -- --version`), your operating system, the
steps that reproduce the problem, and what an attacker gains.

## What counts as a vulnerability here

SyPi runs an agent that reads your files and runs commands with your own
privileges. The approval system is not a sandbox. Code you install — an
extension, an MCP server, a skill — runs with your privileges by design, and
the approval system does not gate it. A report that an installed extension can
read your files describes the documented model, not a defect.

A report is in scope when it shows one of these:

- A tool call runs without the approval the active ruleset requires.
- The safety floor lets through a command it lists.
- SyPi writes a credential somewhere readable, or into a repository.
- SyPi reads or executes project-local content that you never trusted.

[site/docs/about/security.md](site/docs/about/security.md) states the full
trust model: what SyPi treats as untrusted, what asks before it runs, and what
leaves the machine.

## Known dependency vulnerabilities

Run `npm audit` in a checkout to see the current state. Advisories are fixed
where a non-breaking upgrade exists. The security page linked above names the
ones that are still open and why each one is unfixed.
