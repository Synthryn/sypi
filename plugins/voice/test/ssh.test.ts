import { expect, it } from "vitest";
import { overSsh } from "../src/ssh.ts";

const chain = (programs: Record<number, readonly [number, string]>) => (pid: number) =>
  programs[pid];

it("is over SSH when the variables came down or an ancestor is sshd", () => {
  const none = chain({ 30: [20, "node"], 20: [10, "zsh"], 10: [1, "launchd"] });
  expect(overSsh({}, none, 30)).toBe(false);
  expect(overSsh({ SSH_CONNECTION: "1.2.3.4 5 6.7.8.9 22" }, none, 30)).toBe(true);
  const remote = chain({
    30: [20, "node"],
    20: [10, "-zsh"],
    10: [5, "sshd-session"],
    5: [1, "sshd"],
  });
  expect(overSsh({}, remote, 30)).toBe(true);
  expect(overSsh({}, chain({}), 30)).toBe(false);
});
