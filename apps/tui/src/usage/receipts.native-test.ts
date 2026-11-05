import assert from "node:assert/strict";
import test from "node:test";
import type { testRender } from "@sytui/testing";
import type { UIActionContext } from "sytui";
import {
  parseUsageReadback,
  reportedUsage,
  type UsageReadback,
} from "../../../../packages/runtime/src/usage/reported.ts";
import {
  parseContributorReadback,
  requestContributor,
  type ContributorReadback,
} from "../../../../packages/runtime/src/usage/contributors.ts";
import {
  createSavedUsageView,
  type SavedUsageContext,
  type SubscriptionObservation,
} from "./receipts.tsx";
import {
  baseCommandId,
  liveCommandId,
  renderViewSpied,
} from "../../../../tests/helpers/action-spy.ts";
import { renderView } from "../../../../tests/helpers/react-view.ts";
import { flowText, packedText } from "../../../../tests/helpers/screen-text.ts";

const initial: SavedUsageContext = {
  identity: { runtimeId: "runtime", historyId: "history", sessionId: "profile" },
  profileId: "profile",
  submissionId: "submission",
  connection: "connection",
  generation: "1",
  connected: true,
  open: true,
};

void test(
  "saved reviewer rows show captured model and unknown attribution without whole-system completeness",
  { timeout: 60_000 },
  async (t) => {
    const receipt: UsageReadback = {
      identity: initial.identity,
      profileId: initial.profileId,
      submissionId: initial.submissionId,
      status: "unknown",
      calls: [
        {
          effectId: "review-known",
          resultSequence: "2",
          outcome: "completed",
          usageStatus: "available",
          purpose: "command-review",
          reviewer: {
            providerReference: "openai-responses",
            modelReference: "captured-review-model",
          },
          call: reportedUsage("responses", 1, { usage: { input_tokens: 17 } }),
        },
        {
          effectId: "review-unknown",
          resultSequence: null,
          outcome: null,
          usageStatus: "unknown",
          purpose: "command-review",
          reviewer: null,
          call: reportedUsage("responses", 1, {}),
        },
      ],
    };
    const parsed = parseUsageReadback(receipt);
    assert.ok(parsed);
    const view = createSavedUsageView(initial, { getSessionUsage: async () => parsed }, () => {});
    const renderer = renderView(view.source, {
      viewport: { columns: 120, rows: 48 },
    });
    t.after(() => {
      renderer.dispose();
      view.dispose();
    });
    await renderer.user.idle();
    await activateButton(renderer, "Refresh", "keyboard");
    const capture = () => flowText(renderer.screen.captureText());
    assert.match(capture(), /Auxiliary command reviewer; captured model: captured-review-model/u);
    assert.match(capture(), /not whole-system spend/u);
    assert.match(capture(), /native-request and auxiliary usage/u);
    assert.match(capture(), /Provider-reported Input tokens: 17/u);
    await activateButton(renderer, "Next call", "keyboard");
    assert.match(capture(), /captured model: unknown/u);
    assert.match(capture(), /outcome: unknown; receipt: unknown/u);
  },
);

function deferred<T>() {
  let resolve: ((value: T | PromiseLike<T>) => void) | undefined;
  const promise = new Promise<T>((complete) => {
    resolve = complete;
  });
  assert.ok(resolve);
  return { promise, resolve };
}

function paintedButton(renderer: ReturnType<typeof testRender>, name: string) {
  const target = renderer.screen.getByRole("button", { name });
  const bounds = target.node?.bounds;
  assert.ok(bounds && bounds.width > 0 && bounds.height > 0);
  assert.ok(
    bounds.column >= 0 &&
      bounds.row >= 0 &&
      bounds.column + bounds.width <= renderer.frame.columns &&
      bounds.row + bounds.height <= renderer.frame.rows,
  );
  const text = renderer.frame.spans
    .filter((span) => {
      if (
        span.row < bounds.row ||
        span.row >= bounds.row + bounds.height ||
        span.startColumn < bounds.column ||
        span.startColumn + span.width > bounds.column + bounds.width
      )
        return false;
      for (let column = span.startColumn; column < span.startColumn + span.width; column++) {
        const cell = renderer.frame.cells[span.row * renderer.frame.columns + column];
        if (!cell || cell.kind === "empty" || cell.spanId !== span.id) return false;
      }
      return true;
    })
    .toSorted((a, b) => a.row - b.row || a.startColumn - b.startColumn)
    .map((span) => span.text)
    .join("");
  assert.ok(text.includes(name), `Fully painted control: ${name}`);
  return target;
}

