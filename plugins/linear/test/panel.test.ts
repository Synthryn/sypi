import { afterEach, describe, expect, it } from "vitest";
import { createHarness, SETTINGS, type Route } from "./harness.ts";
import { ASSIGNED, DETAIL, connection } from "./fixtures.ts";

let harness: ReturnType<typeof createHarness> | undefined;
afterEach(() => harness?.cleanup());
const start = (settings: Record<string, unknown> = {}, routes: Route[] = []) => {
  harness = createHarness({ settings: { ...SETTINGS, ...settings }, routes });
  return harness;
};
type H = ReturnType<typeof createHarness>;
const buttons = (h: H) => h.panelNodes("button").map((node) => node.nodeId);
const badges = (h: H) => h.panelNodes("badges").flatMap((node) => node.items ?? []);

/** A server that honours the state types the panel asks for, as Linear's filter does. */
const typed: Route = {
  match: "issues(filter",
  reply: (variables) => {
    const filter = variables["filter"] as { state: { type: { in: string[] } } };
    const wanted = filter.state.type.in;
    const nodes = ASSIGNED.nodes.filter((entry) => wanted.includes(entry.state.type));
    return { status: 200, body: { data: { issues: connection(nodes) } } };
  },
};

describe("/linear", () => {
  it("asks to connect with one action while there is no destination, without calling Linear", async () => {
    const h = start({ destinations: [] });
    expect(await h.command()).toMatchObject({ status: expect.stringContaining("not connected") });
    expect(h.panel()).toContain("Connect Linear");
    expect(buttons(h)).toEqual(["client:connect:api https://api.linear.app linear", "refresh"]);
    expect(h.sent).toEqual([]);
  });

  it("groups my open issues by state, in the order of the open types, each with Open and Link", async () => {
    const h = start({}, [typed]);
    await h.command();
    expect(h.sent[0]?.variables).toEqual({
      first: 50,
      filter: {
        assignee: { isMe: { eq: true } },
        state: { type: { in: ["started", "unstarted", "backlog", "triage"] } },
      },
    });
    const panel = h.panel();
    expect(panel.indexOf("In Progress (2)")).toBeGreaterThan(-1);
    expect(panel.indexOf("In Progress (2)")).toBeLessThan(panel.indexOf("Todo (1)"));
    expect(panel).toContain("ENG-1 Fix the header · high");
    expect(panel).toContain("ENG-5 Ship the footer · urgent");
    expect(panel).toContain("ENG-2 Add dark mode");
    expect(panel).not.toContain("Update the docs");
    expect(buttons(h)).toEqual(
      expect.arrayContaining(["open:ENG-1", "link:ENG-1", "open:ENG-2", "link:ENG-2", "refresh"]),
    );
  });

  it("follows the settings: open types, fetch size, issues per state", async () => {
    const h = start({ openTypes: ["unstarted"], panelFetch: 25 }, [typed]);
    await h.command();
    expect(h.sent[0]?.variables["first"]).toBe(25);
    expect(h.panel()).toContain("Todo (1)");
    expect(h.panel()).not.toContain("In Progress");
    harness?.cleanup();
    const few = start({ panelItems: 1 }, [typed]);
    await few.command();
    expect(few.panel()).toContain("In Progress (2)");
    expect(few.panel()).not.toContain("ENG-5");
    expect(few.panel()).toContain("… 1 more not shown");
  });

  it("says so when nothing is assigned", async () => {
    const h = start({}, [
      {
        match: "issues(filter",
        reply: { status: 200, body: { data: { issues: connection([]) } } },
      },
    ]);
    await h.command("refresh");
    expect(h.panel()).toContain("No open Linear issues assigned to you.");
  });

  it("opens an issue: a state chip toned by its type, facts, comments and the other states as buttons", async () => {
    const h = start();
    await h.command("eng-1");
    expect(badges(h)).toEqual([
      { label: "In Progress", tone: "warning" },
      { label: "high", tone: "neutral" },
    ]);
    const panel = h.panel();
    expect(panel).toContain("ENG-1 Fix the header");
    expect(panel).toContain("jarod · Bug · Website · Cycle 12");
    expect(panel).toContain("ana: Reproduced on Safari.");
    expect(buttons(h).filter((id) => id.startsWith("move:ENG-1:"))).toHaveLength(4);
    expect(panel).not.toContain("Move to In Progress");
  });

  it("says when the other states could not be loaded instead of offering none silently", async () => {
    const h = start({}, [{ match: "states(first", reply: { status: 502, body: "bad gateway" } }]);
    await h.command("eng-1");
    expect(h.panel()).toContain("states unavailable");
    expect(buttons(h).some((id) => id.startsWith("move:"))).toBe(false);
  });

  it("colours the chip by the settings: another tone for a type, or none at all", async () => {
    const custom = start({ stateTones: { started: "danger" } });
    await custom.command("ENG-1");
    expect(badges(custom)[0]).toEqual({ label: "In Progress", tone: "danger" });
    harness?.cleanup();
    const plain = start({ tones: false });
    await plain.command("ENG-1");
    expect(badges(plain)[0]).toEqual({ label: "In Progress", tone: "neutral" });
  });

  it("offers the buttons that fill the message or copy the link, as the settings choose", async () => {
    const both = start();
    await both.command("ENG-1");
    expect(buttons(both)).toEqual(
      expect.arrayContaining(["client:insert:ENG-1", `client:copy:${DETAIL.url}`]),
    );
    harness?.cleanup();
    const copy = start({ clientButtons: ["copy"] });
    await copy.command("ENG-1");
    expect(buttons(copy).some((id) => id.startsWith("client:insert:"))).toBe(false);
    expect(buttons(copy)).toContain(`client:copy:${DETAIL.url}`);
    harness?.cleanup();
    const none = start({ clientButtons: [] });
    await none.command("ENG-1");
    expect(buttons(none).some((id) => id.startsWith("client:"))).toBe(false);
  });

  it("explains a client button that reached the package instead of the client", async () => {
    const h = start();
    await h.command("ENG-1");
    await h.press("client:insert:ENG-1");
    expect(h.panel()).toContain("Buttons that fill the message");
  });

  it("Open and Link work from the list; Close and Refresh reload", async () => {
    const h = start({}, [typed]);
    await h.command();
    await h.press("open:ENG-2");
    expect(h.panel()).toContain("ENG-2 Add dark mode");
    await h.press("close");
    expect(h.panel()).not.toContain("jarod ·");
    await h.press("link:ENG-2");
    expect(h.panel()).toContain("Linked to this session");
    expect(h.panel()).toContain("Linked this session to ENG-2 Add dark mode (Todo).");
    expect(h.sent.filter((entry) => entry.query.includes("issues(filter"))).toHaveLength(1);
    await h.press("refresh");
    expect(h.sent.filter((entry) => entry.query.includes("issues(filter"))).toHaveLength(2);
  });

  it("tells a wrong command from a right one, and an unknown issue from the server", async () => {
    const h = start();
    await h.command("what");
    expect(h.panel()).toContain("Use /linear, /linear ENG-12");
    await h.command("ENG-404");
    expect(h.panel()).toContain("Issue ENG-404 was not found.");
  });

  it("tells the person to connect before anything is read", async () => {
    const h = start({ destinations: [] });
    const answer = (await h.command()) as unknown as { status: string };
    expect(answer.status).toContain("Connect an HTTP API");
    expect(h.sent).toHaveLength(0);
  });

  it("the node kinds a panel uses are exactly the ones it declares", async () => {
    const h = start({}, [typed]);
    await h.command("ENG-1");
    // The harness rejects a publication whose declared kinds differ from the drawn ones.
    expect(h.panels.at(-1)?.required.toSorted()).toEqual(
      ["badges", "button", "group", "text"].toSorted(),
    );
  });
});
