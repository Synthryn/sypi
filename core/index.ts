/**
 * jardopi-core — the ONE shared library (L1/X1″).
 * Extensions import this via `../../jardopi/core/index.ts`; nothing else is
 * shared between extensions.
 *
 * Transpile diet (T-351): under jiti the first enabled extension transpiles
 * and evals everything this barrel VALUE-exports, so only the light,
 * always-needed modules are re-exported eagerly. The heavy leaf modules
 * (markdown render, llm-child, oauth flows, secrets, credentials, bounder,
 * gate discovery)
 * are re-exported `export type *` — erased at runtime, so their types stay
 * importable from the barrel for free. Code that needs one of their VALUES
 * deep-imports that module directly (e.g. `../../core/markdown.ts`); the
 * boundaries script allowlists exactly those paths. tsc enforces the split:
 * a value import of a type-only re-export is a compile error. The tui barrel
 * applies the same split one tier down (T-357): its heavy rare components
 * (diff, tabs, form, table, scroll, segment, progress, collapsible) are
 * type-only there too, so `export * from "./tui/index.ts"` stays light.
 */
export * from "./board.ts";
export * from "./card.ts";
export * from "./caveman.ts";
export * from "./context-fill.ts";
export * from "./deliver.ts";
export * from "./identity-witness.ts";
export * from "./paths.ts";
export * from "./perm-client.ts";
export * from "./picker.ts";
export * from "./profile.ts";
export * from "./prompt-dump.ts";
export * from "./rtk.ts";
export * from "./session-usage.ts";
export * from "./stale.ts";
export * from "./state.ts";
export * from "./tui/index.ts";
export * from "./usage.ts";
export * from "./width.ts";

// Heavy modules — types only (free); values via allowlisted deep import.
export type * from "./bounder.ts";
export type * from "./credentials.ts";
export type * from "./gate.ts";
export type * from "./llm-child.ts";
export type * from "./markdown.ts";
export type * from "./oauth-code.ts";
export type * from "./oauth-device.ts";
export type * from "./secrets.ts";
