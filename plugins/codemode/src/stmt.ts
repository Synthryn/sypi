import { bindPattern, caught, evalExpr } from "./expr.ts";
import type { Interp } from "./interp.ts";
import { typeError } from "./lib-array.ts";
import { Closure, Fatal, Scope, Thrown, type N, type Value } from "./values.ts";

/** How a statement ended when it did not simply finish. */
export type Completion =
  | { kind: "return"; value: Value }
  | { kind: "break" }
  | { kind: "continue" }
  | undefined;

/** Function declarations are usable from the top of their block. */
function hoist(body: N[], scope: Scope): void {
  for (const node of body)
    if (node.type === "FunctionDeclaration")
      scope.declare((node["id"] as N)["name"] as string, new Closure(node, scope), true);
}
export async function execBlock(it: Interp, body: N[], scope: Scope): Promise<Completion> {
  hoist(body, scope);
  for (const node of body) {
    const done = await execStmt(it, node, scope);
    if (done) return done;
  }
  return undefined;
}

async function declare(it: Interp, node: N, scope: Scope): Promise<void> {
  const kind = node["kind"] as "let" | "const";
  for (const declarator of node["declarations"] as N[]) {
    const init = declarator["init"] as N | null;
    await bindPattern(
      it,
      declarator["id"] as N,
      init ? await evalExpr(it, init, scope) : undefined,
      scope,
      kind,
    );
  }
}

/** A loop body ends the loop on `break`, skips on `continue`, and passes a `return` up. */
const loopStep = (done: Completion): "stop" | Completion | undefined =>
  !done || done.kind === "continue" ? undefined : done.kind === "break" ? "stop" : done;

export async function execStmt(it: Interp, node: N, scope: Scope): Promise<Completion> {
  const wait = it.tick();
  if (wait) await wait;
  switch (node.type) {
    case "ExpressionStatement":
      await evalExpr(it, node["expression"] as N, scope);
      return undefined;
    case "VariableDeclaration":
      await declare(it, node, scope);
      return undefined;
    case "FunctionDeclaration":
    case "EmptyStatement":
      return undefined;
    case "ReturnStatement":
      return {
        kind: "return",
        value: node["argument"] ? await evalExpr(it, node["argument"] as N, scope) : undefined,
      };
    case "BreakStatement":
      return { kind: "break" };
    case "ContinueStatement":
      return { kind: "continue" };
    case "ThrowStatement":
      throw new Thrown(await evalExpr(it, node["argument"] as N, scope));
    case "BlockStatement":
      return execBlock(it, node["body"] as N[], new Scope(scope));
    case "IfStatement":
      return (await evalExpr(it, node["test"] as N, scope))
        ? execStmt(it, node["consequent"] as N, scope)
        : node["alternate"]
          ? execStmt(it, node["alternate"] as N, scope)
          : undefined;
    case "WhileStatement":
    case "DoWhileStatement": {
      let first = node.type === "DoWhileStatement";
      while (first || (await evalExpr(it, node["test"] as N, scope))) {
        first = false;
        const step = loopStep(await execStmt(it, node["body"] as N, new Scope(scope)));
        if (step === "stop") break;
        if (step) return step;
      }
      return undefined;
    }
    case "ForStatement": {
      const outer = new Scope(scope);
      const init = node["init"] as N | null;
      if (init?.type === "VariableDeclaration") await declare(it, init, outer);
      else if (init) await evalExpr(it, init, outer);
      // Each pass owns a copy of the loop variables made before the update, so a closure keeps what it saw.
      const copy = (from: Scope): Scope => {
        const pass = new Scope(scope);
        for (const [name, binding] of from.vars) pass.vars.set(name, { ...binding });
        return pass;
      };
      let current = copy(outer);
      while (!node["test"] || (await evalExpr(it, node["test"] as N, current))) {
        const step = loopStep(await execStmt(it, node["body"] as N, new Scope(current)));
        if (step === "stop") break;
        if (step) return step;
        current = copy(current);
        if (node["update"]) await evalExpr(it, node["update"] as N, current);
      }
      return undefined;
    }
    case "ForOfStatement":
    case "ForInStatement": {
      const subject = await evalExpr(it, node["right"] as N, scope);
      let items: Value[];
      if (node.type === "ForInStatement")
        items = Array.isArray(subject)
          ? subject.map((_x, i) => String(i))
          : typeof subject === "object" && subject !== null
            ? Object.keys(subject)
            : [];
      else if (Array.isArray(subject) || typeof subject === "string" || subject instanceof Set)
        items = Array.from(subject as Iterable<Value>);
      else if (subject instanceof Map) items = [...subject].map(([k, v]) => [k, v]);
      else throw typeError("Value is not iterable");
      const left = node["left"] as N;
      for (let i = 0; i < items.length; i++) {
        const pass = new Scope(scope);
        if (left.type === "VariableDeclaration")
          await bindPattern(
            it,
            (left["declarations"] as N[])[0]?.["id"] as N,
            items[i],
            pass,
            left["kind"] as "let" | "const",
          );
        else await bindPattern(it, left, items[i], pass, "assign");
        const step = loopStep(await execStmt(it, node["body"] as N, pass));
        if (step === "stop") break;
        if (step) return step;
        if (Array.isArray(subject)) items = items.length === subject.length ? items : [...subject];
      }
      return undefined;
    }
    case "SwitchStatement": {
      const value = await evalExpr(it, node["discriminant"] as N, scope);
      const inner = new Scope(scope);
      const cases = node["cases"] as N[];
      let hit = -1;
      for (const [i, option] of cases.entries()) {
        if (option["test"] && (await evalExpr(it, option["test"] as N, inner)) === value) {
          hit = i;
          break;
        }
      }
      if (hit < 0) hit = cases.findIndex((option) => !option["test"]);
      for (const option of hit < 0 ? [] : cases.slice(hit)) {
        const done = await execBlock(it, option["consequent"] as N[], inner);
        if (done?.kind === "break") return undefined;
        if (done) return done;
      }
      return undefined;
    }
    case "TryStatement": {
      let done: Completion;
      let thrown: { readonly error: unknown } | undefined;
      try {
        try {
          done = await execStmt(it, node["block"] as N, scope);
        } catch (error) {
          const handler = node["handler"] as N | null;
          const value = handler ? caught(error) : undefined;
          if (!handler || !value) throw error;
          const inner = new Scope(scope);
          if (handler["param"])
            await bindPattern(it, handler["param"] as N, value.value, inner, "let");
          done = await execStmt(it, handler["body"] as N, inner);
        }
      } catch (error) {
        thrown = { error };
      }
      // A finalizer that returns or breaks replaces whatever the block ended with, a throw included.
      if (node["finalizer"]) {
        const after = await execStmt(it, node["finalizer"] as N, scope);
        if (after) return after;
      }
      if (thrown) throw thrown.error;
      return done;
    }
    default:
      throw new Fatal("unsupported-syntax", `${node.type} is not available`);
  }
}
