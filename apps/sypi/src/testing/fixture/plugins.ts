import type { FixtureScript } from "./runtime.ts";

/** Calls to package tools: their arguments arrive as JSON and must show once, not in the header and the body. */
export const plugins: FixtureScript = {
  async run(turn) {
    turn.begin("Check the web host and the repository.");
    await turn.tool(
      "tool-ssh-1",
      "ssh-hosts.ssh.exec",
      JSON.stringify({ host: "web", command: "uptime", timeoutSeconds: 20 }),
      ["web: up 12 days, 3 users, load average: 0.08, 0.11, 0.09\n"],
    );
    await turn.tool(
      "tool-git-1",
      "git.diff",
      JSON.stringify({ path: "src/app.ts", staged: true }),
      ["diff --git a/src/app.ts b/src/app.ts\n"],
    );
    await turn.say("assistant-1", "assistant", "The host is up and the diff is staged.");
  },
};
