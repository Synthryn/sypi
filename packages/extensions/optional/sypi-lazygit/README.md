# @synthryn/sypi-lazygit

Optional `/git` integration for SyPi. When invoked from the interactive
terminal, it checks that `lazygit` is available on `PATH`, releases the
terminal to lazygit, and resumes SyPi when lazygit exits. SyPi does not bundle,
reimplement, download, or configure lazygit.

Install lazygit separately with the package manager for your platform, then
install this extension. If lazygit is missing, `/git` reports the missing
optional dependency and leaves the rest of SyPi available.

The extension needs no account, API key, token, password, keyring, or network
access. The catalog discloses both `npm` for extension installation and
`lazygit` on `PATH` before consent.
