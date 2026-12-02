import { managedFixture } from "../../../../tests/helpers/plugin-management-fixture.ts";
import { expect, it } from "vitest";

it("a package that is starting after install or enable is never reported as failed", async () => {
  await managedFixture(async ({ management, profiles, artifactPath, sha256, replacement }) => {
    profiles[0]?.packages.push({ origin: "fixture", packageId: "second", enabled: true });
    await management.approve(
      "user",
      (await management.review("user", artifactPath, sha256)).reviewId,
    );
    const seen: string[] = [];
    const run = { polling: true };
    let phase = "start";
    const poll = (async () => {
      while (run.polling) {
        for (const item of management.list().packages)
          if (item.enabled && item.state !== "active")
            seen.push(
              `${phase} ${item.binding.manifest.identity.id}:${item.state}:${item.remaining.join(";")}`,
            );
        await new Promise((r) => setImmediate(r));
      }
    })();
    phase = "install";
    const second = replacement("second");
    await management.approve(
      "user",
      (await management.review("user", second.artifactPath, second.sha256)).reviewId,
    );
    phase = "disable";
    await management.setEnabled("fixture", "second", "project", false);
    phase = "enable";
    await management.setEnabled("fixture", "second", "project", true);
    phase = "done";
    run.polling = false;
    await poll;
    expect(seen).toEqual([]);
  });
}, 60000);

it("an enabled declarative package has no host and still reports active", async () => {
  await managedFixture(async ({ management, profiles, replacement }) => {
    profiles[0]?.packages.push({ origin: "fixture", packageId: "plain", enabled: true });
    const plain = replacement("plain", undefined, undefined, {
      entry: { kind: "declarative" },
      runtimes: [],
      commands: [],
      tools: [],
      hooks: [],
    } as never);
    await management.approve(
      "user",
      (await management.review("user", plain.artifactPath, plain.sha256)).reviewId,
    );
    expect(
      management.list().packages.find((item) => item.binding.manifest.identity.id === "plain"),
    ).toMatchObject({ enabled: true, state: "active", remaining: [] });
  });
}, 60000);