async function activateButton(
  renderer: ReturnType<typeof testRender>,
  name: string,
  route: "keyboard" | "pointer",
) {
  const target = paintedButton(renderer, name);
  if (route === "pointer") assert.ok((await renderer.user.clickTarget(target)).ok);
  else {
    for (let i = 0; i < 24 && renderer.screen.queryFocused() !== target.nodeId; i++)
      assert.ok((await renderer.user.keyboard({ key: "Tab" })).ok);
    assert.ok(target.nodeId);
    renderer.screen.assertFocus(target.nodeId);
    assert.ok((await renderer.user.keyboard({ key: "Enter" })).ok);
  }
  await renderer.user.idle();
}

void test(
  "saved usage navigates a large permitted contributor readback with painted compact controls",
  { timeout: 60_000 },
  async (t) => {
    for (const route of ["keyboard", "pointer"] as const) {
      const value: ContributorReadback = {
        identity: initial.identity,
        profileId: initial.profileId,
        submissionId: initial.submissionId,
        status: "available",
        requests: [
          {
            effectId: "large-request",
            intentSequence: "1",
            status: "available",
            contributors: Array.from({ length: 4095 }, (_, ordinal) =>
              requestContributor(
                ordinal === 4094 ? "assistant-message" : "user-message",
                "responses",
                ordinal,
              ),
            ),
          },
          { effectId: "later-request", intentSequence: "2", status: "unknown", contributors: [] },
        ],
      };
      const parsed = parseContributorReadback({ ...value, status: "unknown" });
      assert.ok(parsed, "large readback must pass the production trust boundary");
      const view = createSavedUsageView(
        initial,
        { getSessionUsage: async () => saved(), getSessionContributors: async () => parsed },
        () => {},
      );
      const renderer = renderView(view.source, {
        viewport: { columns: 80, rows: 24 },
      });
      t.after(() => {
        renderer.dispose();
        view.dispose();
      });
      const capture = () => flowText(renderer.screen.captureText());
      async function activate(name: string) {
        await activateButton(renderer, name, route);
        if (name !== "Close") assert.match(capture(), /Saved contributors: unknown/u);
      }
      await renderer.user.idle();
      await activate("Inspect");
      assert.match(capture(), /Contributor 1 of 4095/u);
      assert.match(capture(), /user-message; responses/u);
      await activate("Last");
      assert.match(capture(), /Contributor 4095 of 4095/u);
      assert.match(capture(), /assistant-message; responses/u);
      await activate("Previous contributor");
      assert.match(capture(), /Contributor 4094 of 4095/u);
      await activate("Next contributor");
      assert.match(capture(), /Contributor 4095 of 4095/u);
      await activate("First");
      assert.match(capture(), /Contributor 1 of 4095/u);
      await activate("Next request");
      assert.match(capture(), /later-request; unknown/u);
      assert.match(capture(), /Contributor 0 of 0/u);
      assert.match(capture(), /No saved contributors for this request/u);
      await activate("Previous request");
      assert.match(capture(), /Contributor 1 of 4095/u);
      for (const name of [
        "Refresh",
        "Inspect",
        "Close",
        "First",
        "Last",
        "Previous contributor",
        "Next contributor",
        "Previous request",
        "Next request",
      ])
        paintedButton(renderer, name);
      await activate("Close");
      assert.ok(!capture().includes("large-request"));
    }
  },
);

