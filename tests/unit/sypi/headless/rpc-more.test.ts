import { describe, expect, it } from "vitest";
import { ndjson, start } from "./harness.ts";
import { eventually } from "../../../helpers/eventually.ts";

type Frame = Record<string, unknown>;

/** Sends a command and returns its response frame. */
async function ask(session: ReturnType<typeof ndjson>, id: string, message: Frame) {
  session.input.send({ ...message, id });
  return await Promise.race([
    session.next({ type: "response", id }),
    session.next({ type: "error", id }),
  ]);
}

describe("sypi --mode ndjson host commands", () => {
  it("lists the host commands in the ready frame", async () => {
    const session = ndjson(await start());
    const ready = await session.next({ type: "ready" });
    expect(ready["commands"]).toEqual(
      expect.arrayContaining([
        "get_queue",
        "remove_queued_message",
        "get_available_commands",
        "get_subagents",
        "cancel_subagent",
        "set_session_name",
        "get_messages_page",
        "bash",
        "btw",
      ]),
    );
    session.input.end();
    await session.finished;
  }, 30_000);

  it("mirrors the queue, removes a queued message and refuses an unknown one", async () => {
    const session = ndjson(await start());
    await session.next({ type: "ready" });
    session.input.send({ type: "prompt", id: "p", text: "please run it" });
    await session.next({ type: "approval_request" });
    session.input.send({ type: "follow_up", id: "f", text: "second thing" });
    await session.next({ type: "response", id: "f" });
    const rowsOf = () =>
      session.events.filter((e) => e["type"] === "queue_update").at(-1)?.["rows"] as
        | { id: string; text: string; state: string }[]
        | undefined;
    await eventually(() => expect(rowsOf()?.some((row) => row.text === "second thing")).toBe(true));
    const queued = rowsOf()?.find((row) => row.text === "second thing");
    expect(await ask(session, "q", { type: "get_queue" })).toMatchObject({
      rows: expect.arrayContaining([expect.objectContaining({ id: queued?.id })]),
    });
    const removed = await ask(session, "r", {
      type: "remove_queued_message",
      messageId: queued?.id,
    });
    expect(removed).toMatchObject({ type: "response", command: "remove_queued_message" });
    await eventually(() => {
      expect(rowsOf()?.some((row) => row.text === "second thing")).toBe(false);
    });
    expect(await ask(session, "r2", { type: "remove_queued_message" })).toMatchObject({
      type: "error",
    });
    session.input.send({ type: "abort" });
    session.input.end();
    await session.finished;
  }, 60_000);

  it("names the session, pages history, reports children and package commands", async () => {
    const session = ndjson(await start());
    await session.next({ type: "ready" });
    session.input.send({ type: "prompt", text: "hello" });
    await session.next({ type: "done", ok: true, awaitingAsyncWork: false });
    expect(
      await ask(session, "n", { type: "set_session_name", name: "Release notes" }),
    ).toMatchObject({
      name: "Release notes",
    });
    expect(await ask(session, "n2", { type: "set_session_name" })).toMatchObject({ type: "error" });
    const page = await ask(session, "m", { type: "get_messages_page", limit: 5 });
    // The whole saved history, not only what is older than the messages the client already shows.
    expect(page).toMatchObject({
      type: "response",
      next: null,
      messages: [
        { role: "user", text: "hello" },
        { role: "assistant", text: "answer 1" },
      ],
    });
    expect(await ask(session, "s", { type: "get_subagents" })).toMatchObject({ agents: [] });
    expect(await ask(session, "c", { type: "cancel_subagent", agentId: "none" })).toMatchObject({
      type: "error",
    });
    expect(await ask(session, "a", { type: "get_available_commands" })).toMatchObject({
      commands: expect.any(Array),
    });
    expect(await ask(session, "x", { type: "run_plugin_command", name: "nope" })).toMatchObject({
      type: "error",
    });
    session.input.end();
    await session.finished;
  }, 60_000);

  it("runs the user's shell and answers a side question as an event", async () => {
    const runtime = await start();
    const session = ndjson(runtime);
    await session.next({ type: "ready" });
    expect(await ask(session, "b", { type: "bash" })).toMatchObject({ type: "error" });
    const side = await ask(session, "w", { type: "btw", question: "quick one" });
    expect(side).toMatchObject({ type: "response", askId: expect.any(String) });
    await session.next({ type: "btw_answer", askId: side["askId"] });
    session.input.end();
    await session.finished;
  }, 60_000);
});
