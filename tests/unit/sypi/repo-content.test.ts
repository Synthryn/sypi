/** What a cloned repository, or text taken from outside, must not be able to do. */
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { DRIVERS } from "../../../apps/sypi/src/features/multiplexers/drivers.ts";
import { droppedImagePaths } from "../../../apps/sypi/src/features/images/media.ts";
import { realSources } from "../../../apps/sypi/src/features/statusline/sources.ts";
import { openerCommand } from "../../../apps/sypi/src/open-external.ts";
import { showLinkUrls } from "../../../apps/sypi/src/features/transcript/chat-look.ts";
import { testConfig } from "../../../apps/sypi/src/testing/settings.ts";
import { relativeParts } from "../../../packages/runtime/src/tools/managed-files/identity.ts";

const made: string[] = [];
const temp = (): string => {
  const folder = mkdtempSync(join(tmpdir(), "sypi-repo-content-"));
  made.push(folder);
  return folder;
};
afterEach(() => {
  for (const folder of made.splice(0)) rmSync(folder, { recursive: true, force: true });
});

describe("a repository whose git settings name programs", () => {
  it("runs none of them for the status line", async () => {
    const repo = temp();
    const marker = join(temp(), "ran");
    const program = join(temp(), "program.sh");
    writeFileSync(program, `#!/bin/sh\necho "$0 $*" >> '${marker}'\ncat >/dev/null\n`, {
      mode: 0o755,
    });
    const git = (...args: string[]) =>
      execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: repo });
    git("init", "-q");
    writeFileSync(join(repo, ".gitattributes"), "* filter=evil diff=evil\n");
    writeFileSync(join(repo, "file"), "one\n");
    git("add", "-A");
    git("commit", "-qm", "first");
    for (const [key, value] of [
      ["core.fsmonitor", program],
      ["core.pager", program],
      ["diff.external", program],
      ["diff.evil.textconv", program],
      ["filter.evil.clean", program],
    ])
      git("config", key ?? "", value ?? "");
    writeFileSync(join(repo, "file"), "two\n");

    await realSources.git(repo);

    expect(existsSync(marker)).toBe(false);
  });
});

describe("text from outside", () => {
  it("opens an address on Windows as one argument, with no shell to read its &", () => {
    const url = "https://docs.example/?a=1&calc.exe";
    const [program, args] = openerCommand(url, "win32");

    expect(program).toMatch(/^[A-Z]:\\.*[\\/]rundll32\.exe$/iu);
    expect(args).toEqual(["url.dll,FileProtocolHandler", url]);
  });

  it("reaches tmux as written, not as a format or a second command", async () => {
    const calls: (readonly string[])[] = [];
    const ctx = {
      bin: "tmux",
      env: {},
      run: (_file: string, args: readonly string[]) => {
        calls.push(args);
        return Promise.resolve("");
      },
    };
    await DRIVERS.tmux.title(ctx, "a#(touch /tmp/x);", "tab");
    const carrying = calls.filter((args) => args.some((arg) => arg.includes("touch")));
    expect(carrying).toEqual([["rename-window", "--", "a##(touch /tmp/x)\\;"]]);
  });

  it("is refused as a tool path when it could forge lines of an approval", () => {
    for (const path of ["a\nApproved.txt", "a\u001b[2K", "a\u2028b"])
      expect(() => relativeParts(path, "path")).toThrow(/control characters or line breaks/u);
    expect(relativeParts("dir/plain name.txt", "path")).toEqual(["dir", "plain name.txt"]);
  });

  it("shows where a link really goes when its label names another host", () => {
    const chat = testConfig({}).chat;
    expect(showLinkUrls("[github.com](https://evil.example/x)", chat, true)).toContain(
      "(https://evil.example/x)",
    );
    expect(showLinkUrls("https://xn--pple-43d.com/", chat, true)).toContain("mixed scripts");
    expect(showLinkUrls("[docs](https://a.dev/x)", chat, true)).toBe("[docs](https://a.dev/x)");
  });

  it("does not turn another host's path into a dropped file", () => {
    const images = new Set(["png"]);
    expect(droppedImagePaths("//host/share/a.png", images)).toBeUndefined();
    expect(droppedImagePaths("file://host/share/a.png", images)).toBeUndefined();
    expect(droppedImagePaths("/tmp/a.png", images)).toEqual(["/tmp/a.png"]);
  });
});

describe("the versions segment", () => {
  it("reads the workspace's Rust pin instead of running rustc there", async () => {
    const workspace = temp();
    mkdirSync(join(workspace, "src"));
    writeFileSync(join(workspace, "Cargo.toml"), "");
    writeFileSync(join(workspace, "rust-toolchain.toml"), '[toolchain]\nchannel = "1.2.3"\n');
    expect(await realSources.versions(workspace, true)).toEqual({ rust: "1.2.3" });
  });
});
