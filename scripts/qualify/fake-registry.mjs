// Fake package registries for the docs-lookup scenario, one mirror per registry under one origin:
// /npm (metadata), /files (package files), /docsrs (HTML pages), /pypi (JSON). Appends every request
// path to QUALIFY_REGISTRY_LOG. Run with plain node.
import http from "node:http";
import { appendFileSync } from "node:fs";

const ROUTES = {
  "/npm/ms/2.1.3": {
    type: "application/json",
    body: JSON.stringify({
      name: "ms",
      version: "2.1.3",
      description: "Tiny millisecond conversion utility",
      types: "./index.d.ts",
    }),
  },
  "/files/ms@2.1.3/README.md": {
    type: "text/markdown",
    body: "# ms\n\nConvert time formats to milliseconds.\n\n## Usage\n\nCall `ms('2 days')` to get the number of milliseconds.\n\n## Options\n\nPass `{ long: true }` to format a number as words.\n",
  },
  "/files/ms@2.1.3/index.d.ts": {
    type: "text/plain",
    body: "/** Converts a time string to milliseconds, or a number to a string. */\nexport declare function ms(value: string | number, options?: { long?: boolean }): string | number;\n",
  },
  "/docsrs/quartz/0.9.1/quartz/": {
    type: "text/html",
    body: "<html><head><style>x{}</style></head><body><nav>menu</nav><main><h1>Crate quartz</h1><p>An event-driven, non-blocking I/O platform.</p><h2>Spawning</h2><p>Use <code>quartz::spawn</code> to run a task concurrently.</p><pre><code>quartz::spawn(async { 1 });</code></pre></main></body></html>",
  },
};

http
  .createServer((req, res) => {
    appendFileSync(process.env.QUALIFY_REGISTRY_LOG, `${req.method} ${req.url}\n`);
    const route = ROUTES[req.url];
    res.writeHead(route ? 200 : 404, { "content-type": route?.type ?? "text/plain" });
    res.end(route?.body ?? "not found");
  })
  .listen(Number(process.env.QUALIFY_REGISTRY_PORT), "127.0.0.1", () =>
    console.error("fake registry up"),
  );
