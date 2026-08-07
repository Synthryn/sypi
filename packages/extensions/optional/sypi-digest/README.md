# @synthryn/sypi-digest

Optional session-start Git digest for SyPi. It stores one atomic marker per project under `~/.sypi/digest/`, then reports commits since the previous session without sending data anywhere. It needs no account, API key, token, password, or network access; it requires `git` on `PATH`, and installation requires `npm`, both disclosed by catalog before consent.

## Layering with the built-in digest

The product core already runs this exact session-start digest natively (same
`digest` profile block, same state path under `~/.sypi/digest/`). Both write
the same marker, so installing this package alongside the built-in does not
double-notify: whoever runs second sees the fresh marker and stays silent.
Install it only when running a host that does not run the built-in digest.
