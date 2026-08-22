# SyTUI second consumer

This small independent consumer composes the public SyTUI package entry points
into a browser-familiar terminal dashboard. It deliberately does not import
SyPi internals, renderer internals, or unpublished files.

The example includes a shell surface with a navbar, sidebar, panel, modal,
tabs, table data widget, chart, list, and editor. `DashboardApp` routes both
keyboard and pointer controller inputs, keeps text input focus explicit, and
renders structural alternatives at narrow widths. The recovery, lifecycle,
diagnostics, and replay helpers use the public memory-host and testing APIs
with local deterministic fixtures.

Run the bounded checks from this directory:

```sh
npm run sytui:check
```

The check packs the public `sytui` package and its local transitive archives,
installs those archives into a temporary offline project, and imports the
consumer from its packed entry point. Build the SyTUI package `dist`
directories first when running `npm run sytui:pack:install` directly.

The package is private incubation material. The manifest is descriptive only;
it does not claim adapter conformance, terminal compatibility, or P5
acceptance.