void test(
  "saved usage shows distinct unknown and unavailable empty contributor readbacks",
  { timeout: 60_000 },
  async (t) => {
    for (const route of ["keyboard", "pointer"] as const) {
      const populated = parseContributorReadback({
        identity: initial.identity,
        profileId: initial.profileId,
        submissionId: initial.submissionId,
        status: "available",
        requests: [
          {
            effectId: "loaded-request",
            intentSequence: "1",
            status: "available",
            contributors: [requestContributor("user-message", "responses", 0)],
          },
        ],
      });
      assert.ok(populated);
      let response = populated;
      const view = createSavedUsageView(
        initial,
        { getSessionUsage: async () => saved(), getSessionContributors: async () => response },
        () => {},
      );
      const renderer = renderView(view.source, {
        viewport: { columns: 80, rows: 24 },
      });
      t.after(() => {
        renderer.dispose();
        view.dispose();
      });
      const capture = () => flowText(renderer.screen.captureText());
      await renderer.user.idle();
      for (const status of ["unknown", "unavailable"] as const) {
        response = populated;
        await activateButton(renderer, "Inspect", route);
        assert.match(capture(), /loaded-request; available/u);
        assert.match(capture(), /Saved contributors: available/u);
        const empty = parseContributorReadback({
          identity: initial.identity,
          profileId: initial.profileId,
          submissionId: initial.submissionId,
          status,
          requests: [],
        });
        assert.ok(empty, "empty readback must pass the production trust boundary");
        response = empty;
        await activateButton(renderer, "Inspect", route);
        assert.match(capture(), new RegExp(`Saved contributors: ${status}`, "u"));
        assert.match(capture(), /No saved contributor requests/u);
        assert.doesNotMatch(capture(), /loaded-request|sourceId:|Saved contributors: available/u);
      }
    }
  },
);

void test(
  "saved usage dismisses through only the painted owned Close and Escape",
  { timeout: 60_000 },
  async (t) => {
    for (const route of ["keyboard", "pointer", "escape"] as const) {
      let closes = 0;
      const structure = parseContributorReadback({
        identity: initial.identity,
        profileId: initial.profileId,
        submissionId: initial.submissionId,
        status: "available",
        requests: [
          {
            effectId: "close-request",
            intentSequence: "1",
            status: "available",
            contributors: [requestContributor("user-message", "responses", 0)],
          },
        ],
      });
      assert.ok(structure);
      const view = createSavedUsageView(
        initial,
        { getSessionUsage: async () => saved(), getSessionContributors: async () => structure },
        () => {
          closes++;
        },
      );
      const renderer = renderView(view.source, {
        viewport: { columns: 120, rows: 45 },
      });
      t.after(() => {
        renderer.dispose();
        view.dispose();
      });
      const capture = () => flowText(renderer.screen.captureText());
      await renderer.user.idle();
      assert.equal(
        renderer.screen.queryByRole("button", { name: "close Saved usage receipts" }),
        null,
      );
      await activateButton(renderer, "Inspect", "pointer");
      assert.match(capture(), /close-request; available/u);
      paintedButton(renderer, "Close");
      assert.equal(
        renderer.screen.queryByRole("button", { name: "close Saved usage receipts" }),
        null,
      );
      assert.equal(closes, 0);
      if (route === "escape") {
        assert.ok((await renderer.user.keyboard({ key: "Escape" })).ok);
        await renderer.user.idle();
      } else await activateButton(renderer, "Close", route);
      assert.equal(closes, 1);
      assert.equal(renderer.screen.queryByRole("button", { name: "Close" }), null);
      assert.doesNotMatch(capture(), /close-request|Saved contributors:|sourceId:/u);
    }
  },
);

function saved(): UsageReadback {
  return {
    identity: initial.identity,
    profileId: initial.profileId,
    submissionId: initial.submissionId,
    status: "unknown",
    calls: [
      {
        effectId: "first-call",
        resultSequence: "4",
        outcome: "completed",
        usageStatus: "available",
        call: {
          provider: "responses",
          request: 1,
          inputTokens: 120,
          outputTokens: 20,
          totalTokens: 140,
          cachedInputTokens: 100,
          reasoningOutputTokens: null,
        },
      },
      {
        effectId: "partial-call",
        resultSequence: "5",
        outcome: "failed",
        usageStatus: "available",
        call: {
          provider: "chat-completions",
          request: 2,
          promptTokens: null,
          completionTokens: 0,
          totalTokens: null,
          cachedPromptTokens: null,
          reasoningTokens: null,
        },
      },
      {
        effectId: "unknown-call",
        resultSequence: null,
        outcome: null,
        usageStatus: "unknown",
        call: {
          provider: "messages",
          request: 3,
          inputTokens: null,
          outputTokens: null,
          cacheCreationInputTokens: null,
          cacheReadInputTokens: null,
        },
      },
      {
        effectId: "cancelled-call",
        resultSequence: "6",
        outcome: "cancelled",
        usageStatus: "unknown",
        call: {
          provider: "messages",
          request: 4,
          inputTokens: null,
          outputTokens: null,
          cacheCreationInputTokens: null,
          cacheReadInputTokens: null,
        },
      },
    ],
  };
}

