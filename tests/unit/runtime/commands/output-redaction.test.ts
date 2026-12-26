import { describe, expect, it } from "vitest";
import { sanitizeCommandOutput } from "../../../../packages/runtime/src/commands/command-review.ts";
import { JobManager } from "../../../../packages/runtime/src/commands/jobs.ts";
import { Redactor } from "../../../../packages/runtime/src/redaction/redactor.ts";

const redactor = new Redactor({ patterns: ["ACME-[0-9]{8}"] });
const redact = (text: string) => redactor.text("transcript", text);
const value = "ACME-12345678";

function setup() {
  const jobs = new JobManager();
  jobs.redact = redact;
  const started = jobs.startExternal({
    sessionKey: "key",
    scope: { clientId: "c", submissionId: "s" },
    callId: "call",
    label: "job",
    sink: undefined,
    stop: undefined,
  });
  if (started === undefined) throw new Error("job did not start");
  const id = started.jobId;
  const append = (text: string) => jobs.report(id, { append: text });
  const tail = () => jobs.get("key", id)?.tail ?? "";
  const read = (offset: number, limit: number) => {
    const page = jobs.output("key", id, { offset, limit });
    if (page === undefined) throw new Error("no job");
    return page;
  };
  return { jobs, id, append, tail, read };
}

describe("command output goes through the session's redactor", () => {
  it.each([
    ["plain", value],
    ["split by a terminal escape", "ACME-1234\u001b[0m5678"],
    ["split by a control character", "ACME-1234\u00005678"],
  ])("masks a value that is %s", (_name, printed) => {
    const output = sanitizeCommandOutput(`token ${printed}\n`, true, redact);
    expect(output.text).not.toContain("1234");
    expect(output.redacted).toBe(true);
  });

  it("masks before a long line is cut, so no half of the value is left", () => {
    for (let pad = 0; pad < 40; pad += 1) {
      const line = `${"x ".repeat(1_000 - 20 + pad)}${value} ${"y ".repeat(2_000)}`;
      expect(sanitizeCommandOutput(line, true, redact).text).not.toContain("ACME-1");
    }
  });
});

describe("job output goes through the session's redactor", () => {
  it("masks a value split across two chunks, at every read", () => {
    const h = setup();
    h.append("start\ntoken ACME-1234");
    expect(h.tail()).toBe("start\n");
    const first = h.read(0, 1_000);
    expect(first.text).toBe("start\n");
    h.append("5678\ndone\n");
    expect(h.tail()).not.toContain("1234");
    const rest = h.read(first.nextOffset, 1_000);
    expect(rest.text).toContain("done");
    expect(rest.text).not.toContain("5678");
  });

  it("shows no half of a value when a page or the tail is cut inside it", () => {
    const h = setup();
    h.append(`aaaaaaaaaa\ntoken ${value}\nbbbbbbbbbb\n`);
    for (let limit = 1; limit < 45; limit += 1) {
      let offset = 0;
      let text = "";
      for (let pages = 0; pages < 100; pages += 1) {
        const page = h.read(offset, limit);
        text += page.text;
        offset = page.nextOffset;
        if (page.done || page.text === "") break;
      }
      expect(text).toContain("bbbbbbbbbb");
      expect(text).not.toMatch(/1234|5678/u);
      expect(h.read(limit, 100).text).not.toMatch(/1234|5678/u);
    }
  });

  it("shows nothing of a private key that is still being printed, and none of it later", () => {
    const h = setup();
    h.append("-----BEGIN RSA PRIVATE KEY-----\nMIIEowIBAAKCAQEAfake\n");
    expect(h.tail()).not.toContain("fake");
    h.append("c2Vjb25kbGluZQfake\n-----END RSA PRIVATE KEY-----\nafter\n");
    expect(h.tail()).not.toContain("fake");
    expect(h.read(40, 1_000).text).not.toContain("fake");
    expect(h.tail()).toContain("after");
  });
});
