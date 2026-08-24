import { createActionRegistry, renderElement } from "@sytui/jsx";
import { TextInputController } from "@sytui/controllers";
import { describe, expect, it } from "vitest";

import {
  MAX_SECRET_INPUT_LENGTH,
  SecretInput,
  type SecretInputProps,
} from "../src/secret-input.ts";
import { childAt, dispatchPair, projectUi } from "./helpers.ts";

describe("@sytui/ui SecretInput", () => {
  it("masks the visual value and redacts the semantic value", () => {
    const secret = "s3cr3t-value";
    const input = SecretInput({ id: "password", label: "Password", value: secret });
    const field = childAt(input, 0);

    expect(field.props.value).toBe("*".repeat(secret.length));
    expect(JSON.stringify(input)).not.toContain(secret);
    expect(field.props.semantics).toMatchObject({
      role: "textbox",
      name: "Password",
      sensitive: true,
      state: { disabled: false },
    });
    expect(field.props).not.toHaveProperty("semantics.value");

    const scene = projectUi(input);
    const semantic = scene.nodes.find((node) => node.semantics?.role === "textbox");
    expect(semantic).toMatchObject({ semantics: { sensitive: true } });
    expect(JSON.stringify(scene)).not.toContain(secret);
  });

  it("uses the controller value without serializing plaintext and keeps copy/cut denied", () => {
    const secret = "controller-secret";
    const controller = new TextInputController({ value: secret });
    const input = SecretInput({ controller });
    const field = childAt(input, 0);

    expect(field.props.value).toBe("*".repeat(secret.length));
    expect(field.props.bindings).toEqual(
      expect.arrayContaining([expect.objectContaining({ commandId: "secret-input.focus" })]),
    );
    expect(field.props.bindings).not.toEqual(
      expect.arrayContaining([
        expect.objectContaining({ commandId: "secret-input.copy", disabled: false }),
        expect.objectContaining({ commandId: "secret-input.cut", disabled: false }),
      ]),
    );
    expect(JSON.stringify(input)).not.toContain(secret);
  });

  it("adds explicit clipboard capabilities while retaining keyboard and pointer reveal parity", async () => {
    const input = SecretInput({
      id: "token",
      value: "abc",
      allowCopy: true,
      allowCut: true,
      revealMode: "toggle",
    });
    const field = childAt(input, 0);
    const reveal = childAt(input, 1);

    expect(field.props.bindings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          commandId: "secret-input.copy",
          keyboardRoutes: [{ keys: ["Control+C"] }],
          pointerRoutes: [{ gesture: "context", button: "secondary" }],
        }),
        expect.objectContaining({
          commandId: "secret-input.cut",
          keyboardRoutes: [{ keys: ["Control+X"] }],
          pointerRoutes: [{ gesture: "context", button: "secondary" }],
        }),
      ]),
    );
    expect(reveal.props).toMatchObject({
      semantics: { role: "button", value: "hidden" },
      bindings: [
        {
          commandId: "secret-input.reveal",
          keyboardRoutes: [{ keys: ["Enter"] }, { keys: [" "] }],
          pointerRoutes: [{ gesture: "activate", button: "primary" }],
        },
      ],
    });

    const registry = createActionRegistry();
    expect(registry.register("secret-input.reveal", () => undefined)).toMatchObject({ ok: true });
    const scene = projectUi(input);
    await dispatchPair(registry, scene, "secret-input.reveal", "Enter", "activate", "primary");
  });

  it("fails closed for the legacy hold mode instead of leaving reveal sticky", () => {
    const hidden = SecretInput({ value: "s3cr3t-value", revealMode: "hold" });
    const hiddenReveal = childAt(hidden, 1);
    expect(hiddenReveal.props).toMatchObject({
      label: "show secret",
      bindings: [
        {
          commandId: "secret-input.reveal",
          keyboardRoutes: [{ keys: ["Enter"] }, { keys: [" "] }],
          pointerRoutes: [{ gesture: "activate", button: "primary" }],
        },
      ],
    });

    const shown = SecretInput({ value: "s3cr3t-value", revealMode: "hold", revealed: true });
    expect(childAt(shown, 1).props).toMatchObject({ label: "hide secret" });
    expect(childAt(shown, 0).props.value).toBe("s3cr3t-value");
    expect(childAt(shown, 0).props).not.toHaveProperty("semantics.value");
  });

  it.each([20, 40, 80, 120])("keeps the error surface bounded at %i columns", (columns) => {
    const input = SecretInput({
      label: "Password",
      value: "s3cr3t-value",
      error: "invalid value; try again",
      columns,
    });
    const result = renderElement(input, {
      sessionGeneration: 1n,
      revision: 1n,
      baseRevision: null,
      viewport: { columns, rows: 6 },
    });
    expect(result.ok).toBe(true);
    expect(JSON.stringify(input)).not.toContain("s3cr3t-value");
  });

  it("disables every route and the reveal action when disabled", () => {
    const customBindings: SecretInputProps["bindings"] = [
      {
        commandId: "input.copy",
        keyboardRoutes: [{ keys: ["Control+C"] }],
      },
      {
        commandId: "secret-input.focus",
        keyboardRoutes: [{ keys: ["Enter"] }],
      },
    ];
    const input = SecretInput({
      value: "secret",
      disabled: true,
      bindings: customBindings,
    });
    const field = childAt(input, 0);
    const reveal = childAt(input, 1);

    expect(field.props.bindings).toEqual([
      { commandId: "input.copy", keyboardRoutes: [{ keys: ["Control+C"] }], disabled: true },
      { commandId: "secret-input.focus", keyboardRoutes: [{ keys: ["Enter"] }], disabled: true },
    ]);
    expect(reveal.props).toMatchObject({
      style: { interaction: { disabled: true, focusable: true } },
      bindings: [{ commandId: "secret-input.reveal", disabled: true }],
    });
  });

  it("bounds source units without exposing a long secret", () => {
    const secret = "x".repeat(MAX_SECRET_INPUT_LENGTH + 100);
    const input = SecretInput({ value: secret, maxLength: 32 });
    const field = childAt(input, 0);

    expect(field.props.value).toBe("*".repeat(32));
    expect(JSON.stringify(input)).not.toContain(secret);
  });
});