void test(
  "saved usage native keyboard and pointer inspect redacted structure and fence late results",
  { timeout: 60_000 },
  async (t) => {
    assert.ok(
      parseUsageReadback(saved()),
      "mixed reported and unknown fixture obeys the production parser",
    );
    for (const route of ["keyboard", "pointer"] as const) {
      let reads = 0;
      let inspections = 0;
      let closes = 0;
      const structure: ContributorReadback = {
        identity: initial.identity,
        profileId: initial.profileId,
        submissionId: initial.submissionId,
        status: "available",
        requests: [
          {
            effectId: "first-call",
            intentSequence: "1",
            status: "available",
            contributors: [requestContributor("user-message", "responses", 0)],
          },
        ],
      };
      assert.ok(parseContributorReadback(structure));
      let response = async () => structure;
      let detachInspect = false;
      const heldInspections: {
        completion: Promise<void>;
        observed: Promise<PromiseSettledResult<void>[]>;
      }[] = [];
      const view = createSavedUsageView(
        initial,
        {
          getSessionUsage: async () => {
            reads++;
            return saved();
          },
          getSessionContributors: async () => {
            inspections++;
            return response();
          },
        },
        () => {
          closes++;
        },
      );
      const { renderer } = renderViewSpied(
        view.source,
        { viewport: { columns: 80, rows: 24 } },
        (commandId, handler) =>
          baseCommandId(commandId) !== "savedUsage.inspect"
            ? handler
            : (input: UIActionContext) => {
                const completion = Promise.resolve(handler(input));
                if (!detachInspect) return completion;
                // Held reads must not block the next native Close event.
                heldInspections.push({ completion, observed: Promise.allSettled([completion]) });
                return undefined;
              },
      );
      t.after(() => {
        renderer.dispose();
        view.dispose();
      });
      const capture = () => flowText(renderer.screen.captureText());
      async function activate(name: string) {
        const target = renderer.screen.getByRole("button", { name });
        if (route === "pointer") assert.ok((await renderer.user.clickTarget(target)).ok);
        else {
          for (let i = 0; i < 24 && renderer.screen.queryFocused() !== target.nodeId; i++)
            assert.ok((await renderer.user.keyboard({ key: "Tab" })).ok);
          assert.ok(target.nodeId);
          renderer.screen.assertFocus(target.nodeId);
          assert.ok((await renderer.user.keyboard({ key: "Enter" })).ok);
        }
        await renderer.user.idle();
      }
      await renderer.user.idle();
      assert.equal(reads + inspections, 0);
      await activate("Refresh");
      assert.equal(reads, 1);
      await activate("Inspect");
      assert.equal(inspections, 1);
      assert.match(capture(), /user-message; responses; sourceId: unknown/u);
      assert.match(capture(), /checksum: sha256:/u);
      assert.match(
        capture(),
        /Checksums are not conten\s*t-integrity proof; no content or dollars\./u,
      );
      response = async () => {
        throw new Error("private contributor detail");
      };
      await activate("Inspect");
      assert.match(capture(), /could not be read/u);
      assert.ok(!capture().includes("private contributor detail"));
      assert.ok(!capture().includes("sourceId: unknown"));
      for (const boundary of ["profile", "close", "dispose"] as const) {
        const entered = deferred<void>();
        const result = deferred<ContributorReadback>();
        response = () => {
          entered.resolve();
          return result.promise;
        };
        const beforeInspections: number = inspections;
        detachInspect = true;
        try {
          await activate("Inspect");
        } finally {
          detachInspect = false;
        }
        assert.equal(inspections, beforeInspections + 1, "native Inspect admitted the held read");
        await entered.promise;
        assert.equal(heldInspections.length, 1);
        const held = heldInspections.pop();
        assert.ok(held);
        const revision = view.source.getSnapshot();
        try {
          if (boundary === "profile") view.update({ ...initial, profileId: "other" });
          else if (boundary === "close") {
            const beforeCloses = closes;
            await activate("Close");
            assert.equal(closes, beforeCloses + 1, "native Close precedes the late response");
            assert.equal(renderer.screen.queryByRole("button", { name: "Close" }), null);
          } else view.dispose();
        } finally {
          result.resolve(structure);
          await held.observed;
          await held.completion;
          await renderer.user.idle();
        }
        if (boundary === "dispose") assert.equal(view.source.getSnapshot(), revision);
        assert.ok(!capture().includes("sourceId: unknown"));
        if (boundary !== "dispose") {
          view.update(initial);
          await renderer.user.idle();
          response = async () => structure;
          await activate("Inspect");
          assert.match(
            capture(),
            /sourceId: unknown/u,
            "current permitted control survives the refusal",
          );
        }
      }
      assert.equal(closes, 1);
    }
  },
);

