import assert from "node:assert/strict";
import { setTimeout as sleep } from "node:timers/promises";
import { describe, it } from "node:test";
import { alive, fixture, runtimesOf, until } from "./client-pty.mjs";

// The runtime leaves after its last client detaches: 5 s detach grace, then the 30 s idle timeout.
const RUNTIME_IDLE_EXIT_MS = 35_000;

void describe("client closing signals", { concurrency: true }, () => {
  void it("a lost terminal closes the client without further input, restores the screen, and the runtime it started leaves", async (t) => {
    const { stateDirectory, launch } = fixture(t);
    const client = await launch();
    const [runtime] = runtimesOf(stateDirectory);
    const drawn = client.output().length;
    process.kill(client.pid, "SIGHUP");
    // Hangs here if the client outlives SIGHUP.
    await until(() => !alive(client.pid));
    assert.ok(
      client.output().slice(drawn).includes("\u001b[?1049l"),
      "the alternate screen was not left",
    );
    // Hangs here if the runtime keeps running with no client attached.
    await until(() => !alive(runtime));
  });

  void it("a signal between two interfaces ends the client instead of starting the second", async (t) => {
    const { launch } = fixture(t);
    const client = await launch("onboarding.done=true");
    const typed = client.output().length;
    client.type("/ui inline");
    await until(() => client.output().slice(typed).includes("inline"));
    const left = client.printed("\u001b[?1049l");
    client.type("\r");
    const switched = await left;
    process.kill(client.pid, "SIGTERM");
    await until(() => !alive(client.pid));
    assert.ok(
      !client.output().slice(switched).includes("Message SyPi"),
      "the inline interface was still drawn",
    );
  });

  void it("the runtime stays while another client is still attached", async (t) => {
    const { stateDirectory, launch } = fixture(t);
    const first = await launch();
    const second = await launch();
    const runtimes = runtimesOf(stateDirectory);
    assert.equal(runtimes.length, 1, "the second client started its own runtime");
    process.kill(first.pid, "SIGTERM");
    // Hangs here if the client outlives SIGTERM.
    await until(() => !alive(first.pid));
    // test-lint-allow no-real-sleep: the real runtime's idle-exit window has to pass to show it stayed
    await sleep(RUNTIME_IDLE_EXIT_MS + 5_000);
    assert.ok(alive(runtimes[0]), "the runtime left while a client was attached");
    assert.ok(alive(second.pid), "the other client closed");
  });
});
