import { execFileSync } from "node:child_process";
import { once } from "node:events";
import net from "node:net";
import { existsSync, realpathSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  browserConfig,
  sandboxCommand,
  sandboxProfile,
  sandboxSupported,
} from "../../../../../../../apps/sypi/src/features/diagrams/engine/mermaid-guard.ts";
import { render } from "../../../../../../../apps/sypi/src/features/diagrams/engine/render.ts";
import { blank, fake, optionsOf, paletteOf, read, scratch } from "./helpers.ts";

const FLOW = "flowchart TD\n A[Start] --> B{Ready?}\n B -->|yes| C[Go]";
const draw = (
  source: string,
  settings: Record<string, unknown> = {},
  directory = scratch("data"),
) =>
  render(
    { source, kind: undefined },
    optionsOf(settings),
    paletteOf("synthryn"),
    directory,
    undefined,
  );

describe("mermaid-cli guard", () => {
  it("refuses Mermaid directives, front-matter config, image shapes and url() before mmdc starts", async () => {
    const dir = scratch("mmdc-bypass");
    const program = fake(
      dir,
      "mmdc",
      `fs.copyFileSync(dir + "/mmdc.png", process.argv[process.argv.indexOf("-o") + 1]);`,
      blank(100, 80),
    );
    const sources = [
      'flowchart TD\n A@{ img: "file:///etc/hosts", label: "x" }',
      'flowchart TD\n A@{ icon: "fa:car" }',
      '%%{init: {"themeCSS": ".node{background:url(file:///etc/hosts)}"}}%%\nflowchart TD\n A-->B',
      "---\nconfig:\n  themeCSS: x\n---\nflowchart TD\n A-->B",
      "flowchart TD\n A-->B\n classDef c background:url(http://x/y)",
      // front-matter fences and keys Mermaid accepts but a text match misses
      "---   \nconfig:\n  themeCSS: x\n---\nflowchart TD\n A-->B",
      '---\n"config": {themeCSS: x}\n---\nflowchart TD\n A-->B',
      "---\n{config: {themeCSS: x}}\n---\nflowchart TD\n A-->B",
      "---\ntitle: a\nconfig:\n  altFontFamily: x\n---\nflowchart TD\n A-->B",
      "\n\n---\nconfig: {}\n---\nflowchart TD\n A-->B",
      // a `}` inside a quoted label, escaped keys, odd shapes
      'flowchart TD\n A@{ label: "}", img: "http://x/y.png" }',
      'flowchart TD\n A@{ label: "x", "\\u0069mg": "http://x/y.png" }',
      'flowchart TD\n A@{ "i\\x6dg": "http://x/y.png" }',
      "flowchart TD\n A@{ shape: rect, label: x",
      // Mermaid strips whole-line %% comments and reads multi-line data as a YAML block
      'flowchart TD\n A@{\n  label: x\n  img: "http://x/y.png"\n}',
      'flowchart TD\n A@{ label: x,\n%% hide\n img: "http://x/y.png" }',
      "flowchart TD\n %% A@{ shape: rect }\n A@{ label: x, %% y\n }",
      // CSS functions, escapes and imports in style lines
      "flowchart TD\n A-->B\n classDef c background:image-set(red)",
      "flowchart TD\n A-->B\n classDef c background:-webkit-image-set('http://x/y' 1x)",
      "flowchart TD\n A-->B\n classDef c background:u\\72l(http://x/y)",
      "flowchart TD\n A-->B\n style A fill:#fff;background:src(x)",
      "flowchart TD\n A-->B\n linkStyle 0 stroke:red;background:cross-fade(a,b)",
      "flowchart TD\n A-->B\n A-->C; classDef c @import 'http://x'",
      // a bare CR ends a line for Mermaid (it normalises \r\n? first)
      'flowchart TD\n%% x\rA@{ img: "file:///etc/x" }\n',
      'flowchart TD\r%% x\rA@{ img: "file:///etc/x" }\r',
    ];
    for (const source of sources)
      await expect(
        draw(source, { mmdcPath: program, mmdcSandbox: false, mermaidEngine: "mmdc" }),
      ).rejects.toThrow(/may not/u);
    expect(existsSync(join(dir, "mmdc.calls"))).toBe(false);
  });

  it("still draws plain front matter, label/shape data and colour styles through mmdc", async () => {
    const dir = scratch("mmdc-allowed");
    const program = fake(
      dir,
      "mmdc",
      `fs.copyFileSync(dir + "/mmdc.png", process.argv[process.argv.indexOf("-o") + 1]);`,
      blank(100, 80),
    );
    const sources = [
      "---\ntitle: Pets\ndisplayMode: compact\n---\nflowchart TD\n A-->B",
      'flowchart TD\n A@{ shape: rect, label: "a } b" }\n A-->B',
      "flowchart TD\n A-->B\n classDef c fill:#fff,stroke:rgb(1,2,3)\n style A fill:hsl(1,2%,3%)",
    ];
    sources.push("---\r\ntitle: Pets\r\n---\r\nflowchart TD\r\n A-->B\r\n");
    for (const source of sources)
      expect(
        await draw(source, { mmdcPath: program, mmdcSandbox: false, mermaidEngine: "mmdc" }),
      ).toMatchObject({ engine: "mmdc" });
  });

  it("gives the mmdc browser no network, and drops Chrome's own sandbox only inside the outer one", async () => {
    const dir = scratch("mmdc-offline");
    const program = fake(
      dir,
      "mmdc",
      `const a = process.argv; fs.writeFileSync(dir + "/args", JSON.stringify(a)); fs.writeFileSync(dir + "/puppeteer", fs.readFileSync(a[a.indexOf("-p") + 1])); fs.copyFileSync(dir + "/mmdc.png", a[a.indexOf("-o") + 1]);`,
      blank(100, 80),
    );
    const mine = join(dir, "mine.json");
    writeFileSync(mine, JSON.stringify({ args: ["--lang=en"], executablePath: "/x/chrome" }));
    await draw(FLOW, {
      mmdcPath: program,
      mmdcSandbox: false,
      mmdcBrowserConfig: mine,
      mermaidEngine: "mmdc",
    });
    const plain = JSON.parse(read(dir, "puppeteer"));
    expect(plain.executablePath).toBe("/x/chrome");
    expect(plain.args).toEqual(
      expect.arrayContaining(["--lang=en", "--host-resolver-rules=MAP * ~NOTFOUND"]),
    );
    expect(plain.args).not.toContain("--no-sandbox");
    expect(JSON.parse(read(dir, "args"))[1]).toBe(program);
    expect(browserConfig(mine, true)["args"]).toContain("--no-sandbox");
    // The outer profile denies every socket, so puppeteer must reach Chrome over stdio.
    expect(browserConfig(mine, true)["pipe"]).toBe(true);
    expect(browserConfig(mine, false)["pipe"]).toBeUndefined();
  });

  it("builds a sandbox profile that denies the network and the user's files but not its own folders", () => {
    const profile = sandboxProfile(["/opt/mmdc/node_modules", "/opt/node"], "/work/dir");
    expect(profile).toMatch(/\(deny file-read-data file-write\* .*\(subpath "\/Users"\)/u);
    expect(profile).toContain('(subpath "/System/Volumes/Data")');
    expect(profile).toContain("(deny network*)");
    expect(profile).toContain("(deny appleevent-send)");
    expect(profile).toContain("com.apple.coreservices.launchservicesd");
    expect(profile.indexOf("(allow file-read-data (subpath")).toBeGreaterThan(
      profile.indexOf("(deny file-read-data"),
    );
    expect(profile).toContain('(allow file-read-data file-write* (subpath "/work/dir"))');
    expect(sandboxProfile([], '/we"ird\\dir')).toContain('(subpath "/we\\"ird\\\\dir")');
    expect(sandboxCommand("/p/mmdc", ["-i", "a"], "PROFILE")).toEqual({
      program: "/usr/bin/sandbox-exec",
      args: ["-p", "PROFILE", "/p/mmdc", "-i", "a"],
    });
  });

  it.skipIf(process.platform !== "darwin" || !sandboxSupported())(
    "the profile really stops a process from connecting out, reading user files, running other programs or writing elsewhere",
    async () => {
      const work = scratch("sandbox-real");
      const home = realpathSync(homedir());
      const outside = join(dirname(work), "sandbox-outside");
      const sock = join(dirname(work), "sandbox.sock");
      const probe = join(work, "probe.mjs");
      writeFileSync(
        probe,
        `import net from "node:net"; import fs from "node:fs"; import { execFileSync } from "node:child_process";
const out = {};
const tryIt = (name, fn) => { try { fn(); out[name] = "allowed"; } catch { out[name] = "denied"; } };
tryIt("home", () => fs.readdirSync(${JSON.stringify(home)}));
tryIt("firmlink", () => fs.readdirSync(${JSON.stringify("/System/Volumes/Data" + home)}));
tryIt("work", () => fs.writeFileSync(${JSON.stringify(join(work, "ok"))}, "1"));
tryIt("outside", () => fs.writeFileSync(${JSON.stringify(outside)}, "1"));
tryIt("exec", () => execFileSync("/usr/bin/open", ["-V"], { stdio: "ignore" }));
const done = () => { console.log(JSON.stringify(out)); process.exit(0); };
const unix = net.connect(${JSON.stringify(sock)});
unix.on("connect", () => { out.unix = "allowed"; step(); });
unix.on("error", () => { out.unix = "denied"; step(); });
function step() {
  const s = net.connect(80, "1.1.1.1");
  s.on("connect", () => { out.net = "allowed"; done(); });
  s.on("error", () => { out.net = "denied"; done(); });
  setTimeout(() => { out.net = "timeout"; done(); }, 4000);
}`,
      );
      const listener = net.createServer().listen(sock);
      await once(listener, "listening");
      const node = realpathSync(process.execPath);
      const run = sandboxCommand(
        node,
        [probe],
        sandboxProfile([dirname(dirname(node)), work], work),
      );
      try {
        // As the product starts mmdc: none of the caller's NODE_OPTIONS preloads, which the profile hides.
        const out = execFileSync(run.program, run.args, { encoding: "utf8", env: {} });
        expect(JSON.parse(out.trim())).toEqual({
          home: "denied",
          firmlink: "denied",
          work: "allowed",
          outside: "denied",
          exec: "denied",
          unix: "denied",
          net: "denied",
        });
        expect(existsSync(outside)).toBe(false);
      } finally {
        listener.close();
      }
    },
  );
});
