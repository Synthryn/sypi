# Third-party SyTUI headless example

This fixture is an independently authored, headless library example. It uses
only the public `@sytui/testing` entry point and has no SyPi dependency,
framework adapter dependency, terminal handle, or private SyTUI import.

Run the bounded local checks from this directory:

```sh
npm run sytui:check
```

The package is private incubation material. `sytui:pack` performs a dry-run
pack check; publication is not implied. The manifest's adapter claim covers
semantic conformance only. Physical terminal and native accessibility support
remain separate observed claims.
