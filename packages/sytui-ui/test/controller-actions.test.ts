import { describe, expect, it } from "vitest";

import { View, type UIActionContext } from "@sytui/jsx";
import type { Controller, ControllerSetMap, ControllerSnapshot } from "@sytui/controllers";

import {
  ControllerSet,
  ListController,
  createActionRegistry,
  createControllerSetActionHandler,
  dispatchControllerSetAction,
  type ControllerActionMap,
} from "../src/index.ts";
import { nodeForCommand, projectUi } from "./helpers.ts";

type ControllerSetMapForTest = ControllerSetMap & { readonly files: ListController };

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
      const set = new ControllerSet({
        files: new ListController({ items: [{ id: "readme", label: "README" }] }),
      });
      const actions = { "files.open": name } as ControllerActionMap<ControllerSetMapForTest>;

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
    const actions: ControllerActionMap<ControllerSetMap> = new Proxy(target, {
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
        operation: "controller-action.dispatch",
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
