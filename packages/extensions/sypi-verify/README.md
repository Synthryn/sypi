# sypi-verify

Optional verification receipts for SyPi. It records mutations and verification commands in session state, migrates prior verification baselines, checks cited changed files, and emits a receipt on a successful completion claim.

The host does not currently expose dynamic gate discovery or diagnostics to independently installed packages. The optional reports those capabilities explicitly. Set `verify.gate.command` and `verify.gate.args` in trusted settings to run a bounded explicit gate through the host process authority.