void test(
  "saved usage inspection reads only on Refresh and preserves reported unknown counts",
  { timeout: 60_000 },
  async (t) => {
    let reads = 0;
    let requested: readonly string[] = [];
    let response = async () => saved();
    const view = createSavedUsageView(
      initial,
      {
        getSessionUsage: async (profileId, submissionId) => {
          reads++;
          requested = [profileId, submissionId];
          return response();
        },
      },
      () => {},
    );
    const renderer = renderView(view.source, {
      viewport: { columns: 120, rows: 45 },
    });
    t.after(() => {
      renderer.dispose();
      view.dispose();
    });
    const capture = () => flowText(renderer.screen.captureText());
    async function click(name: string) {
      assert.ok(
        (await renderer.user.clickTarget(renderer.screen.getByRole("button", { name }))).ok,
      );
      await renderer.user.idle();
    }
    await renderer.user.idle();
    assert.equal(reads, 0);
    view.update({ ...initial });
    await renderer.user.idle();
    assert.equal(reads, 0, "rendering and unchanged selection do not read saved data");
    await click("Refresh");
    assert.deepEqual(requested, ["profile", "submission"]);
    assert.equal(reads, 1);
    assert.match(capture(), /Provider-reported Input tokens: 120/u);
    assert.match(capture(), /Provider-reported Cached input tokens: 100/u);
    assert.match(capture(), /Provider-reported Total tokens: 140/u);
    assert.match(capture(), /Provider-reported Reasoning output tokens: unknown/u);
    assert.match(capture(), /Local inspection time:/u);
    assert.match(capture(), /Not a billing or provider observation time/u);
    assert.match(capture(), /context capacity: unavailable/u);
    await click("Next call");
    assert.match(capture(), /partial-call/u);
    assert.match(capture(), /Provider-reported Prompt tokens: unknown/u);
    assert.match(capture(), /Provider-reported Completion tokens: 0/u);
    assert.match(capture(), /Provider-reported Cache write prompt tokens: unknown/u);
    assert.equal(reads, 1, "Inspect pagination is local, not another request");
    await click("Next call");
    assert.match(capture(), /unknown-call/u);
    assert.match(capture(), /Provider-reported Input tokens: unknown/u);
    await click("Next call");
    assert.match(capture(), /cancelled-call/u);
    assert.match(capture(), /outcome: cancelled/u);
    await click("Previous call");
    await click("Previous call");
    await click("Previous call");
    assert.match(capture(), /first-call/u);
    response = async () => {
      throw new Error("private transport detail");
    };
    await click("Refresh");
    assert.match(capture(), /refresh failed; last known evidence is stale/u);
    assert.ok(!capture().includes("private transport detail"));
    assert.match(capture(), /first-call/u);
    response = async () => ({
      ...saved(),
      identity: { ...initial.identity, historyId: "wrong-history" },
    });
    await click("Refresh");
    assert.match(capture(), /identity mismatch/u);
    assert.ok(!capture().includes("first-call"));
    response = async () => ({ ...saved(), profileId: "wrong-profile" });
    await click("Refresh");
    assert.match(capture(), /identity mismatch/u);
    response = async () => ({ ...saved(), submissionId: "wrong-submission" });
    await click("Refresh");
    assert.match(capture(), /identity mismatch/u);
    response = async () => ({ ...saved(), status: "unavailable", calls: [] });
    await click("Refresh");
    assert.match(capture(), /Saved receipts: unavailable/u);
    assert.match(capture(), /No saved call loaded/u);
  },
);

