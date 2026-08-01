# @synthryn/sypi-notify

Optional local desktop notifications for completed SyPi turns. It reads only the host-provided `notify` settings block and runs an argv-only local notifier: `terminal-notifier` or `osascript` on macOS, `notify-send` on Linux, and PowerShell on Windows. It needs no account, API key, token, password, keyring, or network access; installation requires `npm`, and the catalog discloses platform notifier tools before consent.
