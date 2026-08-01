# @synthryn/sypi-stdin

Optional piped-stdin ingestion for SyPi: `command | sypi` becomes first interactive user turn without a copy-paste step. It reads only non-TTY stdin, caps input at 128 KB, and skips RPC, JSON, and print modes where host owns stdin. It needs no account, API key, token, password, keyring, network access, or external binary; installation requires `npm`, disclosed by catalog before consent.