void test(
  "saved usage rejects late selection connection close and disposal results",
  { timeout: 60_000 },
  async (t) => {
    let reads = 0;
    let closes = 0;
    let current = initial;
    let response = async () => saved();
    let detachRefresh = false;
    const heldReads: {
      completion: Promise<void>;
      observed: Promise<PromiseSettledResult<void>[]>;
    }[] = [];
    const view = createSavedUsageView(
      current,
      {
        getSessionUsage: async () => {
          reads++;
          return response();
        },
      },
      () => {
        closes++;
      },
    );
    const { renderer } = renderViewSpied(
      view.source,
      { viewport: { columns: 120, rows: 45 } },
      (commandId, handler) =>
        baseCommandId(commandId) !== "savedUsage.refresh"
          ? handler
          : (input: UIActionContext) => {
              const completion = Promise.resolve(handler(input));
              if (!detachRefresh) return completion;
              // Held reads must not block the next native Close event.
              heldReads.push({ completion, observed: Promise.allSettled([completion]) });
              return undefined;
            },
    );
    t.after(() => {
      renderer.dispose();
      view.dispose();
    });
    const capture = () => flowText(renderer.screen.captureText());
    async function click(name: string) {
      assert.ok(
        (await renderer.user.clickTarget(renderer.screen.getByRole("button", { name }))).ok,
      );
      await renderer.user.idle();
    }
    async function startDelayed() {
      const entered = deferred<void>();
      const result = deferred<UsageReadback>();
      response = () => {
        entered.resolve();
        return result.promise;
      };
      const beforeReads = reads;
      detachRefresh = true;
      try {
        await click("Refresh");
      } finally {
        detachRefresh = false;
      }
      assert.equal(reads, beforeReads + 1, "native Refresh admitted the held read");
      await entered.promise;
      assert.equal(heldReads.length, 1);
      const held = heldReads.pop();
      assert.ok(held);
      return {
        deliver: () => result.resolve(saved()),
        complete: async () => {
          await held.observed;
          await held.completion;
          await renderer.user.idle();
        },
      };
    }
    await renderer.user.idle();
    for (const change of [
      { submissionId: "another-submission" },
      { profileId: "another-profile" },
      { identity: { ...initial.identity, runtimeId: "another-runtime" } },
      { identity: { ...initial.identity, historyId: "another-history" } },
      { identity: { ...initial.identity, sessionId: "another-session" } },
      { connection: "another-account-connection" },
      { generation: "2" },
      { connected: false },
    ]) {
      const late = await startDelayed();
      current = { ...initial, ...change };
      view.update(current);
      late.deliver();
      await late.complete();
      assert.ok(!capture().includes("first-call"));
      current = initial;
      view.update(current);
      await renderer.user.idle();
    }
    const closing = await startDelayed();
    try {
      await click("Close");
      assert.equal(closes, 1, "native Close precedes the late response");
      assert.equal(renderer.screen.queryByRole("button", { name: "Close" }), null);
    } finally {
      closing.deliver();
      await closing.complete();
    }
    assert.equal(closes, 1);
    assert.ok(!capture().includes("first-call"));
    view.update(initial);
    await renderer.user.idle();
    response = async () => saved();
    await click("Refresh");
    assert.ok(capture().includes("first-call"), "permitted control still reads after reopening");
    view.update({ ...initial, connected: false });
    await renderer.user.idle();
    const beforeDisconnected = reads;
    await click("Refresh");
    assert.equal(reads, beforeDisconnected);
    assert.ok(!capture().includes("first-call"));
    view.update(initial);
    await renderer.user.idle();
    const disposal = await startDelayed();
    const revision = view.source.getSnapshot();
    view.dispose();
    disposal.deliver();
    await disposal.complete();
    view.update(initial);
    assert.equal(view.source.getSnapshot(), revision);
  },
);

