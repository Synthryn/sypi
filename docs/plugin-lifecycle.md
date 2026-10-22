# Private plugin lifecycle

The private runtime has authenticated user-only methods for installed-package listing,
local `.tgz` review with a supplied `sha256:` digest, approval, and project/global
enablement. They require an explicitly supplied `PrivatePluginManagement` owner with
trusted activation readiness and generation bindings. Model and plugin principals do
not receive management authority.

Review stages validated archive bytes without running package code. It discloses the
complete selected declaration graph, origin, archive digest, requested permissions or
inherit-profile mode, dependency/command/runtime impact, and this warning:

> Full user access — unsigned; managed permissions do not sandbox this package

An origin and digest identify reviewed bytes, not a publisher or sandbox. Approval is
bound to the reviewing connection and current graph, consumed before activation, and
cannot activate twice. Activation uses the existing installer and graph transaction;
updates retain already-installed sealed packages without requiring their original
archives. New admissions select the committed generation; retained generation leases
are unchanged.

Project enablement overrides global enablement, including explicit false. Clearing an
override resumes inheritance. Project keys use the resolved workspace identity. The
trusted host owner must withdraw discovery, actions and observers before acknowledging
disable; enable requires its live activation implementation. These settings do not
grant permissions.

## Portable contributions

When `pluginRoute.contributions` is configured, `client.contributions.snapshot` returns
a bounded full replacement and attachment-local bindings. `client.session.subscribe`
authenticates the attachment/session and subscribes to replacement notifications via
`runtime.contributions.changed`. A failed/oversized replacement fences its handles and
uses `runtime.session.repair`; no partial replacement is installed.

`client.view.action` validates the attachment, target, execution, view revision, node,
value and nonce. A current handle is consumed before waiting for plugin code. Replaced
presentations and withdrawn registrations cannot admit another callback. The dispatcher
calls `plugin.view.action` under a generation lease; plugin return data does not update
the view. Packages publish replacement views through `presentation.publish`.

## Limitations

The production application does not yet construct an arbitrary-package host factory
or management owner. Its current route is injected by trusted runtime callers. Public
1.1 handshake/session establishment and TUI Plugins navigation/rendering are not joined
by this candidate. Removal is a separate runtime lifecycle implementation; no removal
UI is exposed here. No package JavaScript is imported into a client by these changes.
