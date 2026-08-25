import { describe, expect, it } from "vitest";
import {
  runBuiltinReview,
  type BuiltinReviewHost,
} from "../src/modes/interactive/builtin-review.ts";
import type { CommandRunner } from "../src/core/checkpoint-review.ts";
import type { OverlayFactory, OverlayHost } from "../src/core/tui/overlay.ts";
import type { AgentSession } from "../src/core/agent-session.ts";

/** A host whose overlay is never mounted by these fast-path tests. */
const noopOverlay: OverlayHost = {
  custom: <T>(_factory: OverlayFactory<T>): Promise<T> => {
    throw new Error("noop overlay must not be mounted");
  },
};

function host(
  overrides: Partial<BuiltinReviewHost> & {
    git: (args: readonly string[]) => { stdout: string; stderr: string; code: number };
    sent: unknown[];
  },
): BuiltinReviewHost {
  const git: CommandRunner = async (command, args) => {
    if (command !== "git") return { stdout: "", stderr: "", code: 1 };
    return overrides.git(args);
  };
  const notify = overrides.notify ?? ((): void => {});
  return {
    cwd: "/repo",
    session: {
      sendCustomMessage: async (message: unknown): Promise<void> => {
        overrides.sent.push(message);
      },
    } as unknown as AgentSession,
    hasUI: true,
    mode: "tui",
    overlay: noopOverlay,
    atlassianActive: false,
    notify,
    run: git,
  };
}

describe("builtin /review fallback", () => {
  it("rejects non-repository cwds", async () => {
    const sent: unknown[] = [];
    const messages: string[] = [];
    const h = host({
      git: () => ({ stdout: "", stderr: "", code: 1 }),
      sent,
      notify: (message) => messages.push(message),
    });
    await runBuiltinReview(h, "");
    expect(messages.at(-1)).toContain("not a git repository");
    expect(sent).toEqual([]);
  });

  it("files the model review for an explicit base against compare", async () => {
    const sent: unknown[] = [];
    const messages: string[] = [];
    const h = host({
      git: (args) => {
        const joined = args.join(" ");
        if (joined.includes("is-inside-work-tree")) return { stdout: "true", stderr: "", code: 0 };
        if (joined.includes("rev-parse --verify")) return { stdout: "", stderr: "", code: 0 };
        if (joined.includes("diff"))
          return { stdout: "diff --git a/a.ts b/a.ts\n+new\n", stderr: "", code: 0 };
        return { stdout: "", stderr: "", code: 1 };
      },
      sent,
      notify: (message) => messages.push(message),
    });
    const ok = await runBuiltinReview(h, "main against feature");
    expect(ok).toBe(true);
    expect(sent).toHaveLength(1);
    const message = sent[0] as { customType: string; display: boolean };
    expect(message.customType).toBe("sypi.review");
    expect(message.display).toBe(false);
    expect(messages.at(-1)).toContain("reviewing main...feature");
  });

  it("notifies on an empty diff instead of sending a review", async () => {
    const sent: unknown[] = [];
    const messages: string[] = [];
    const h = host({
      git: (args) => {
        const joined = args.join(" ");
        if (joined.includes("is-inside-work-tree")) return { stdout: "true", stderr: "", code: 0 };
        if (joined.includes("rev-parse --verify")) return { stdout: "", stderr: "", code: 0 };
        if (joined.includes("diff")) return { stdout: "", stderr: "", code: 0 };
        return { stdout: "", stderr: "", code: 1 };
      },
      sent,
      notify: (message) => messages.push(message),
    });
    await runBuiltinReview(h, "main against feature");
    expect(sent).toEqual([]);
    expect(messages.at(-1)).toContain("no differences");
  });

  it("refuses a ticket without the atlassian tool", async () => {
    const sent: unknown[] = [];
    const messages: string[] = [];
    const h = host({
      git: (args) => {
        const joined = args.join(" ");
        if (joined.includes("is-inside-work-tree")) return { stdout: "true", stderr: "", code: 0 };
        return { stdout: "", stderr: "", code: 1 };
      },
      sent,
      notify: (message) => messages.push(message),
    });
    await runBuiltinReview(h, "main against feature ticket:PROJ-123");
    expect(sent).toEqual([]);
    expect(messages.at(-1)).toContain("Jira");
  });
});
