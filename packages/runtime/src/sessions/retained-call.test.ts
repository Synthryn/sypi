import { describe, expect, it } from "vitest";
import { pluginToolLabel } from "./retained-call.ts";

describe("a package tool's card label", () => {
  it("names the package and the tool", () => {
    expect(pluginToolLabel("ssh-hosts", "ssh.exec")).toBe("ssh-hosts.ssh.exec");
  });

  it("does not repeat the package when the tool id already starts with it", () => {
    expect(pluginToolLabel("git", "git.status")).toBe("git.status");
    expect(pluginToolLabel("forgejo", "forgejo.pr.list")).toBe("forgejo.pr.list");
  });

  it("keeps a package that only shares a prefix with the tool", () => {
    expect(pluginToolLabel("git", "github.status")).toBe("git.github.status");
  });
});
