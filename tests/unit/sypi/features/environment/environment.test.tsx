import { hostname } from "node:os";
import { detectEnvironment } from "@synthryn/sytui";
import { afterEach, describe, expect, it, vi } from "vitest";
import { testConfig } from "../../../../../apps/sypi/src/testing/settings.ts";
import { statusline } from "../../../../../apps/sypi/src/features/statusline/index.tsx";
import { configWith, mountFeature } from "../testing.tsx";
import { hostSegments, isRemote } from "../../../../../apps/sypi/src/features/environment/host.ts";

type Mounted = Awaited<ReturnType<typeof mountFeature>>;
let mounted: Mounted | undefined;
afterEach(async () => {
  await mounted?.view.unmount();
  mounted = undefined;
  vi.unstubAllEnvs();
});

const NONE = ["SSH_TTY", "SSH_CONNECTION", "SSH_CLIENT", "TMUX", "ZELLIJ", "HERDR_ENV", "STY"];
function stub(values: Record<string, string>) {
  for (const name of NONE) vi.stubEnv(name, values[name] ?? "");
}
async function mount(settings: Record<string, Record<string, unknown>> = {}) {
  mounted = await mountFeature(statusline, ["statusline"], {
    settings: { statusline: { right: "host" }, ...settings },
  });
  return mounted;
}

describe("host segment", () => {
  it("is hidden on a plain local terminal", async () => {
    stub({});
    const { view } = await mount();
    expect(view.frame()).not.toContain("ssh");
    expect(view.frame()).not.toContain("tmux");
  });

  it("names this machine and the runtime's from the settings, joined", async () => {
    stub({});
    const { view } = await mount({
      statusline: { right: "host", localHost: "mbp", runtimeHost: "build-host" },
    });
    expect(view.frame()).toContain("mbp+build-host");
  });

  it.each([
    ["short", "m…+b…"],
    ["hidden", ""],
  ])("keeps the account name out of a shared picture: %s", async (machineName, shown) => {
    stub({});
    const { view } = await mount({
      statusline: { right: "host,theme", machineName, localHost: "mbp", runtimeHost: "build-host" },
    });
    expect(view.frame()).not.toContain("mbp");
    expect(view.frame()).not.toContain("build-host");
    expect(view.frame()).toContain(shown);
  });

  it("over SSH survives a narrow bar that drops the theme name", async () => {
    stub({ SSH_TTY: "/dev/pts/3" });
    const narrow = await mountFeature(statusline, ["statusline"], {
      settings: { statusline: { left: "runtime", right: "theme,host", chips: false } },
      columns: hostname().length + 28,
    });
    try {
      expect(narrow.view.frame()).toContain(`ssh ${hostname()}`);
      expect(narrow.view.frame()).not.toContain("Synthryn Dark");
    } finally {
      await narrow.view.unmount();
    }
  });

  it("over SSH in tmux shows the machine name and the multiplexer, and the label is a setting", async () => {
    stub({ SSH_TTY: "/dev/pts/3", TMUX: "/tmp/tmux-1/default,1,0" });
    const { view, config, settle } = await mount();
    expect(view.frame()).toContain(`ssh ${hostname()}`);
    expect(view.frame()).toContain("tmux");
    config.set(
      configWith({ statusline: { right: "host" }, environment: { sshLabel: "remote {host}" } }),
    );
    await settle();
    expect(view.frame()).toContain(`remote ${hostname()}`);
  });

  it("names zellij", async () => {
    stub({ ZELLIJ: "0" });
    const { view } = await mount();
    expect(view.frame()).toContain("zellij");
  });
});

describe("environment facts", () => {
  it("SSH marks the session remote and lists the host segments", () => {
    const env = detectEnvironment({ environment: { SSH_TTY: "/dev/pts/1", TMUX: "x" } });
    expect(isRemote(env)).toBe(true);
    expect(hostSegments(env, "box", "ssh {host}")).toEqual(["ssh box", "tmux"]);
    expect(isRemote(detectEnvironment({ environment: {} }))).toBe(false);
  });
});

const policy = (value: string) =>
  testConfig({ environment: { copyOnSelect: value } }).environment.copyOnSelect;

describe("copy on select setting", () => {
  it("maps auto, on and off to SyTUI's policy", () => {
    expect([policy("auto"), policy("on"), policy("off")]).toEqual(["auto", true, false]);
  });
});
