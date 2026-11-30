import { execFileSync } from "node:child_process";
import { existsSync, realpathSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  browserConfig,
  sandboxCommand,
  sandboxProfile,
  sandboxSupported,
} from "../mermaid-guard.ts";
import { render } from "../render.ts";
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
      // CSS functions, escapes and imports in style lines
      "flowchart TD\n A-->B\n classDef c background:image-set(red)",
      "flowchart TD\n A-->B\n classDef c background:-webkit-image-set('http://x/y' 1x)",
      "flowchart TD\n A-->B\n classDef c background:u\\72l(http://x/y)",
      "flowchart TD\n A-->B\n style A fill:#fff;background:src(x)",
      "flowchart TD\n A-->B\n linkStyle 0 stroke:red;background:cross-fade(a,b)",
      "flowchart TD\n A-->B\n A-->C; classDef c @import 'http://x'",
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
  });

  it("builds a sandbox profile that denies the network and the user's files but not its own folders", () => {
    const profile = sandboxProfile(["/opt/mmdc/node_modules", "/opt/node"], "/work/dir");
    expect(profile).toContain("(deny network-outbound (remote ip))");
    expect(profile).toContain("(deny network-inbound)");
    expect(profile).toMatch(/\(deny file-read-data file-write\* .*\(subpath "\/Users"\)/u);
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
    "the profile really stops a process from connecting out or reading the user's files",
    async () => {
      const work = scratch("sandbox-real");
      const home = realpathSync(homedir());
      const probe = join(work, "probe.mjs");
      writeFileSync(
        probe,
        `import net from "node:net"; import fs from "node:fs";
const out = {};
try { fs.readdirSync(${JSON.stringify(home)}); out.home = "read"; } catch { out.home = "denied"; }
try { fs.writeFileSync(${JSON.stringify(join(work, "ok"))}, "1"); out.work = "wrote"; } catch { out.work = "denied"; }
const s = net.connect(80, "1.1.1.1");
s.on("connect", () => { out.net = "connected"; console.log(JSON.stringify(out)); process.exit(0); });
s.on("error", () => { out.net = "denied"; console.log(JSON.stringify(out)); process.exit(0); });
setTimeout(() => { out.net = "timeout"; console.log(JSON.stringify(out)); process.exit(0); }, 4000);`,
      );
      const node = realpathSync(process.execPath);
      const run = sandboxCommand(
        node,
        [probe],
        sandboxProfile([dirname(dirname(node)), work], work),
      );
      const out = execFileSync(run.program, run.args, { encoding: "utf8" });
      expect(JSON.parse(out.trim())).toEqual({ home: "denied", work: "wrote", net: "denied" });
    },
  );
});
