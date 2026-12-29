import { expect, it } from "vitest";
import {
  parseMcpApprovalPending,
  privateRuntimeApproval,
} from "../../../packages/client/src/remote-profile-peer/approval-wire.ts";

it("accepts an approval whose preview says how much of the file goes", () => {
  const approval = {
    approvalId: "a",
    approvalBinding: "b",
    grantId: "g",
    execution: { profileId: "p", runId: "r", generation: "1", configRevision: "c" },
    path: "a.ts",
    resourcePath: "/w/a.ts",
    expectedRevision: "sha256:0",
    replacementDigest: "sha256:1",
    replacement: "x\n",
    preview: { patch: "", added: 1, removed: 9, truncated: false, shrinks: { from: 9, to: 1 } },
  };
  expect(privateRuntimeApproval(approval)).toBe(approval);
  expect(() =>
    privateRuntimeApproval({
      ...approval,
      preview: { ...approval.preview, shrinks: { from: "9" } },
    }),
  ).toThrow(/approval preview/);
});

it("accepts each optional field of an MCP approval and refuses an unknown one", () => {
  const approval = {
    approvalId: "a",
    binding: "b",
    execution: { profileId: "p", runId: "r", generation: "1", configRevision: "c" },
    tool: "go",
    arguments: {},
    selector: {
      family: "mcp",
      serverIdentity: "s",
      tool: "go",
      schemaBinding: "d",
      argumentsDigest: "e",
    },
  };
  for (const extra of [
    {},
    { serverName: "files" },
    { serverName: "files", toolCallId: "tool-1-2" },
    { toolCallId: "tool-1-2", owner: "editor" },
  ])
    expect(parseMcpApprovalPending({ ...approval, ...extra })).toEqual({ ...approval, ...extra });
  expect(() => parseMcpApprovalPending({ ...approval, note: "x" })).toThrow(/MCP approval/);
  expect(() => parseMcpApprovalPending({ ...approval, toolCallId: "" })).toThrow(/MCP approval/);
});
