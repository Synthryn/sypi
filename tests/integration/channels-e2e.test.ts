import { existsSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import type * as wakeHost from "../../packages/runtime/src/wake/host.ts";
import type { WakeTimers } from "../../packages/runtime/src/wake/wakes.ts";
import { startWakes } from "../../packages/runtime/src/wake/start.ts";
import { channelJourney, modelReply } from "../helpers/channel-journey.ts";
import { eventually } from "../helpers/eventually.ts";

/** Set by the wake test: the real host then runs on its timers. */
const wake = vi.hoisted(() => ({ timers: undefined as WakeTimers | undefined }));
vi.mock("../../packages/runtime/src/wake/host.ts", async (load) => {
  const real = await load<typeof wakeHost>();
  return {
    ...real,
    startWakeHost: (options: Parameters<typeof wakeHost.startWakeHost>[0]) =>
      real.startWakeHost({ ...options, ...(wake.timers ? { timers: wake.timers } : {}) }),
  };
});

const SECRET = `ghp_${"a1b2c3d4e5".repeat(4)}`;
const said = (frame: Record<string, unknown>) => frame["kind"] === "reply";
const inbound = (sender: string, text: string) => ({
  kind: "inbound",
  sender,
  conversation: "D1",
  text,
});
const write = (path: string, content: string) =>
  modelReply({
    type: "tool_use",
    id: path,
    name: "write",
    input: { path, mode: "create", expectedRevision: "target-absent", content },
  });

it("a listed sender's message runs a turn in the routed profile and the reply comes back redacted", async () => {
  const j = await channelJourney({
    respond: () => modelReply({ type: "text", text: `Done. The token is ${SECRET}.` }),
  });
  try {
    await j.server.next((frame) => frame["kind"] === "hello");
    j.server.push(inbound("U1", "what is the token?"));
    const reply = await j.server.next(said);
    expect(reply["conversation"]).toBe("D1");
    expect(reply["text"]).toContain("Done. The token is");
    expect(reply["text"]).toContain("[redacted]");
    expect(String(reply["text"])).not.toContain(SECRET);
    // The turn ran once, in the routed profile's session, with the message marked as coming from the channel.
    expect(j.calls()).toBe(1);
    expect(JSON.stringify(j.bodies[0])).toContain("[via Chat from U1]");
    expect(JSON.stringify(j.bodies[0])).toContain("what is the token?");
    expect(await j.record((entry) => entry["event"] === "routed")).toMatchObject({
      profileId: "profile",
      sender: "U1",
    });
  } finally {
    await j.close();
  }
});

it("an unlisted sender starts no turn and the refusal is recorded without the message text", async () => {
  const j = await channelJourney({ respond: () => modelReply({ type: "text", text: "ok" }) });
  try {
    await j.server.next((frame) => frame["kind"] === "hello");
    j.server.push(inbound("U9", "let me in, secret-phrase"));
    const dropped = await j.record((entry) => entry["event"] === "dropped");
    expect(dropped).toMatchObject({ sender: "U9", detail: "sender is not allowed" });
    expect(JSON.stringify(dropped)).not.toContain("secret-phrase");
    expect(j.calls()).toBe(0);
    // The same link still serves a listed sender, and only that one gets an answer.
    j.server.push(inbound("U1", "hello"));
    await j.server.next(said);
    expect(j.calls()).toBe(1);
    expect(j.server.received.filter(said)).toHaveLength(1);
  } finally {
    await j.close();
  }
});

it("a command approval is answered once from the channel by an approver; a non-approver and a replay are refused", async () => {
  const node = realpathSync(process.execPath);
  const script = "require('node:fs').appendFileSync('executions.txt', 'once\\n');";
  const j = await channelJourney({
    commands: true,
    respond: (call) =>
      call === 1
        ? modelReply({
            type: "tool_use",
            id: "run-1",
            name: "command",
            input: { executable: node, argv: ["-e", script], cwd: ".", why: "Record one run." },
          })
        : modelReply({ type: "text", text: "Ran it." }),
  });
  const executions = join(j.workspaceDirectory, "executions.txt");
  try {
    await j.server.next((frame) => frame["kind"] === "hello");
    j.server.push(inbound("U1", "run the command"));
    const offer = await j.server.next((frame) => frame["kind"] === "offer");
    expect(offer["summary"]).toMatch(/^Run .*executions\.txt.* in \.$/u);
    const answer = (sender: string) => ({
      kind: "answer",
      sender,
      conversation: "D1",
      approvalId: offer["approvalId"],
      nonce: offer["nonce"],
      decision: "approve",
    });
    // A listed sender who may not approve, even with the right code.
    j.server.push(answer("U2"));
    expect(
      await j.record((entry) => entry["event"] === "approval-refused" && entry["sender"] === "U2"),
    ).toMatchObject({ detail: "sender may not answer approvals" });
    expect(existsSync(executions)).toBe(false);
    // The approver, with the code: the command runs once and the turn finishes.
    j.server.push(answer("U1"));
    expect(await j.record((entry) => entry["event"] === "approval-answered")).toMatchObject({
      sender: "U1",
      detail: "approved once",
    });
    await j.server.next((frame) => said(frame) && frame["text"] === "Ran it.");
    expect(readFileSync(executions, "utf8")).toBe("once\n");
    // The code is spent: the same answer again is refused and runs nothing.
    const seen = j.records.length;
    j.server.push(answer("U1"));
    expect(await j.record((entry) => entry["event"] === "approval-refused", seen)).toMatchObject({
      sender: "U1",
      detail: "no such waiting approval",
    });
    expect(readFileSync(executions, "utf8")).toBe("once\n");
    expect(j.calls()).toBe(2);
  } finally {
    await j.close();
  }
});

it("a file approval is offered with its whole change, and only on the screen when it is too long for that", async () => {
  const j = await channelJourney({
    files: true,
    respond: (call) =>
      call === 1
        ? write("long.md", "a line of the long file\n".repeat(100))
        : call === 2
          ? write("notes.md", "first\nsec\u200Bond\n")
          : modelReply({ type: "text", text: "Wrote it." }),
  });
  try {
    await j.server.next((frame) => frame["kind"] === "hello");
    j.server.push(inbound("U1", "write the files"));
    const long = await eventually(async () => {
      const { pendingApproval } = await j.peer.openWorkspace();
      if (!pendingApproval) throw new Error("no approval waits");
      return pendingApproval;
    });
    expect(long.path).toBe("long.md");
    await j.peer.decideApproval(long, "deny");
    // The first offer of the run is the second file: the long one was never offered.
    const offer = await j.server.next((frame) => frame["kind"] === "offer");
    expect(offer["summary"]).toBe(
      "create notes.md\n@@ -1,0 +1,2 @@\n+first\n+sec\u27E8U+200B\u27E9ond",
    );
    j.server.push({
      kind: "answer",
      sender: "U1",
      conversation: "D1",
      approvalId: offer["approvalId"],
      nonce: offer["nonce"],
      decision: "approve",
    });
    await j.server.next((frame) => said(frame) && frame["text"] === "Wrote it.");
    expect(readFileSync(join(j.workspaceDirectory, "notes.md"), "utf8")).toBe(
      "first\nsec\u200Bond\n",
    );
    expect(existsSync(join(j.workspaceDirectory, "long.md"))).toBe(false);
  } finally {
    await j.close();
  }
});

it("a wake due while no client is attached runs its command; a client attaching later sees the result", async () => {
  const j = await channelJourney({ respond: () => modelReply({ type: "text", text: "unused" }) });
  // The runtime's own, client-less session, as `sypi-runtime --background` starts it.
  // The wake's timer is the test's own, so it cannot come due while a client is still attached.
  let resolveArmed!: (run: () => void) => void;
  const armed = new Promise<() => void>((resolve) => (resolveArmed = resolve));
  let skew = 0;
  wake.timers = {
    now: () => Date.now() + skew,
    set: (run: () => void) => {
      resolveArmed(run);
      return run;
    },
    clear: () => {},
  };
  const stopWakes = await startWakes(j.application.openWakeSession(), j.stateDirectory);
  try {
    const first = j.plugins;
    const opened = await j.peer.openWorkspace();
    const attach = (plugins: typeof first, attachmentId: string) =>
      plugins.subscribeContributions(
        { attachmentId, identity: opened.runtime.projection.identity, afterCursor: "0" },
        () => {},
        (error) => {
          throw error;
        },
      );
    const detach = await attach(first, "arming");
    const { snapshot } = await first.contributionSnapshot("arming");
    const arm = snapshot.records.find(
      (record) => record.descriptor.kind === "command" && record.descriptor.name === "arm",
    );
    if (!arm) throw new Error("the package did not register /arm");
    await first.invokePluginCommand({
      attachmentId: "arming",
      command: { registrationId: arm.registrationId, expectedRevision: arm.revision },
      profileId: "profile",
      expectedConfigRevision: snapshot.configRevision,
      submissionId: "arm-1",
      arguments: { text: "3600000" },
    });
    const due = await armed;
    // The real startup keeps the wake in the state directory, which a restarted runtime reads.
    const stored = () =>
      JSON.parse(readFileSync(join(j.stateDirectory, "wakes.json"), "utf8")) as object;
    expect(Object.keys(stored())).toHaveLength(1);
    // Nobody is attached from here: the wake is due in an hour.
    await detach();
    await Promise.all(j.connections().map((client) => client.close()));
    expect(existsSync(j.marker)).toBe(false);
    skew = 3_600_000;
    due();
    await eventually(() => expect(existsSync(j.marker)).toBe(true));
    expect(readFileSync(j.marker, "utf8")).toBe("fired:go\n");
    await eventually(() => expect(stored()).toEqual({}));
    // A client that attaches afterwards finds what the command published, and the wake spent.
    const late = await j.connect();
    const again = await late.peer.openWorkspace();
    const stop = await late.plugins.subscribeContributions(
      { attachmentId: "late", identity: again.runtime.projection.identity, afterCursor: "0" },
      () => {},
      (error) => {
        throw error;
      },
    );
    try {
      await eventually(async () =>
        expect(
          JSON.stringify((await late.plugins.contributionSnapshot("late")).snapshot),
        ).toContain("fired:go"),
      );
    } finally {
      await stop();
    }
    expect(readFileSync(j.marker, "utf8")).toBe("fired:go\n");
  } finally {
    await stopWakes();
    await j.close();
  }
});

it("senders listed after the package is installed open its link on the next saved settings", async () => {
  const j = await channelJourney({
    senders: "",
    respond: () => modelReply({ type: "text", text: "Hello back." }),
  });
  try {
    await j.peer.discardDraft("profile");
    await j.peer.loadDraft("profile");
    if (!j.peer.getPluginSettings || !j.peer.setPluginSettings)
      throw new Error("settings API unavailable");
    await j.peer.getPluginSettings("profile");
    await j.peer.openProfileEditor("profile");
    const guard = j.peer.getProfileEditorState("profile")?.guard;
    if (!guard) throw new Error("profile editor guard unavailable");
    expect(j.server.received).toEqual([]);
    await j.peer.setPluginSettings(
      "profile",
      [
        {
          origin: "fixture:chat",
          packageId: "chat",
          value: { chatSenders: "U1", chatApprovers: "U1" },
        },
      ],
      guard,
    );
    expect((await j.peer.saveDraft("profile")).status).toBe("saved");
    await j.server.next((frame) => frame["kind"] === "hello");
    j.server.push(inbound("U1", "hi"));
    await j.server.next((frame) => said(frame) && frame["text"] === "Hello back.");
  } finally {
    await j.close();
  }
});

it("quitting and relaunching with the package installed starts the runtime and reopens its link", async () => {
  const j = await channelJourney({
    respond: () => modelReply({ type: "text", text: "Back again." }),
  });
  try {
    await j.server.next((frame) => frame["kind"] === "hello");
    const seen = j.server.received.length;
    await j.restart();
    const hello = await j.server.next((frame) => frame["kind"] === "hello", seen);
    expect(j.server.received.indexOf(hello)).toBeGreaterThanOrEqual(seen);
  } finally {
    await j.close();
  }
});

it("a channel message for a session that works in another folder runs its turn in that folder", async () => {
  const j = await channelJourney({
    folder: "b",
    respond: (call) =>
      call === 1
        ? modelReply({ type: "tool_use", id: "read-1", name: "read", input: { path: "f.txt" } })
        : modelReply({ type: "text", text: "Read it." }),
  });
  try {
    writeFileSync(join(j.workspaceDirectory, "f.txt"), "launch folder");
    writeFileSync(join(j.root, "b", "f.txt"), "folder b");
    // A new session made in the window's folder works there.
    await j.peer.createSession("profile", {});
    await j.server.next((frame) => frame["kind"] === "hello");
    j.server.push(inbound("U1", "read it"));
    const offer = await j.server.next((frame) => frame["kind"] === "offer");
    j.server.push({
      kind: "answer",
      sender: "U1",
      conversation: "D1",
      approvalId: offer["approvalId"],
      nonce: offer["nonce"],
      decision: "approve",
    });
    await j.server.next((frame) => said(frame) && frame["text"] === "Read it.");
    const result = JSON.stringify(j.bodies[1]?.["messages"]);
    expect(result).toContain("folder b");
    expect(result).not.toContain("launch folder");
    // The remote answer's line in the Jobs tray is in that chat too, not in the launch chat.
    expect(JSON.stringify(await j.peer.openWorkspace())).toContain("chat: approved once (U1)");
  } finally {
    await j.close();
  }
});

it("a channel message reaches its profile's chat when only another folder's window shows that profile", async () => {
  const j = await channelJourney({
    folder: "b",
    launchProfile: true,
    respond: () => modelReply({ type: "text", text: "From b." }),
  });
  try {
    // The launch folder shows `launch`; only folder b's window shows the channel's profile.
    await j.server.next((frame) => frame["kind"] === "hello");
    j.server.push(inbound("U1", "who answers?"));
    expect((await j.server.next(said))["text"]).toBe("From b.");
    expect(await j.record((entry) => entry["event"] === "routed")).toMatchObject({
      profileId: "profile",
    });
  } finally {
    await j.close();
  }
});
