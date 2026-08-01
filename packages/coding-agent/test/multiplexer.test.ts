import { describe, expect, it } from "vitest";
import { activeMultiplexer, detectMultiplexers } from "../../../core/multiplexer.ts";

describe("core/multiplexer", () => {
  it("detects nothing in an empty environment", () => {
    expect(detectMultiplexers({})).toEqual([]);
    expect(activeMultiplexer({})).toBeUndefined();
  });

  it("treats empty-string markers as absent", () => {
    expect(detectMultiplexers({ TMUX: "", HERDR_ENV: "", CMUX_WORKSPACE_ID: "" })).toEqual([]);
  });

  it("detects tmux with socket control and pane id", () => {
    const found = activeMultiplexer({
      TMUX: "/tmp/tmux-501/default,3907,0",
      TMUX_PANE: "%5",
    });
    expect(found).toEqual({
      id: "tmux",
      paneId: "%5",
      control: { kind: "socket", socketPath: "/tmp/tmux-501/default", client: "tmux" },
    });
  });

  it("parses a tmux socket path that itself contains commas", () => {
    const found = activeMultiplexer({ TMUX: "/tmp/odd,dir/default,10,$2" });
    expect(found?.control).toEqual({
      kind: "socket",
      socketPath: "/tmp/odd,dir/default",
      client: "tmux",
    });
    expect(found?.paneId).toBeUndefined();
  });

  it("still detects tmux when $TMUX is malformed, without a socket", () => {
    const found = activeMultiplexer({ TMUX: "mangled" });
    expect(found?.id).toBe("tmux");
    expect(found?.control).toEqual({ kind: "none" });
  });

  it("detects herdr from its pane environment with socket control", () => {
    const found = activeMultiplexer({
      HERDR_ENV: "1",
      HERDR_SOCKET_PATH: "/home/me/.config/herdr/herdr.sock",
      HERDR_PANE_ID: "w1:p2",
      HERDR_BIN_PATH: "/opt/herdr/bin/herdr",
    });
    expect(found).toEqual({
      id: "herdr",
      paneId: "w1:p2",
      control: {
        kind: "socket",
        socketPath: "/home/me/.config/herdr/herdr.sock",
        client: "/opt/herdr/bin/herdr",
      },
    });
  });

  it("detects herdr from the socket path alone and defaults the client", () => {
    const found = activeMultiplexer({ HERDR_SOCKET_PATH: "/x/herdr.sock" });
    expect(found?.id).toBe("herdr");
    expect(found?.control).toEqual({
      kind: "socket",
      socketPath: "/x/herdr.sock",
      client: "herdr",
    });
  });

  it("detects herdr without a socket path, offering no control", () => {
    const found = activeMultiplexer({ HERDR_ENV: "1" });
    expect(found?.id).toBe("herdr");
    expect(found?.control).toEqual({ kind: "none" });
  });

  it("detects cmux by its workspace id, offering no control", () => {
    const found = activeMultiplexer({ CMUX_WORKSPACE_ID: "workspace" });
    expect(found).toEqual({ id: "cmux", control: { kind: "none" } });
  });

  it("reports every multiplexer present and drives the richest one", () => {
    const env = {
      HERDR_ENV: "1",
      HERDR_SOCKET_PATH: "/x/herdr.sock",
      TMUX: "/tmp/tmux-501/default,3907,0",
      CMUX_WORKSPACE_ID: "workspace",
    };
    expect(detectMultiplexers(env).map((m) => m.id)).toEqual(["herdr", "tmux", "cmux"]);
    expect(activeMultiplexer(env)?.id).toBe("herdr");
  });
});
