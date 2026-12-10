// A fake for the key check that /login runs before it stores an API key: api.x.ai and api.deepseek.com
// model listings go to a local server. A preload rewrites those fetches; `env` is the `env` of `t.launch`.
import { mkdtempSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";

const HOSTS = ["api.x.ai", "api.deepseek.com"];

/** Keys starting with `sk-bad` get a 401; any other key lists two models. */
export async function startFakeKeyed() {
  const server = createServer((req, res) => {
    res.setHeader("content-type", "application/json");
    if (!(req.url ?? "").endsWith("models")) {
      res.statusCode = 404;
      return res.end("{}");
    }
    if ((req.headers.authorization ?? "").startsWith("Bearer sk-bad")) {
      res.statusCode = 401;
      return res.end(JSON.stringify({ error: "invalid key" }));
    }
    return res.end(
      JSON.stringify({ data: ["e2e-model-one", "e2e-model-two"].map((id) => ({ id })) }),
    );
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  server.unref();
  const preload = join(mkdtempSync("/private/tmp/sk-"), "preload.mjs");
  writeFileSync(
    preload,
    `const real = globalThis.fetch;
const hosts = ${JSON.stringify(HOSTS)};
globalThis.fetch = (input, init) => {
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  const m = /^https:\\/\\/([^/]+)(\\/.*)$/.exec(url);
  return real(m && hosts.includes(m[1]) ? "http://127.0.0.1:${server.address().port}" + m[2] : input, init);
};
`,
  );
  return {
    env: { NODE_OPTIONS: `--import ${preload}` },
    close: () => server.close(),
  };
}
