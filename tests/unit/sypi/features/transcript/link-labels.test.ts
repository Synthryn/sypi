import { describe, expect, it } from "vitest";
import { showLinkUrls } from "../../../../../apps/sypi/src/features/transcript/chat-look.ts";
import { configWith } from "../testing.tsx";

const chat = (values: Record<string, unknown>) => configWith({ chat: values }).chat;

const link = (label: string, to = "https://evil.test/x") => `[${label}](${to})`;

describe("a link label that names a host", () => {
  const shown = (text: string) => showLinkUrls(text, chat({}), true);

  it.each([
    "bank.com.",
    '"bank.com"',
    "[bank.com]",
    "bank&#46;com",
    "bank\u200b.com",
    "bank\uff0ecom",
    "https://bank.md",
    "**ban**k.com",
    "bank`.`com",
    "_bank_.com",
    "Sign in at\nbank.com",
    "allegro.pl",
    "sbi.co.in",
    "www.sbi.co.in",
    "visit.rs",
    "bit.am",
    "x.cc",
    "onet.pl",
    "flipkart.in",
    "bash.sh",
    "example.md",
    "google.com/search",
    "paypal.com",
    "github.com",
    "my-bank.co.uk",
    "news.ycombinator.com",
  ])("adds the real address to %j", (label) => {
    expect(shown(link(label))).toBe(`${link(label)} (https://evil.test/x)`);
  });

  it.each([
    "README.md",
    "Node.js",
    "Vue.js",
    "index.ts",
    "chat-look.test.ts",
    "main.go:12",
    "app.rb",
    "Program.cs",
    "Main.kt",
    "Lib.hs",
    "data.db",
    "backup.tar.gz",
    "mix.ex",
    "init.el",
    "package.json",
    "config.toml",
    "index.vue",
    "style.css",
    "std::fs.read_to_string",
    "See this.",
    "e.g. the docs",
    "version 2.0",
    "the docs",
  ])("leaves %j alone", (label) => {
    const to = `https://docs.dev/${label === "README.md" ? "blob/main/README.md" : "x"}`;
    expect(shown(link(label, to))).toBe(link(label, to));
  });

  it.each([
    ["main.tf", "/blob/main/infra/main.tf"],
    ["main.rs:12", "/blob/main/src/main.rs#L12"],
    ["setup.py", "/raw/setup.py?plain=1"],
    ["lib.la", "/lib.la"],
    ["configure.in", "/configure.in"],
    ["Makefile.am", "/Makefile.am"],
    ["install.sh", "/install.sh"],
    ["script.pl", "/script.pl"],
    ["__init__.py", "/pkg/__init__.py"],
    ["release.zip", "/v1/release.zip"],
    ["README.md#usage", "/README.md#usage"],
    ["the README.md file", "/README.md"],
  ])("leaves the file %j alone where the link ends in it", (label, path) => {
    const to = `https://github.com/a/b${path}`;
    expect(shown(link(label, to))).toBe(link(label, to));
  });

  it.each([
    ["a line break", "[bank\n.com](https://evil.test/x)"],
    ["a blank before the address", "[bank.com]( https://evil.test/x )"],
    ["a title in parentheses", "[bank.com](https://evil.test/x (Bank))"],
    ["an entity in the scheme", "[bank.com](https&#58;//evil.test/x)"],
    ["no scheme", "[bank.com](//evil.test/x)"],
    ["a definition on the next line", "[bank.com]\n\n[bank.com]:\n  https://evil.test/x"],
  ])("adds the real address past %s", (_name, text) => {
    expect(shown(text)).toContain("(https://evil.test/x)");
  });

  it("keeps the parentheses of an address together", () => {
    const text = "[the article](https://en.wikipedia.org/wiki/A_(b))";
    expect(showLinkUrls(text, chat({}), false)).toBe(
      `${text} (https://en.wikipedia.org/wiki/A_(b))`,
    );
  });
});
