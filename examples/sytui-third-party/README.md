# Third-party SyTUI headless example

This fixture is an independently authored, headless **testing adapter** example,
not an end-user runtime component package. It intentionally peers on the public
`@sytui/testing` entry point for conformance fixtures and uses `sytui` and
`sytui/ui` for the application path. It has no SyPi dependency, framework
adapter dependency, terminal handle, or private SyTUI import.

Run the bounded local checks from this directory:

```sh
npm run sytui:check
```

The package is private incubation material. `sytui:pack` performs a dry-run
pack check; publication is not implied. The manifest's adapter claim covers
semantic conformance only. Physical terminal and native accessibility support
remain separate observed claims.
