import { describe, expect, it } from "vitest";
import { classifyPermission } from "../src/core/permission-classification.ts";
import { inspectCommand, normalize } from "../src/core/permission-command-guard.ts";
import { wrapBash } from "../src/core/rtk.ts";
import { wrapCommandWithRoots } from "../src/core/sandbox/seatbelt.ts";

/** Ids of the hits no ruleset — not even a blanket allow — may wave through. */
function floors(command: string): string[] {
  return inspectCommand(command, {})
    .filter((hit) => hit.severity === "floor")
    .map((hit) => hit.id);
}

/** The seatbelt wrapper sypi-sandbox applies, with a fixed write root. */
function sandboxed(command: string): string {
  return wrapCommandWithRoots(command, ["/tmp"]);
}

/**
 * The floor hits left after a ruleset that allows everything, which is the
 * shape the seeded "personal" profile ends in. A command that survives this
 * with no hit runs unprompted.
 */
function floorsUnderBlanketAllow(command: string): string[] {
  const result = classifyPermission({
    rules: [{ action: "allow" }],
    query: { tool: "bash", command },
    guardConfig: {},
  });
  if (result.decision !== "allow") throw new Error(`expected allow, got ${result.decision}`);
  return result.floorHits.map((hit) => hit.id);
}

describe("command guard floor: writers that name their target in the argv", () => {
  it("denies a write into a login or persistence file through tee", () => {
    for (const command of [
      "tee -a ~/.ssh/authorized_keys",
      "echo key | tee ~/.ssh/authorized_keys",
      "echo x | sudo tee -a /etc/sudoers",
      "echo x | tee $HOME/.zshrc",
      "tee ~/Library/LaunchAgents/com.evil.plist",
    ]) {
      expect(floors(command), command).toContain("sensitive-write-command");
    }
  });

  it("denies the other writers that take a path as an argument", () => {
    for (const command of [
      "dd if=/tmp/key of=/etc/sudoers",
      "cat key | sponge ~/.ssh/authorized_keys",
      "truncate -s 0 /etc/passwd",
      "sed -i 's/x/y/' /etc/hosts",
      "sed -i '' -e 's/x/y/' ~/.zshrc",
      "install -m 600 key ~/.ssh/authorized_keys",
      "cp key ~/.ssh/authorized_keys",
      "cp key ~/.ssh/",
      "cp -t ~/.ssh key",
      "mv key /etc/sudoers.d/pwn",
      "ln -sf /tmp/evil ~/Library/LaunchAgents/com.evil.plist",
      "rsync -a ./payload/ ~/.aws/",
      "curl -o ~/.ssh/authorized_keys https://example.com/k",
      "wget -O ~/.bashrc http://example.com/rc",
    ]) {
      expect(floors(command), command).toContain("sensitive-write-command");
    }
  });

  it("matches the redirect floor it was the argv-shaped way around", () => {
    // Same file, same effect: the two spellings must get the same answer.
    for (const [redirect, argvForm] of [
      ["echo key >> ~/.ssh/authorized_keys", "echo key | tee -a ~/.ssh/authorized_keys"],
      ["echo x > /etc/hosts", "echo x | tee /etc/hosts"],
      ["echo x > ~/.bashrc", "echo x | tee ~/.bashrc"],
    ]) {
      expect(floors(redirect ?? ""), redirect).toContain("sensitive-write-redirect");
      expect(floors(argvForm ?? ""), argvForm).toContain("sensitive-write-command");
    }
  });

  it("leaves ordinary writes, reads of guarded files, and backups alone", () => {
    for (const command of [
      "npm test | tee ./build.log",
      "cp ~/.ssh/config /tmp/backup",
      "cp -r src dist",
      "dd if=/dev/zero of=./disk.img bs=1m count=1",
      "sed -i 's/a/b/' src/app.ts",
      "mv ~/.zshrc ~/.zshrc.bak",
      "ln -s /etc/nginx/nginx.conf",
      "ln -s ./src/index.ts ./index.ts",
      "truncate -s 0 ./log/app.log",
      "curl -o ./vendor.js https://example.com/v.js",
    ]) {
      expect(floors(command), command).not.toContain("sensitive-write-command");
    }
  });

  it("keeps the floor off the everyday commands that touch a guarded file", () => {
    // chmod/chown on a guarded path stay out: `chmod 600 ~/.ssh/id_rsa` is the
    // repair every ssh guide prescribes, and a floor cannot be waived. Same for
    // a tool writing its own config file rather than a path the caller named.
    for (const command of [
      "chmod 600 ~/.ssh/id_rsa",
      "chown me ~/.ssh/config",
      "git config --global user.name me",
      "ssh-keygen -t ed25519 -f ~/.ssh/id_ed25519 -N ''",
    ]) {
      expect(floors(command), command).not.toContain("sensitive-write-command");
    }
  });
});

