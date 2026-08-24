import { describe, expect, it } from "vitest";

import { View, type UIActionContext } from "@sytui/jsx";
import {
  MAX_QUESTION_TEXT_LENGTH,
  QuestionQueueController,
  type Controller,
  type ControllerSetMap,
  type ControllerSnapshot,
} from "@sytui/controllers";
import type { SceneSnapshot } from "@sytui/spec";

import {
  ControllerSet,
  ListController,
  QuestionQueue,
  createActionRegistry,
  createControllerSetActionHandler,
  dispatchControllerSetAction,
  type ControllerActionMap,
} from "../src/index.ts";
import { nodeForCommand, projectUi } from "./helpers.ts";

type ControllerSetMapForTest = { readonly files: ListController };

function actionContext(
  inputRoute: UIActionContext["inputRoute"],
  overrides: Partial<UIActionContext> = {},
): UIActionContext {
  return {
    nodeId: "files",
    actionId: "plan",
    commandId: "files.open",
    inputRoute,
    ...(inputRoute === "keyboard" ? { key: "Enter" } : { gesture: "activate", button: "primary" }),
    ...overrides,
  };
}

function nodeForAction(scene: SceneSnapshot, commandId: string): SceneSnapshot["nodes"][number] {
  const node = scene.nodes.find((candidate) =>
    candidate.bindings.some((binding) => binding.commandId === commandId),
  );
  if (node === undefined) throw new Error(`missing action node ${commandId}`);
  return node;
}

function bindingForAction(
  node: SceneSnapshot["nodes"][number],
  commandId: string,
): SceneSnapshot["nodes"][number]["bindings"][number] {
  const binding = node.bindings.find((candidate) => candidate.commandId === commandId);
  if (binding === undefined) throw new Error(`missing action binding ${commandId}`);
  return binding;
}

function nodeForActionTitle(
  scene: SceneSnapshot,
  commandId: string,
  title: string,
): SceneSnapshot["nodes"][number] {
  const node = scene.nodes.find((candidate) =>
    candidate.bindings.some(
      (binding) => binding.commandId === commandId && binding.title === title,
    ),
  );
  if (node === undefined) throw new Error(`missing action ${commandId} titled ${title}`);
  return node;
}