void test(
  "saved usage controls stay owned by their instance and selection epoch",
  { timeout: 60_000 },
  async (t) => {
    let firstReads = 0;
    let secondReads = 0;
    let captured: UIActionContext | undefined;
    const first = createSavedUsageView(
      initial,
      {
        getSessionUsage: async () => {
          firstReads++;
          return saved();
        },
      },
      () => {},
    );
    const second = createSavedUsageView(
      initial,
      {
        getSessionUsage: async () => {
          secondReads++;
          return saved();
        },
      },
      () => {},
    );
    const { renderer: firstRenderer, registry: firstRegistry } = renderViewSpied(
      first.source,
      { viewport: { columns: 120, rows: 45 } },
      (commandId, handler) =>
        baseCommandId(commandId) !== "savedUsage.refresh"
          ? handler
          : (input: UIActionContext) => {
              captured = input;
              return handler(input);
            },
    );
    const { renderer: secondRenderer, registry: secondRegistry } = renderViewSpied(second.source, {
      viewport: { columns: 120, rows: 45 },
    });
    t.after(() => {
      firstRenderer.dispose();
      secondRenderer.dispose();
      first.dispose();
      second.dispose();
    });
    await firstRenderer.user.idle();
    await secondRenderer.user.idle();
    assert.equal(firstReads, 0);
    assert.equal(secondReads, 0);
    assert.ok(
      (
        await firstRenderer.user.clickTarget(
          firstRenderer.screen.getByRole("button", { name: "Refresh" }),
        )
      ).ok,
    );
    await firstRenderer.user.idle();
    assert.equal(firstReads, 1);
    assert.ok(firstRenderer.screen.captureText().includes("first-call"));
    assert.ok(captured);
    const oldAction = captured;
    await secondRegistry.getHandler(liveCommandId(secondRegistry, "savedUsage.refresh"))?.(
      oldAction,
    );
    await secondRenderer.user.idle();
    assert.equal(secondReads, 0, "another instance cannot reuse an owner's native action target");
    assert.ok(!secondRenderer.screen.captureText().includes("first-call"));
    assert.ok(
      (
        await secondRenderer.user.clickTarget(
          secondRenderer.screen.getByRole("button", { name: "Refresh" }),
        )
      ).ok,
    );
    await secondRenderer.user.idle();
    assert.equal(secondReads, 1, "the second instance's own control remains permitted");
    assert.ok(secondRenderer.screen.captureText().includes("first-call"));
    first.update({ ...initial, generation: "next" });
    await firstRenderer.user.idle();
    await firstRegistry.getHandler(liveCommandId(firstRegistry, "savedUsage.refresh"))?.(oldAction);
    await firstRenderer.user.idle();
    assert.equal(firstReads, 1, "a prior epoch's action target cannot fetch for the new selection");
    assert.ok(!firstRenderer.screen.captureText().includes("first-call"));
    assert.ok(
      (
        await firstRenderer.user.clickTarget(
          firstRenderer.screen.getByRole("button", { name: "Refresh" }),
        )
      ).ok,
    );
    await firstRenderer.user.idle();
    assert.equal(firstReads, 2, "the current epoch's native control remains permitted");
    assert.ok(firstRenderer.screen.captureText().includes("first-call"));
  },
);

for (const presentation of ["Full", "Minimal"] as const) {
  void test(`${presentation} subscription usage distinguishes reported reset unavailable and hidden`, async () => {
    let subscription: SubscriptionObservation | undefined = {
      usage: {
        observedAt: "2026-10-23T10:00:00.000Z",
        windows: [
          {
            name: "five-hour",
            usedPercent: 42,
            resetsAt: "2026-10-23T18:00:00.000Z",
            windowMinutes: 300,
          },
        ],
      },
    };
    const view = createSavedUsageView(
      initial,
      {
        getSessionUsage: async () => ({
          identity: initial.identity,
          profileId: initial.profileId,
          submissionId: initial.submissionId,
          status: "unknown",
          calls: [],
        }),
        getSubscriptionUsage: async () => subscription,
      },
      () => {},
      undefined,
      undefined,
      () => Date.parse("2026-10-23T10:02:00.000Z"),
    );
    const renderer = renderView(view.source, {
      viewport: {
        columns: presentation === "Full" ? 110 : 80,
        rows: presentation === "Full" ? 40 : 24,
      },
    });
    try {
      await renderer.user.idle();
      await activateButton(renderer, "Refresh", "keyboard");
      assert.match(
        packedText(renderer.screen.captureText()),
        /42%used;reset2026-10-23T18:00:00.000Z/,
      );
      subscription = { usage: undefined };
      await activateButton(renderer, "Refresh", "pointer");
      assert.match(renderer.screen.captureText(), /Subscription usage unavailable/);
      subscription = undefined;
      await activateButton(renderer, "Refresh", "keyboard");
      assert.doesNotMatch(renderer.screen.captureText(), /Subscription usage/);
    } finally {
      assert.equal(renderer.dispose().ok, true);
      view.dispose();
    }
  });
}

