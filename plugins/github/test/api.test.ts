import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { Github } from "../src/api.ts";
import { DEFAULT_PATH, GhAuth, ghEnvironment, ghTransport } from "../src/gh.ts";
import { GithubError, type HttpResponse, type Transport } from "../src/http.ts";
import { checkRun, commitStatus, overall, pull } from "../src/models.ts";
import { checkRuns, combinedStatus, issueObject, pullRequest } from "./fixtures.ts";

const answer = (status: number, body: unknown, extra: Partial<HttpResponse> = {}): Transport => {
  return async () => ({
    status,
    body: typeof body === "string" ? body : JSON.stringify(body),
    truncated: false,
    ...extra,
  });
};

describe("the API client", () => {
  it("reads a list cut off by the size cap, keeping what was complete", async () => {
    const full = JSON.stringify([pullRequest(1), pullRequest(2)]);
    const cut = full.slice(0, full.indexOf('"number":2') + 4);
    const api = new Github(answer(200, cut, { truncated: true }));
    const listed = await api.pulls("acme/app", "open", { limit: 5, page: 1 });
    expect(listed.truncated).toBe(true);
    expect(listed.items.map((entry) => entry.number)).toEqual([1]);
  });

  it("says why a body is missing when the host withheld it", async () => {
    const api = new Github(answer(200, "", { withheld: "credential-bearing response withheld" }));
    await expect(api.repository("acme/app")).rejects.toThrow("withheld the response body");
  });

  it.each([
    [401, "gh auth login"],
    [403, "rate limit"],
    [404, "not visible"],
    [422, "invalid"],
  ])("explains a %i answer", async (status, hint) => {
    const api = new Github(answer(status, { message: "Nope" }));
    await expect(api.repository("acme/app")).rejects.toThrow(
      new RegExp(`HTTP ${status}: Nope.*${hint}`, "u"),
    );
  });

  it("treats a server error on a POST as possibly delivered, and a client error as not", async () => {
    const server = await new Github(answer(502, "bad gateway"))
      .post("/x", {})
      .catch((e: unknown) => e);
    expect(server).toBeInstanceOf(GithubError);
    expect((server as GithubError).effects).toBe("unknown");
    const client = await new Github(answer(422, { message: "bad" }))
      .post("/x", {})
      .catch((e: unknown) => e);
    expect((client as GithubError).effects).toBe("none");
  });

  it("reports where a POST landed from the answer, and survives a withheld body", async () => {
    const landed = await new Github(
      answer(201, { html_url: "https://github.com/a/b/issues/1" }),
    ).post("/x", {});
    expect(landed).toEqual({ status: 201, url: "https://github.com/a/b/issues/1" });
    const withheld = await new Github(
      answer(201, "", { withheld: "credential-bearing response withheld" }),
    ).post("/x", {});
    expect(withheld).toEqual({ status: 201, url: "" });
  });

  it("keeps pull requests out of an issue list", async () => {
    const api = new Github(answer(200, [issueObject(1), issueObject(2, "open", true)]));
    expect(
      (await api.issues("acme/app", "open", { limit: 5, page: 1 })).items.map((i) => i.number),
    ).toEqual([1]);
  });

  it("escapes the owner and name in the path", async () => {
    const seen: string[] = [];
    const api = new Github(async (request) => {
      seen.push(request.path);
      return { status: 200, body: "{}", truncated: false };
    });
    await api.repository("we ird/na#me");
    expect(seen).toEqual(["/repos/we%20ird/na%23me"]);
  });
});

describe("models", () => {
  it("reads draft and merged from a list item, which carries merged_at but no merged flag", () => {
    expect(pull(pullRequest(1, { draft: true })).state).toBe("draft");
    const { merged: _merged, ...bare } = pullRequest(2, { merged: true });
    expect(pull(bare).state).toBe("merged");
    expect(pull(pullRequest(3, { state: "closed" })).state).toBe("closed");
  });

  it("maps check run conclusions and commit statuses to four states", () => {
    expect(checkRuns.check_runs.map(checkRun).map((c) => c.state)).toEqual([
      "success",
      "failure",
      "pending",
    ]);
    expect(checkRun({ status: "completed", conclusion: "cancelled" }).state).toBe("warning");
    expect(checkRun({ status: "completed", conclusion: "skipped" }).state).toBe("success");
    expect(commitStatus({ state: "error" }).state).toBe("failure");
    expect(combinedStatus.statuses.map(commitStatus)[0]?.state).toBe("success");
  });

  it("is failing if anything failed, pending if anything is, and empty without checks", () => {
    expect(overall([])).toBeNull();
    expect(
      overall([
        { name: "a", state: "success", url: "" },
        { name: "b", state: "pending", url: "" },
      ]),
    ).toBe("pending");
    expect(
      overall([
        { name: "a", state: "pending", url: "" },
        { name: "b", state: "failure", url: "" },
      ]),
    ).toBe("failure");
  });
});