describe("@sytui/ui controller action helpers", () => {
  it("uses one command map for equivalent keyboard and pointer actions", () => {
    const keyboardController = new ListController({
      items: [
        { id: "readme", label: "README" },
        { id: "plan", label: "PLAN" },
      ],
    });
    const pointerController = new ListController({
      items: [
        { id: "readme", label: "README" },
        { id: "plan", label: "PLAN" },
      ],
    });
    const keyboardSet = new ControllerSet({ files: keyboardController });
    const pointerSet = new ControllerSet({ files: pointerController });
    const actions = { "files.open": "files" } as const;

    const keyboard = dispatchControllerSetAction(keyboardSet, actions, actionContext("keyboard"));
    const pointer = dispatchControllerSetAction(pointerSet, actions, actionContext("pointer"));

    expect(keyboard).toMatchObject({
      ok: true,
      value: { commandId: "selection.select", snapshot: { activeIndex: 1 } },
    });
    expect(pointer).toMatchObject({
      ok: true,
      value: { commandId: "selection.select", snapshot: { activeIndex: 1 } },
    });
    expect(keyboardController.snapshot).toEqual(pointerController.snapshot);
  });

  it("returns typed failures for an unmapped public command", () => {
    const set = new ControllerSet({
      files: new ListController({ items: [{ id: "readme", label: "README" }] }),
    });
    const result = dispatchControllerSetAction(set, {}, actionContext("programmatic"));

    expect(result).toMatchObject({
      ok: false,
      error: {
        code: "controller-invalid-input",
        operation: "controller-action.route",
        received: ["files.open"],
      },
    });
  });

  it("returns a typed failure for a forged controller name", () => {
    const set: ControllerSet = new ControllerSet({
      files: new ListController({ items: [{ id: "readme", label: "README" }] }),
    });
    const actions = { "files.open": "missing" };

    const result = dispatchControllerSetAction(set, actions, actionContext("programmatic"));
    expect(result).toMatchObject({
      ok: false,
      error: {
        code: "controller-invalid-input",
        operation: "controller-action.controller",
        received: ["missing"],
      },
    });
  });

  it.each(["__proto__", "constructor", "toString"])(
    "rejects reserved controller names in action maps: %s",
    (name) => {
      const set = new ControllerSet<ControllerSetMap>({
        files: new ListController({ items: [{ id: "readme", label: "README" }] }),
      });
      const actions: ControllerActionMap<ControllerSetMap> = { "files.open": name };

      const result = dispatchControllerSetAction(set, actions, actionContext("programmatic"));
      expect(result).toMatchObject({
        ok: false,
        error: {
          code: "controller-invalid-input",
          operation: "controller-action.controller",
          received: [name],
          redacted: true,
        },
      });
      expect(set.dispose()).toMatchObject({ ok: true });
    },
  );

  it("does not accept inherited action-map entries", () => {
    const set = new ControllerSet({
      files: new ListController({ items: [{ id: "readme", label: "README" }] }),
    });
    const inherited: ControllerActionMap<ControllerSetMapForTest> = {};
    Object.setPrototypeOf(inherited, { "files.open": "files" });

    const result = dispatchControllerSetAction(set, inherited, actionContext("programmatic"));
    expect(result).toMatchObject({
      ok: false,
      error: {
        code: "controller-invalid-input",
        operation: "controller-action.route",
        received: ["files.open"],
        redacted: true,
      },
    });
    expect(set.dispose()).toMatchObject({ ok: true });
  });

  it("routes own prototype-shaped action and controller names", () => {
    const controller = new ListController({
      items: [
        { id: "readme", label: "README" },
        { id: "plan", label: "PLAN" },
      ],
    });
    const controllers: Record<string, ListController> = {};
    Object.defineProperty(controllers, "constructor", {
      enumerable: true,
      value: controller,
    });
    const set = new ControllerSet(controllers);
    const actions: ControllerActionMap<ControllerSetMap> = {};
    Object.defineProperty(actions, "__proto__", {
      enumerable: true,
      value: "constructor",
    });

    const result = dispatchControllerSetAction(
      set,
      actions,
      actionContext("programmatic", { commandId: "__proto__" }),
    );

    expect(result).toMatchObject({
      ok: true,
      value: { commandId: "selection.select", snapshot: { activeIndex: 1 } },
    });
    expect(controller.snapshot.activeIndex).toBe(1);
    expect(set.dispose()).toMatchObject({ ok: true });
  });

  it("keeps malformed action-map descriptors inside the typed failure boundary", () => {
    const controller = new ListController({ items: [{ id: "readme", label: "README" }] });
    const set = new ControllerSet({ files: controller });
    const target = { "files.open": "files" } as const;
    const actions: ControllerActionMap<ControllerSetMapForTest> = new Proxy(target, {
      getOwnPropertyDescriptor() {
        throw new Error("descriptor failed");
      },
    });

    const result = dispatchControllerSetAction(set, actions, actionContext("programmatic"));

    expect(result).toMatchObject({
      ok: false,
      error: {
        code: "controller-invalid-input",
        operation: "controller-action.route",
        redacted: true,
      },
    });
    expect(set.dispose()).toMatchObject({ ok: true });
  });

  it("redacts a throwing caller-owned controller dispatch", () => {
    const snapshot: ControllerSnapshot = Object.freeze({ revision: 0n, status: "active" });
    const controller: Controller<ControllerSnapshot> = {
      snapshot,
      listenerFailure: null,
      subscribe: () => () => undefined,
      dispatch: () => {
        throw new Error("dispatch failed");
      },
      dispose: () => ({ ok: true, value: null }),
    };
    const set = new ControllerSet({ files: controller });

    const result = dispatchControllerSetAction(
      set,
      { "files.open": "files" },
      actionContext("programmatic"),
    );

    expect(result).toMatchObject({
      ok: false,
      error: {
        code: "controller-invalid-input",
        operation: "controller-set.dispatch",
        redacted: true,
      },
    });
    expect(set.dispose()).toMatchObject({ ok: true });
  });

  it("reports successful dispatches through a registered action handler", async () => {
    const controller = new ListController({
      items: [
        { id: "readme", label: "README" },
        { id: "plan", label: "PLAN" },
      ],
    });
    const set = new ControllerSet({ files: controller });
    const handler = createControllerSetActionHandler(set, { "files.open": "files" });
    const registry = createActionRegistry();
    const scene = projectUi(
      View({
        id: "files",
        bindings: [{ actionId: "plan", commandId: "files.open" }],
      }),
    );
    const node = nodeForCommand(scene, "files.open");

    expect(registry.register("files.open", handler)).toMatchObject({ ok: true });
    await expect(
      registry.dispatch(scene, node.id, {
        kind: "pointer",
        gesture: "activate",
        button: "primary",
      }),
    ).resolves.toMatchObject({
      ok: true,
      value: { commandId: "files.open", inputRoute: "pointer" },
    });
    expect(controller.snapshot.activeIndex).toBe(1);
  });

  it("dispatches a question option through the registered action handler", async () => {
    const controller = new QuestionQueueController({
      pending: [
        {
          id: "plan",
          questions: [
            {
              question: "Which plan?",
              options: [{ label: "fast" }, { label: "safe" }],
            },
          ],
        },
      ],
      instanceTokenFactory: () => "question-token",
    });
    const set = new ControllerSet({ questions: controller });
    const registry = createActionRegistry();
    const scene = projectUi(QuestionQueue({ id: "questions", controller, columns: 80 }));
    const node = nodeForAction(scene, "question.select");

    expect(
      registry.register(
        "question.select",
        createControllerSetActionHandler(set, { "question.select": "questions" }),
      ),
    ).toMatchObject({ ok: true });
    expect(
      registry.register(
        "question.reply",
        createControllerSetActionHandler(set, { "question.reply": "questions" }),
      ),
    ).toMatchObject({ ok: true });
    await expect(
      registry.dispatch(scene, node.id, {
        kind: "pointer",
        gesture: "activate",
        button: "primary",
      }),
    ).resolves.toMatchObject({ ok: true });
    expect(controller.snapshot).toMatchObject({
      pending: [{ id: "plan" }],
      history: [],
      drafts: [{ id: "plan", answers: [["fast"]] }],
    });
    await expect(
      registry.dispatch(scene, nodeForAction(scene, "question.reply").id, {
        kind: "pointer",
        gesture: "activate",
        button: "primary",
      }),
    ).resolves.toMatchObject({ ok: true });
    expect(controller.snapshot).toMatchObject({
      pending: [],
      history: [{ id: "plan", answers: [["fast"]], resolution: "replied" }],
    });
  });

  it("does not resolve a multi-question request from one option action", async () => {
    const controller = new QuestionQueueController({
      pending: [
        {
          id: "plan",
          questions: [
            {
              question: "Which plan?",
              custom: false,
              options: [{ label: "fast" }, { label: "safe" }],
            },
            {
              question: "Which scope?",
              custom: false,
              options: [{ label: "small" }, { label: "large" }],
            },
          ],
        },
        {
          id: "other",
          questions: [
            {
              question: "Which mode?",
              custom: false,
              options: [{ label: "local" }, { label: "remote" }],
            },
          ],
        },
      ],
      instanceTokenFactory: () => "question-token",
    });
    const set = new ControllerSet({ questions: controller });
    const registry = createActionRegistry();
    const scene = projectUi(QuestionQueue({ id: "questions", controller, columns: 80 }));
    const node = nodeForAction(scene, "question.select");

    expect(
      registry.register(
        "question.select",
        createControllerSetActionHandler(set, { "question.select": "questions" }),
      ),
    ).toMatchObject({ ok: true });
    await expect(
      registry.dispatch(scene, node.id, {
        kind: "pointer",
        gesture: "activate",
        button: "primary",
      }),
    ).resolves.toMatchObject({ ok: true });
    expect(controller.snapshot.pending.map((request) => request.id)).toEqual(["plan", "other"]);
    expect(controller.snapshot.history).toHaveLength(0);
    expect(controller.snapshot.drafts[0]?.answers).toEqual([["fast"], []]);
  });

  it("accepts a multi-question option only with complete answers", async () => {
    const controller = new QuestionQueueController({
      pending: [
        {
          id: "plan",
          questions: [
            {
              question: "Which plan?",
              custom: false,
              options: [{ label: "fast" }, { label: "safe" }],
            },
            {
              question: "Which scope?",
              custom: false,
              options: [{ label: "small" }, { label: "large" }],
            },
          ],
        },
        {
          id: "other",
          questions: [
            {
              question: "Which mode?",
              custom: false,
              options: [{ label: "local" }, { label: "remote" }],
            },
          ],
        },
      ],
      instanceTokenFactory: () => "question-token",
    });
    const set = new ControllerSet({ questions: controller });
    const registry = createActionRegistry();
    const scene = projectUi(QuestionQueue({ id: "questions", controller, columns: 80 }));
    const node = nodeForAction(scene, "question.select");

    expect(
      registry.register(
        "question.select",
        createControllerSetActionHandler(set, { "question.select": "questions" }, () => ({
          answers: [["fast"], ["small"]],
        })),
      ),
    ).toMatchObject({ ok: true });
    await expect(
      registry.dispatch(scene, node.id, {
        kind: "pointer",
        gesture: "activate",
        button: "primary",
      }),
    ).resolves.toMatchObject({ ok: true });
    expect(controller.snapshot.pending.map((request) => request.id)).toEqual(["other"]);
    expect(controller.snapshot.history[0]?.answers).toEqual([["fast"], ["small"]]);
  });

  it("toggles a multi-select request without resolving it", async () => {
    const controller = new QuestionQueueController({
      pending: [
        {
          id: "plan",
          questions: [
            {
              question: "Which plans?",
              multiple: true,
              custom: false,
              options: [{ label: "fast" }, { label: "safe" }],
            },
          ],
        },
      ],
      instanceTokenFactory: () => "question-token",
    });
    const set = new ControllerSet({ questions: controller });
    const registry = createActionRegistry();
    const scene = projectUi(QuestionQueue({ id: "questions", controller, columns: 80 }));
    const node = nodeForAction(scene, "question.select");

    expect(
      registry.register(
        "question.select",
        createControllerSetActionHandler(set, { "question.select": "questions" }),
      ),
    ).toMatchObject({ ok: true });
    await expect(
      registry.dispatch(scene, node.id, {
        kind: "pointer",
        gesture: "activate",
        button: "primary",
      }),
    ).resolves.toMatchObject({ ok: true });
    expect(controller.snapshot.pending).toHaveLength(1);
    expect(controller.snapshot.history).toHaveLength(0);
    expect(controller.snapshot.drafts[0]?.answers).toEqual([["fast"]]);
  });

  it("composes multi-question drafts through canonical keyboard and pointer actions", async () => {
    const controller = new QuestionQueueController({
      pending: [
        {
          id: "plan",
          questions: [
            {
              question: "Which plan?",
              custom: false,
              options: [{ label: "fast" }, { label: "safe" }],
            },
            {
              question: "Which scope?",
              custom: false,
              options: [{ label: "small" }, { label: "large" }],
            },
          ],
        },
      ],
      instanceTokenFactory: () => "question-token",
    });
    const set = new ControllerSet({ questions: controller });
    const registry = createActionRegistry();
    const scene = projectUi(QuestionQueue({ id: "questions", controller, columns: 80 }));
    const fast = nodeForActionTitle(scene, "question.select", "select fast");
    const small = nodeForActionTitle(scene, "question.select", "select small");
    const fastBinding = bindingForAction(fast, "question.select");
    expect(fastBinding.actionId).toMatch(/^[0-9]+$/u);
    expect(fastBinding.actionId).not.toContain("question:");

    expect(
      registry.register(
        "question.select",
        createControllerSetActionHandler(set, { "question.select": "questions" }),
      ),
    ).toMatchObject({ ok: true });
    expect(
      registry.register(
        "question.reply",
        createControllerSetActionHandler(set, { "question.reply": "questions" }),
      ),
    ).toMatchObject({ ok: true });
    await expect(
      registry.dispatch(scene, fast.id, { kind: "keyboard", key: "Enter" }),
    ).resolves.toMatchObject({ ok: true, value: { inputRoute: "keyboard" } });
    await expect(
      registry.dispatch(scene, small.id, {
        kind: "pointer",
        gesture: "activate",
        button: "primary",
      }),
    ).resolves.toMatchObject({ ok: true, value: { inputRoute: "pointer" } });
    expect(controller.snapshot.drafts[0]?.answers).toEqual([["fast"], ["small"]]);
    await expect(
      registry.dispatch(scene, nodeForAction(scene, "question.reply").id, {
        kind: "keyboard",
        key: "Enter",
      }),
    ).resolves.toMatchObject({ ok: true, value: { inputRoute: "keyboard" } });
    expect(controller.snapshot.history[0]?.answers).toEqual([["fast"], ["small"]]);
  });

  it("composes and resolves multi-select drafts with keyboard and pointer parity", async () => {
    const controller = new QuestionQueueController({
      pending: [
        {
          id: "plan",
          questions: [
            {
              question: "Which plans?",
              multiple: true,
              custom: false,
              options: [{ label: "fast" }, { label: "safe" }],
            },
          ],
        },
      ],
      instanceTokenFactory: () => "question-token",
    });
    const set = new ControllerSet({ questions: controller });
    const registry = createActionRegistry();
    const scene = projectUi(QuestionQueue({ id: "questions", controller, columns: 80 }));
    const fast = nodeForActionTitle(scene, "question.select", "select fast");
    const safe = nodeForActionTitle(scene, "question.select", "select safe");

    expect(
      registry.register(
        "question.select",
        createControllerSetActionHandler(set, { "question.select": "questions" }),
      ),
    ).toMatchObject({ ok: true });
    expect(
      registry.register(
        "question.reply",
        createControllerSetActionHandler(set, { "question.reply": "questions" }),
      ),
    ).toMatchObject({ ok: true });
    await expect(
      registry.dispatch(scene, fast.id, { kind: "keyboard", key: "Enter" }),
    ).resolves.toMatchObject({ ok: true });
    await expect(
      registry.dispatch(scene, safe.id, {
        kind: "pointer",
        gesture: "activate",
        button: "primary",
      }),
    ).resolves.toMatchObject({ ok: true });
    expect(controller.snapshot.pending).toHaveLength(1);
    expect(controller.snapshot.history).toHaveLength(0);
    expect(controller.snapshot.drafts[0]?.answers).toEqual([["fast", "safe"]]);
    await expect(
      registry.dispatch(scene, nodeForAction(scene, "question.reply").id, {
        kind: "keyboard",
        key: "Enter",
      }),
    ).resolves.toMatchObject({ ok: true });
    expect(controller.snapshot.history[0]?.answers).toEqual([["fast", "safe"]]);
  });

  it("preserves earlier drafts when a canonical multi-question custom action replies", async () => {
    const controller = new QuestionQueueController({
      pending: [
        {
          id: "plan",
          questions: [
            {
              question: "Which plans?",
              multiple: true,
              custom: false,
              options: [{ label: "fast" }, { label: "safe" }],
            },
            {
              question: "Which scope?",
              custom: true,
              options: [{ label: "small" }, { label: "large" }],
            },
          ],
        },
      ],
      instanceTokenFactory: () => "question-token",
    });
    const set = new ControllerSet({ questions: controller });
    const registry = createActionRegistry();
    const scene = projectUi(QuestionQueue({ id: "questions", controller, columns: 80 }));
    const fast = nodeForActionTitle(scene, "question.select", "select fast");
    const custom = nodeForActionTitle(scene, "question.custom", "type a custom answer");
    const customBinding = bindingForAction(custom, "question.custom");
    expect(customBinding.actionId).toMatch(/^[0-9]+$/u);

    expect(
      registry.register(
        "question.select",
        createControllerSetActionHandler(set, { "question.select": "questions" }),
      ),
    ).toMatchObject({ ok: true });
    expect(
      registry.register(
        "question.custom",
        createControllerSetActionHandler(set, { "question.custom": "questions" }, () => ({
          text: "custom scope",
        })),
      ),
    ).toMatchObject({ ok: true });
    await expect(
      registry.dispatch(scene, fast.id, {
        kind: "pointer",
        gesture: "activate",
        button: "primary",
      }),
    ).resolves.toMatchObject({ ok: true });
    expect(controller.snapshot.drafts[0]?.answers).toEqual([["fast"], []]);
    await expect(
      registry.dispatch(scene, custom.id, { kind: "keyboard", key: "Enter" }),
    ).resolves.toMatchObject({ ok: true });
    expect(controller.snapshot.history[0]?.answers).toEqual([["fast"], ["custom scope"]]);
  });

  it("passes bounded custom question text from a registry resolver", async () => {
    const controller = new QuestionQueueController({
      pending: [
        {
          id: "plan",
          questions: [
            {
              question: "Which plan?",
              options: [{ label: "fast" }, { label: "safe" }],
              custom: true,
            },
          ],
        },
      ],
      instanceTokenFactory: () => "question-token",
    });
    const set = new ControllerSet({ questions: controller });
    const registry = createActionRegistry();
    const scene = projectUi(QuestionQueue({ id: "questions", controller, columns: 80 }));
    const node = nodeForAction(scene, "question.custom");
    expect(
      registry.register(
        "question.custom",
        createControllerSetActionHandler(set, { "question.custom": "questions" }, () => ({
          text: "custom plan",
        })),
      ),
    ).toMatchObject({ ok: true });
    await expect(
      registry.dispatch(scene, node.id, {
        kind: "pointer",
        gesture: "activate",
        button: "primary",
      }),
    ).resolves.toMatchObject({ ok: true });
    expect(controller.snapshot.history[0]?.answers).toEqual([["custom plan"]]);
  });

  it("maps oversized question payloads to a typed controller failure", () => {
    const controller = new QuestionQueueController({
      pending: [
        {
          id: "plan",
          questions: [
            {
              question: "Which plan?",
              options: [{ label: "fast" }, { label: "safe" }],
              custom: true,
            },
          ],
        },
      ],
      instanceTokenFactory: () => "question-token",
    });
    const set = new ControllerSet({ questions: controller });
    const scene = projectUi(QuestionQueue({ id: "questions", controller, columns: 80 }));
    const node = nodeForAction(scene, "question.custom");
    const binding = bindingForAction(node, "question.custom");

    const result = dispatchControllerSetAction(
      set,
      { "question.custom": "questions" },
      {
        nodeId: node.id,
        actionId: binding.actionId,
        commandId: "question.custom",
        inputRoute: "programmatic",
      },
      { text: "x".repeat(MAX_QUESTION_TEXT_LENGTH + 1) },
    );
    expect(result).toMatchObject({
      ok: false,
      error: {
        code: "controller-invalid-input",
        operation: "controller-action.question",
        redacted: true,
      },
    });
    expect(controller.snapshot.pending).toHaveLength(1);
  });

  it("rejects a valid mapped command after the set is disposed", () => {
    const controller = new ListController({
      items: [
        { id: "readme", label: "README" },
        { id: "plan", label: "PLAN" },
      ],
    });
    const set = new ControllerSet({ files: controller });
    const actions = { "files.open": "files" } as const;

    expect(set.dispose()).toMatchObject({ ok: true });
    const result = dispatchControllerSetAction(set, actions, actionContext("programmatic"), {
      commandId: "selection.next",
    });

    expect(result).toMatchObject({
      ok: false,
      error: { code: "controller-disposed", operation: "controller-set.dispatch" },
    });
    expect(controller.snapshot.activeIndex).toBe(0);
  });

  it("reports disposed controller failures through the action registry", async () => {
    const controller = new ListController({
      items: [{ id: "readme", label: "README" }],
    });
    const set = new ControllerSet({ files: controller });
    const registry = createActionRegistry();
    const scene = projectUi(
      View({
        id: "files",
        bindings: [{ commandId: "files.open" }],
      }),
    );
    const node = nodeForCommand(scene, "files.open");
    expect(
      registry.register(
        "files.open",
        createControllerSetActionHandler(set, { "files.open": "files" }),
      ),
    ).toMatchObject({ ok: true });
    expect(set.dispose()).toMatchObject({ ok: true });
    await expect(
      registry.dispatch(scene, node.id, { kind: "programmatic", commandId: "files.open" }),
    ).resolves.toMatchObject({
      ok: false,
      error: { code: "action-handler-failed", operation: "action.dispatch" },
    });
  });

  it("reports an invalid command map through the action registry", async () => {
    const set = new ControllerSet({
      files: new ListController({ items: [{ id: "readme", label: "README" }] }),
    });
    const registry = createActionRegistry();
    const scene = projectUi(
      View({
        id: "files",
        bindings: [{ commandId: "files.open" }],
      }),
    );
    const node = nodeForCommand(scene, "files.open");
    expect(
      registry.register("files.open", createControllerSetActionHandler(set, {})),
    ).toMatchObject({ ok: true });

    await expect(
      registry.dispatch(scene, node.id, { kind: "programmatic", commandId: "files.open" }),
    ).resolves.toMatchObject({
      ok: false,
      error: { code: "action-handler-failed", operation: "action.dispatch" },
    });
  });
});