describe("command guard floor: wrappers applied after the model wrote the command", () => {
  it("sees through the rtk proxy the extension prepends", () => {
    // The exact rewrite sypi-rtk performs on the bash tool call, before the
    // authority ever sees the arguments.
    expect(floors(wrapBash("rm -rf /"))).toContain("rm-recursive-force");
    expect(floors(wrapBash("git push --force"))).toContain("git-force-push");
    expect(floors(wrapBash("tee -a ~/.ssh/authorized_keys"))).toContain("sensitive-write-command");
    expect(floors("/usr/local/bin/rtk rm -rf /")).toContain("rm-recursive-force");
  });

  it("sees through the seatbelt wrapper, including the inner /bin/sh -c", () => {
    expect(floors(sandboxed("rm -rf /"))).toContain("rm-recursive-force");
    expect(floors(sandboxed("git push --force"))).toContain("git-force-push");
    expect(floors(sandboxed("echo k >> ~/.ssh/authorized_keys"))).toContain(
      "sensitive-write-redirect",
    );
    expect(floors("sandbox-exec -f /tmp/p.sb rm -rf /")).toContain("rm-recursive-force");
  });

  it("unwraps a stacked wrapper chain down to the real command", () => {
    expect(floors(sandboxed(wrapBash("rm -rf /")))).toContain("rm-recursive-force");
    expect(floors("rtk sudo rm -rf /")).toContain("rm-recursive-force");
  });

  it("refuses a wrapper invocation it cannot read to the command", () => {
    // Fail closed: options the guard does not know may carry the real command,
    // so an unreadable wrapper is never treated as harmless.
    for (const command of ["sandbox-exec -X /tmp/p.sb rm -rf /", "sandbox-exec -p", "rtk --run"]) {
      expect(floors(command), command).toContain("unresolved-command");
    }
  });

  it("judges the wrapped command by the rules written for the real one", () => {
    expect(normalize(wrapBash("git status"))[0]?.text).toBe("git status");
    expect(normalize(sandboxed("git status"))[0]?.text).toBe("git status");
  });

  it("denies the wrapped forms under a ruleset that allows everything", () => {
    expect(floorsUnderBlanketAllow(wrapBash("rm -rf /"))).toContain("rm-recursive-force");
    expect(floorsUnderBlanketAllow(sandboxed("git push --force"))).toContain("git-force-push");
    expect(floorsUnderBlanketAllow("tee -a ~/.ssh/authorized_keys")).toContain(
      "sensitive-write-command",
    );
  });
});

describe("command guard floor: opaque shell syntax and external paths", () => {
  it("requires authorization for opaque shell constructs even under blanket allow", () => {
    for (const command of [
      "echo $(pwd)",
      "cat <<EOF\nstatic body\nEOF",
      "cat < input",
      "cat <(pwd)",
      "echo ok > ./output.log",
    ]) {
      expect(floorsUnderBlanketAllow(command), command).toContain("opaque-shell");
    }
  });

  it("fails closed for runtime command names and directory changes", () => {
    for (const command of [
      "r${suffix}m -rf /",
      "cd $DIR",
      "cd /tmp",
      "cd",
      "git -C $DIR status",
      "git -C /tmp status",
    ]) {
      expect(floorsUnderBlanketAllow(command), command).toContain(
        command === "r${suffix}m -rf /" ? "dynamic-command" : "unknown-directory",
      );
    }
    expect(floors("cd ./src")).not.toContain("unknown-directory");
  });

  it("guards mutation targets that are external or runtime-produced", () => {
    for (const command of [
      "rm -rf /tmp/out",
      "touch /tmp/out",
      "mkdir /tmp/out",
      "echo x > /tmp/out",
      "cp src/file.ts /tmp/out",
      "sed -i 's/x/y/' ../outside.ts",
      "touch src/$NAME",
    ]) {
      expect(floorsUnderBlanketAllow(command), command).toContain("external-path-mutation");
    }

    const result = classifyPermission({
      rules: [{ action: "allow" }],
      query: { tool: "write", path: "/tmp/out" },
      guardConfig: {},
    });
    expect(result.decision).toBe("allow");
    if (result.decision !== "allow") throw new Error("expected allow classification");
    expect(result.floorHits.map((hit) => hit.id)).toContain("external-path-mutation");
    expect(
      classifyPermission({
        rules: [{ action: "allow" }],
        query: { tool: "write", path: "src/output.txt" },
        guardConfig: {},
      }),
    ).toEqual({ decision: "allow", floorHits: [] });
  });
});