const allowance: SubscriptionObservation = {
  usage: {
    observedAt: "2026-10-29T10:00:00.000Z",
    windows: [
      {
        name: "five-hour",
        usedPercent: 42,
        resetsAt: "2026-10-29T15:00:00.000Z",
        windowMinutes: 300,
      },
    ],
  },
};

for (const scenario of [
  "stale allowance displays observation age",
  "failed refresh retains stale allowance and error",
  "unknown API spend stays unknown",
  "known API spend matches saved receipts",
] as const) {
  void test(scenario, { timeout: 60_000 }, async (t) => {
    let failed = false;
    let receiptsFailed = false;
    let now = Date.parse("2026-10-29T10:02:00.000Z");
    const known = scenario === "known API spend matches saved receipts";
    const call = reportedUsage("chat-completions", 1, {
      provider: "openrouter-chat-completions",
      usage: { prompt_tokens: 12, ...(known ? { cost: 0.00012 } : {}) },
    });
    const receipt = parseUsageReadback({
      identity: initial.identity,
      profileId: initial.profileId,
      submissionId: initial.submissionId,
      status: "available",
      calls: [
        {
          effectId: "spend-call",
          resultSequence: "2",
          outcome: "completed",
          usageStatus: "available",
          call,
        },
        ...(known
          ? [
              {
                effectId: "unknown-spend-call",
                resultSequence: "3",
                outcome: "completed",
                usageStatus: "available",
                call: reportedUsage("chat-completions", 2, { usage: { prompt_tokens: 2 } }),
              },
            ]
          : []),
      ],
    });
    assert.ok(receipt);
    const view = createSavedUsageView(
      initial,
      {
        getSessionUsage: async () => {
          if (receiptsFailed) throw new Error("offline");
          return receipt;
        },
        getSubscriptionUsage: async () => {
          if (failed) throw new Error("offline");
          return allowance;
        },
      },
      () => {},
      undefined,
      undefined,
      () => now,
    );
    const renderer = renderView(view.source, {
      viewport: { columns: 120, rows: 80 },
    });
    t.after(() => {
      renderer.dispose();
      view.dispose();
    });
    await renderer.user.idle();
    await activateButton(renderer, "Refresh", "pointer");
    const capture = () => flowText(renderer.screen.captureText());
    if (scenario === "stale allowance displays observation age") {
      assert.match(capture(), /stale snapshot; age 120 s/u);
      assert.match(capture(), /observed 2026-10-29T10:00:00.000Z/u);
      assert.match(capture(), /42% used/u);
    } else if (scenario === "failed refresh retains stale allowance and error") {
      failed = true;
      now = Date.parse("2026-10-29T15:01:00.000Z");
      await activateButton(renderer, "Refresh", "pointer");
      assert.doesNotMatch(capture(), /42% used/u);
      assert.match(capture(), /reset 2026-10-29T15:00:00.000Z has passed/u);
      assert.match(capture(), /current usage unknown until a new observation/u);
      assert.match(capture().replace(/\s/gu, ""), /observed2026-10-29T10:00:00.000Z/u);
      assert.match(capture(), /stale; refresh failed/u);
      assert.match(capture(), /age 18060 s/u);
      receiptsFailed = true;
      now = Date.parse("2026-10-29T15:02:00.000Z");
      await activateButton(renderer, "Refresh", "pointer");
      assert.match(capture(), /Saved receipts refresh failed/u);
      assert.match(capture(), /stale; refresh failed/u);
      assert.match(capture(), /age 18120 s/u);
      assert.match(capture().replace(/\s/gu, ""), /observed2026-10-29T10:00:00.000Z/u);
      assert.doesNotMatch(capture(), /42% used/u);
    } else if (known) {
      assert.equal(receipt.calls[0]?.call.costUsd, 0.00012);
      assert.match(capture(), /Provider-reported API spend \(USD\): 0.00012/u);
      assert.match(capture(), /Saved request API spend \(USD\): 0.00012/u);
      assert.match(capture(), /partial; missing receipt spend unknown/u);
    } else {
      assert.match(capture(), /Provider-reported API spend \(USD\): unknown/u);
      assert.match(capture(), /Saved request API spend \(USD\): unknown/u);
      assert.doesNotMatch(capture(), /API spend \(USD\): 0/u);
    }
  });
}