describe("the GitHub CLI transport", () => {
  const dirs: string[] = [];
  const script = (body: string) => {
    const dir = mkdtempSync(join(tmpdir(), "sypi-gh-"));
    dirs.push(dir);
    const path = join(dir, "gh");
    writeFileSync(path, `#!${process.execPath}\n${body}`);
    chmodSync(path, 0o755);
    return path;
  };
  afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });
  const get = { method: "GET", path: "/x", query: {}, accept: "a", body: "" } as const;
  const post = { method: "POST", path: "/x", query: {}, accept: "a", body: '{"a":1}' } as const;

  it("hands the POST body over on stdin, never on the command line", async () => {
    const gh = script(`
let input = ""; process.stdin.on("data", (c) => (input += c));
process.stdin.on("end", () => {
  process.stdout.write("HTTP/2.0 201 Created\\r\\n\\r\\n" + JSON.stringify({ args: process.argv.slice(2), input }));
});`);
    const response = await ghTransport(gh, "github.com", { timeoutMs: 60_000 })(post);
    expect(response.status).toBe(201);
    const echoed = JSON.parse(response.body) as { args: string[]; input: string };
    expect(echoed.input).toBe('{"a":1}');
    expect(echoed.args.join(" ")).not.toContain('{"a":1}');
    expect(echoed.args).toEqual(
      expect.arrayContaining(["--hostname", "github.com", "--input", "-", "x"]),
    );
  });

  it("cuts output at the caller's limit and says so", async () => {
    const gh = script(`process.stdout.write("HTTP/2.0 200 OK\\r\\n\\r\\n" + "y".repeat(100000));`);
    const response = await ghTransport(gh, "github.com", { timeoutMs: 60_000 })({
      ...get,
      limit: 5000,
    });
    expect(response.truncated).toBe(true);
    expect(response.body.length).toBeLessThan(5000);
  });

  it("stops a CLI that does not answer in time", async () => {
    const gh = script(`setTimeout(() => {}, 60000);`);
    await expect(ghTransport(gh, "github.com", { timeoutMs: 200 })(get)).rejects.toThrow(
      "did not answer",
    );
  });

  it("marks a POST whose CLI died without answering as possibly delivered", async () => {
    const gh = script(`process.stderr.write("gh: network is down"); process.exit(1);`);
    const error = await ghTransport(gh, "github.com", { timeoutMs: 60_000 })(post).catch(
      (e: unknown) => e,
    );
    expect((error as GithubError).message).toBe("gh: network is down");
    expect((error as GithubError).effects).toBe("unknown");
    const read = await ghTransport(gh, "github.com", { timeoutMs: 60_000 })(get).catch(
      (e: unknown) => e,
    );
    expect((read as GithubError).effects).toBe("none");
  });

  it("asks the CLI whether it is signed in, remembering the answer briefly", async () => {
    const gh = script(`process.exit(process.argv[2] === "auth" ? 1 : 0);`);
    const auth = new GhAuth();
    expect(await auth.state(gh, "github.com")).toBe("signed-out");
    expect(await auth.state("/nonexistent/gh", "github.com")).toBe("missing");
  });

  it("runs the CLI with a search path that finds the usual install folders, and the user's home", () => {
    const env = ghEnvironment({ PATH: "/custom/bin", GH_TOKEN: "t", OTHER_SECRET: "no" });
    expect(env["PATH"]).toBe(`/custom/bin:${DEFAULT_PATH}`);
    expect(env["HOME"]).toBe(homedir());
    expect(env).not.toHaveProperty("GH_TOKEN");
    expect(env).not.toHaveProperty("OTHER_SECRET");
    expect(ghEnvironment({})["PATH"]).toBe(DEFAULT_PATH);
  });
});
