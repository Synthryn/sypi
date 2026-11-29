import { chmodSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { configuration } from "../src/config.ts";
import { detect, installed, locate, topLevel } from "../src/detect.ts";
import { cleanup, FILES, folder } from "./helpers.ts";

afterEach(cleanup);
const config = configuration(null);

it("finds each provider's project from its files", () => {
  const root = folder({ ...FILES.vercel, ...FILES.netlify, ...FILES.fly, ...FILES.cloudflare });
  expect(
    detect(root, config).map(({ provider, id, name, team, found }) => ({
      provider,
      id,
      name,
      team,
      found,
    })),
  ).toEqual([
    {
      provider: "vercel",
      id: "prj_123",
      name: "web",
      team: "team_9",
      found: ".vercel/project.json",
    },
    {
      provider: "netlify",
      id: "site-1",
      name: expect.any(String),
      team: "",
      found: ".netlify/state.json",
    },
    { provider: "fly", id: "", name: "api", team: "", found: "fly.toml" },
    { provider: "cloudflare", id: "", name: "docs", team: "", found: "wrangler.toml" },
  ]);
});

it("a vercel.json alone names the project by its folder; netlify.toml alone leaves the site id open", () => {
  const root = folder({ "vercel.json": "{}", "netlify.toml": "" });
  const found = detect(root, config);
  expect(found.map((p) => [p.provider, p.id, p.found])).toEqual([
    ["vercel", "", "vercel.json"],
    ["netlify", "", "netlify.toml"],
  ]);
});

it("a wrangler.toml without pages_build_output_dir is a Worker, not Pages; fly.toml tables are not read as the app", () => {
  const root = folder({
    "wrangler.toml": 'name = "worker"\n',
    "fly.toml": '[env]\napp = "inner"\n',
  });
  expect(detect(root, config)).toEqual([]);
  expect(topLevel('app = "x"\n[a]\napp = "y"', "app")).toBe("x");
  expect(topLevel("app = 'single'", "app")).toBe("single");
});

it("settings add projects and override what the files found", () => {
  const root = folder(FILES.fly);
  const named = configuration({
    projects: [
      { provider: "fly", name: "api", team: "org" },
      { provider: "netlify", name: "site", id: "abc" },
    ],
  });
  expect(detect(root, named).map((p) => [p.provider, p.name, p.id, p.team, p.found])).toEqual([
    ["fly", "api", "", "org", "settings"],
    ["netlify", "site", "abc", "", "settings"],
  ]);
});

it("ignores a linked file and an oversized one", () => {
  const outside = folder({ "fly.toml": 'app = "elsewhere"\n' });
  const root = folder();
  symlinkSync(join(outside, "fly.toml"), join(root, "fly.toml"));
  writeFileSync(
    join(root, "wrangler.toml"),
    `name = "x"\npages_build_output_dir = "d"\n${"#".repeat(300_000)}`,
  );
  expect(detect(root, config)).toEqual([]);
});

it("reports which CLIs are installed without running them", () => {
  const bin = folder({ vercel: "#!/bin/sh\n", fly: "#!/bin/sh\n" });
  chmodSync(join(bin, "vercel"), 0o755);
  chmodSync(join(bin, "fly"), 0o755);
  const was = process.env["PATH"];
  process.env["PATH"] = bin;
  try {
    expect(locate("vercel")).toBe(join(bin, "vercel"));
    expect(installed(config)).toMatchObject({ vercel: true, fly: true });
    expect(installed(configuration({ flyCommand: join(bin, "missing") }))).toMatchObject({
      fly: false,
    });
  } finally {
    process.env["PATH"] = was;
  }
});
