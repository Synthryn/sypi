import { dirname, resolve } from "node:path";

const equality = new Set([
  "toBe",
  "toEqual",
  "toStrictEqual",
  "equal",
  "strictEqual",
  "deepEqual",
  "deepStrictEqual",
]);
const functions = new Set(["ArrowFunctionExpression", "FunctionExpression", "FunctionDeclaration"]);
const testSuffix = /\.(?:native-test|test)\.(?:tsx?|mjs)$/;

function name(node) {
  if (node?.type === "Identifier") return node.name;
  if (node?.type === "MemberExpression" && !node.computed) {
    const base = name(node.object);
    return base && `${base}.${node.property.name}`;
  }
  return undefined;
}

function walk(node, visit) {
  if (!node || typeof node !== "object") return;
  if (Array.isArray(node)) {
    for (const child of node) walk(child, visit);
    return;
  }
  if (typeof node.type !== "string") return;
  if (visit(node) === false) return;
  for (const key of Object.keys(node)) {
    if (!["parent", "loc", "range", "tokens", "comments"].includes(key)) walk(node[key], visit);
  }
}

function unwrap(node) {
  while (
    [
      "ChainExpression",
      "TSAsExpression",
      "TSSatisfiesExpression",
      "TSTypeAssertion",
      "TSNonNullExpression",
    ].includes(node?.type)
  )
    node = node.expression;
  return node;
}

function initializer(source, node) {
  if (node?.type !== "Identifier") return undefined;
  let scope = source.getScope(node);
  while (scope) {
    const variable = scope.set.get(node.name);
    if (variable)
      return variable.defs.find((def) => def.node.type === "VariableDeclarator")?.node.init;
    scope = scope.upper;
  }
  return undefined;
}

function assertion(node, asserts) {
  if (node.type !== "CallExpression") return undefined;
  const callee = name(node.callee);
  const root =
    callee &&
    [...asserts.keys()].find(
      (candidate) => callee === candidate || callee.startsWith(`${candidate}.`),
    );
  if (root) {
    const canonical = asserts.get(root) + callee.slice(root.length);
    const matcher = canonical === "assert.strict" ? "assert" : canonical.split(".").at(-1);
    return {
      actual: unwrap(node.arguments[0]),
      expected: node.arguments[1],
      matcher,
      truthy: ["assert", "ok", "helper"].includes(matcher),
      negated: false,
    };
  }
  const member = node.callee;
  if (member.type !== "MemberExpression" || member.computed) return undefined;
  let subject = member.object;
  let negated = false;
  while (
    subject.type === "MemberExpression" &&
    !subject.computed &&
    ["not", "resolves", "rejects"].includes(subject.property.name)
  ) {
    if (subject.property.name === "not") negated = !negated;
    subject = subject.object;
  }
  if (
    subject.type !== "CallExpression" ||
    !["expect", "expect.soft"].includes(name(subject.callee))
  )
    return undefined;
  return {
    actual: unwrap(subject.arguments[0]),
    expected: node.arguments[0],
    matcher: member.property.name,
    truthy: false,
    negated,
  };
}

function assertsTrue(a) {
  return (
    !a.negated &&
    (a.truthy ||
      a.matcher === "toBeTruthy" ||
      (["toBe", "toEqual", "toStrictEqual", "equal", "strictEqual"].includes(a.matcher) &&
        a.expected?.type === "Literal" &&
        a.expected.value === true))
  );
}

function setup(context) {
  const source = context.sourceCode;
  const options = context.options[0] ?? {};
  const asserts = new Map([
    ["assert", "assert"],
    ...(options.assertionFunctionNames ?? []).map((entry) => [entry, "helper"]),
  ]);
  // Import aliases for both the default callable and named node:assert functions.
  for (const statement of source.ast.body) {
    if (
      statement.type !== "ImportDeclaration" ||
      !/^node:assert(?:\/strict)?$/.test(statement.source.value)
    )
      continue;
    for (const specifier of statement.specifiers) {
      const imported = specifier.type === "ImportSpecifier" ? specifier.imported.name : "assert";
      asserts.set(specifier.local.name, imported === "strict" ? "assert" : imported);
    }
  }
  const text = (node) => (node ? source.getText(node) : "");
  const same = (a, b) => a && b && a.type === b.type && text(a) === text(b);
  const report = (node, ruleId, message, owner) => {
    // Only an adjacent comment with a non-empty reason suppresses this occurrence.
    const comments = source.getAllComments();
    const adjacent = (target) => (comment) =>
      comment.loc.end.line >= target.loc.start.line - 1 &&
      comment.loc.end.line <= target.loc.start.line &&
      comment.range[1] <= target.range[0] &&
      source.getText().slice(0, comment.range[0]).split("\n").at(-1).trim() === "" &&
      new RegExp(`^\\s*test-lint-allow ${ruleId}:\\s*\\S.*$`).test(comment.value);
    const allowed = [node, owner].some((target) => target && comments.some(adjacent(target)));
    if (!allowed) context.report({ node, message });
  };
  return { source, options, asserts, same, report, filename: context.filename };
}

function rule(id, create) {
  return {
    meta: {
      type: "suggestion",
      docs: { description: `${id} test-quality check` },
      schema: [
        {
          type: "object",
          properties: {
            assertionFunctionNames: { type: "array", items: { type: "string" } },
            nonEmptyAssertionFunctionNames: { type: "array", items: { type: "string" } },
          },
          additionalProperties: false,
        },
      ],
    },
    create(context) {
      if (!testSuffix.test(context.filename)) return {};
      return create(setup(context));
    },
  };
}

const literal = (value) => value?.type === "Literal" && !value.regex;
// Repeated calls can observe changing state; do not call those self-comparisons.
const stable = (value) =>
  value?.type === "Identifier" ||
  (value?.type === "MemberExpression" && !value.computed && stable(value.object));
const constant = rule("constant-assertion", ({ asserts, same, report }) => ({
  CallExpression(node) {
    const a = assertion(node, asserts);
    if (!a) return;
    if (
      ([...equality, "notEqual", "notStrictEqual", "notDeepEqual", "notDeepStrictEqual"].includes(
        a.matcher,
      ) &&
        ((literal(a.actual) && literal(a.expected)) ||
          (stable(a.actual) && same(a.actual, a.expected)))) ||
      ((a.truthy ||
        ["toBeTruthy", "toBeFalsy", "toBeDefined", "toBeUndefined", "toBeNull"].includes(
          a.matcher,
        )) &&
        literal(a.actual))
    ) {
      report(
        node,
        "constant-assertion",
        "Assertion compares constants or an expression with itself; exercise an observable result.",
      );
    }
  },
}));

const production = (path) =>
  /(?:^|\/)(?:packages|apps|plugins|scripts)\/.*\.(?:tsx?|m?js)$/.test(path) &&
  !/\.(?:test|native-test)\./.test(path) &&
  !/(?:^|\/)(?:dist|generated|fixtures)\//.test(path);
const spelling = rule("source-spelling", ({ source, asserts, report, filename }) => {
  function pathText(node, seen = new Set()) {
    node = unwrap(node);
    if (!node || seen.has(node)) return undefined;
    seen.add(node);
    if (node.type === "Literal" && typeof node.value === "string")
      return node.value.startsWith(".") ? resolve(dirname(filename), node.value) : node.value;
    if (node.type === "Identifier") {
      if (node.name === "__dirname") return dirname(filename);
      return pathText(initializer(source, node), seen);
    }
    if (node.type === "TemplateLiteral") {
      if (node.expressions.some((part) => pathText(part, new Set(seen)) === null)) return null;
      const text = node.quasis.map((quasi) => quasi.value.cooked).join("/");
      return /(?:^|\/)(?:packages|apps|plugins|scripts)\//.test(text) ? text : undefined;
    }
    if (
      node.type === "NewExpression" &&
      name(node.callee) === "URL" &&
      source.getText(node.arguments[1]) === "import.meta.url"
    )
      return pathText(node.arguments[0], seen);
    if (node.type === "CallExpression") {
      const callee = name(node.callee) ?? "";
      if (/(?:^|\.)(?:mkdtemp|mkdtempSync|tmpdir)$/.test(callee)) return null;
      if (/(?:^|\.)fileURLToPath$/.test(callee)) {
        if (source.getText(node.arguments[0]) === "import.meta.url") return filename;
        return pathText(node.arguments[0], seen);
      }
      if (/(?:^|\.)dirname$/.test(callee)) {
        const path = pathText(node.arguments[0], seen);
        return path === null ? null : path ? dirname(path) : undefined;
      }
      if (callee === "process.cwd") return process.cwd();
    }
    if (
      node.type === "CallExpression" &&
      /(?:^|\.)(?:join|resolve)$/.test(name(node.callee) ?? "")
    ) {
      const first = node.arguments[0];
      // Temporary roots stay non-repository even when named root/repoRoot.
      const root = pathText(first, new Set(seen));
      if (root === null) return null;
      const repoRoot =
        ["root", "repoRoot", "repositoryRoot", "projectRoot"].includes(name(first)) &&
        !initializer(source, first);
      if (!root && !repoRoot) return undefined;
      const rest = node.arguments.slice(1);
      if (!rest.every((part) => part.type === "Literal" && typeof part.value === "string"))
        return undefined;
      return resolve(root ?? process.cwd(), ...rest.map((part) => part.value));
    }
    return undefined;
  }
  function sourceRead(node, seen = new Set()) {
    if (!node || seen.has(node)) return false;
    seen.add(node);
    if (node.type === "Identifier") return sourceRead(initializer(source, node), seen);
    if (node.type === "AwaitExpression") return sourceRead(node.argument, seen);
    if (node.type !== "CallExpression") return false;
    const callee = name(node.callee);
    if (/(?:^|\.)(?:readFileSync|readFile)$/.test(callee ?? "")) {
      return production(pathText(node.arguments[0]) ?? "");
    }
    return (
      node.callee.type === "MemberExpression" &&
      node.callee.property.name === "toString" &&
      sourceRead(node.callee.object, seen)
    );
  }
  return {
    CallExpression(node) {
      const a = assertion(node, asserts);
      if (!a) return;
      let found =
        ["toMatch", "toContain", "match", "doesNotMatch", "notMatch"].includes(a.matcher) &&
        sourceRead(a.actual);
      walk(a.actual, (part) => {
        if (part.type !== "CallExpression" || part.callee.type !== "MemberExpression") return;
        const method = part.callee.property.name;
        if (
          (["includes", "match"].includes(method) && sourceRead(part.callee.object)) ||
          (method === "test" && sourceRead(part.arguments[0]))
        )
          found = true;
      });
      if (found)
        report(
          node,
          "source-spelling",
          "Assertion inspects production source spelling; execute behavior or justify the text contract.",
        );
    },
  };
});

const universal = rule("vacuous-universal", ({ source, options, asserts, same, report }) => {
  function fixedNonEmpty(node, seen = new Set()) {
    node = unwrap(node);
    if (!node || seen.has(node)) return false;
    seen.add(node);
    if (node.type === "Identifier") return fixedNonEmpty(initializer(source, node), seen);
    if (node.type === "ArrayExpression")
      return node.elements.some((part) => part && part.type !== "SpreadElement");
    if (node.type === "CallExpression" && name(node.callee) === "Array.from") {
      const argument = unwrap(node.arguments[0]);
      return (
        argument?.type === "ObjectExpression" &&
        argument.properties.some(
          (part) =>
            part.type === "Property" &&
            (part.key.name ?? part.key.value) === "length" &&
            part.value.type === "Literal" &&
            typeof part.value.value === "number" &&
            part.value.value > 0,
        )
      );
    }
    if (
      node.type === "CallExpression" &&
      node.arguments.length === 0 &&
      node.callee.type === "MemberExpression" &&
      ["entries", "values", "keys"].includes(node.callee.property.name)
    )
      return fixedNonEmpty(node.callee.object, seen);
    return false;
  }
  // map/toSorted/toReversed keep the length, so a fixed non-empty result proves a non-empty source.
  function derivesFrom(node, collection) {
    node = unwrap(node);
    return (
      node?.type === "CallExpression" &&
      node.callee.type === "MemberExpression" &&
      ["map", "toSorted", "toReversed"].includes(node.callee.property.name) &&
      (same(unwrap(node.callee.object), collection) || derivesFrom(node.callee.object, collection))
    );
  }
  function containsAssertion(node) {
    let found = false;
    walk(node, (part) => {
      if (assertion(part, asserts)) found = true;
    });
    return found;
  }
  function establishes(statement, collection) {
    let found = false;
    walk(statement, (part) => {
      // Conditional/nested assertions do not establish an unconditional precondition.
      if (
        functions.has(part.type) ||
        [
          "IfStatement",
          "ForOfStatement",
          "ForStatement",
          "WhileStatement",
          "ConditionalExpression",
          "LogicalExpression",
        ].includes(part.type)
      )
        return false;
      if (part.type !== "CallExpression") return;
      if (
        (options.nonEmptyAssertionFunctionNames ?? []).includes(name(part.callee)) &&
        same(part.arguments[0], collection)
      )
        found = true;
      const a = assertion(part, asserts);
      if (!a) return;
      const zero = a.expected?.type === "Literal" && a.expected.value === 0;
      if (
        a.negated &&
        zero &&
        ((a.matcher === "toHaveLength" && same(a.actual, collection)) ||
          (["toBe", "toEqual", "toStrictEqual"].includes(a.matcher) &&
            a.actual?.type === "MemberExpression" &&
            ["length", "size"].includes(a.actual.property.name) &&
            same(a.actual.object, collection)))
      )
        found = true;
      if (a.negated) return;
      const object = unwrap(a.expected);
      if (
        collection.type === "CallExpression" &&
        ["Object.values", "Object.keys", "Object.entries"].includes(name(collection.callee)) &&
        same(a.actual, unwrap(collection.arguments[0])) &&
        ["toEqual", "toStrictEqual", "deepEqual", "deepStrictEqual"].includes(a.matcher) &&
        object?.type === "ObjectExpression" &&
        object.properties.some((property) => property.type === "Property")
      )
        found = true;
      if (
        derivesFrom(a.actual, collection) &&
        ((a.matcher === "toHaveLength" && a.expected?.type === "Literal" && a.expected.value > 0) ||
          (["toEqual", "toStrictEqual", "deepEqual", "deepStrictEqual"].includes(a.matcher) &&
            fixedNonEmpty(a.expected)))
      )
        found = true;
      const positive =
        a.expected?.type === "Literal" &&
        typeof a.expected.value === "number" &&
        a.expected.value > 0;
      if (
        same(a.actual, collection) &&
        ((a.matcher === "toHaveLength" && positive) ||
          (["toEqual", "toStrictEqual", "deepEqual", "deepStrictEqual"].includes(a.matcher) &&
            fixedNonEmpty(a.expected)))
      )
        found = true;
      if (
        a.actual?.type === "MemberExpression" &&
        ["length", "size"].includes(a.actual.property.name) &&
        same(a.actual.object, collection) &&
        positive &&
        ["toBe", "equal", "strictEqual", "toBeGreaterThanOrEqual"].includes(a.matcher)
      )
        found = true;
      const comparison = a.actual;
      if (
        comparison?.type === "BinaryExpression" &&
        [">", ">="].includes(comparison.operator) &&
        comparison.left.type === "MemberExpression" &&
        ["length", "size"].includes(comparison.left.property.name) &&
        same(comparison.left.object, collection) &&
        comparison.right.type === "Literal" &&
        typeof comparison.right.value === "number" &&
        comparison.right.value >= (comparison.operator === ">" ? 0 : 1) &&
        assertsTrue(a)
      )
        found = true;
      if (
        a.matcher === "toBeGreaterThan" &&
        a.actual?.type === "MemberExpression" &&
        ["length", "size"].includes(a.actual.property.name) &&
        same(a.actual.object, collection) &&
        a.expected?.type === "Literal" &&
        typeof a.expected.value === "number" &&
        a.expected.value >= 0
      )
        found = true;
    });
    return found;
  }
  function check(node, collection) {
    collection = unwrap(collection);
    if (!collection || fixedNonEmpty(collection)) return;
    // Follow the straight-line block ancestry, stopping at this callback/test body.
    let child = node;
    let parent = node.parent;
    while (parent && !functions.has(parent.type)) {
      if (parent.type === "BlockStatement") {
        const index = parent.body.indexOf(child);
        if (
          index >= 0 &&
          parent.body.slice(0, index).some((statement) => establishes(statement, collection))
        )
          return;
      }
      child = parent;
      parent = parent.parent;
    }
    if (!parent || parent.parent?.type !== "CallExpression") return;
    let callee = parent.parent.callee;
    while (callee?.type === "CallExpression") callee = callee.callee;
    if (!/^(?:(?:test|it)(?:\.|$)|t\.test$)/.test(name(callee) ?? "")) return;
    report(
      node,
      "vacuous-universal",
      "Universal assertion may pass on an empty collection; assert required observations first.",
    );
  }
  return {
    CallExpression(node) {
      const a = assertion(node, asserts);
      if (
        a?.actual?.type === "CallExpression" &&
        a.actual.callee.type === "MemberExpression" &&
        a.actual.callee.property.name === "every" &&
        assertsTrue(a)
      )
        check(node, a.actual.callee.object);
      if (
        node.callee.type === "MemberExpression" &&
        node.callee.property.name === "forEach" &&
        node.arguments.some(containsAssertion)
      )
        check(node, node.callee.object);
    },
    ForOfStatement(node) {
      if (containsAssertion(node.body)) check(node, node.right);
    },
  };
});

const zero = (node) => !node || (node.type === "Literal" && node.value === 0);
// oxlint's walk order gives no file-wide answer up front, so look once per file.
function usesFakeTimers(source) {
  let found = false;
  walk(source.ast, (node) => {
    if (found) return false;
    if (
      node.type === "CallExpression" &&
      /^(?:(?:vi|jest)\.useFakeTimers|(?:\w+\.)?mock\.timers\.enable)$/.test(
        name(node.callee) ?? "",
      )
    )
      found = true;
  });
  return found;
}

const realSleep = rule("no-real-sleep", ({ source, report }) => {
  // Fake clocks replace the global setTimeout only, never node:timers/promises.
  const faked = usesFakeTimers(source);
  const waits = new Set();
  for (const statement of source.ast.body) {
    if (
      statement.type !== "ImportDeclaration" ||
      !/^(?:node:)?timers\/promises$/.test(statement.source.value)
    )
      continue;
    for (const specifier of statement.specifiers) {
      const local = specifier.local.name;
      const imported = specifier.type === "ImportSpecifier" ? specifier.imported.name : undefined;
      if (imported === "setTimeout") waits.add(local);
      else if (imported === "scheduler") waits.add(`${local}.wait`);
      else if (!imported) waits.add(`${local}.setTimeout`).add(`${local}.scheduler.wait`);
    }
  }
  const message = "Real timer used as a wait; await the event or state, or use a fake clock.";
  function promisified(callee) {
    const init = initializer(source, callee);
    return (
      init?.type === "CallExpression" &&
      /(?:^|\.)promisify$/.test(name(init.callee) ?? "") &&
      name(init.arguments[0]) === "setTimeout"
    );
  }
  return {
    CallExpression(node) {
      const callee = name(node.callee);
      if (
        (waits.has(callee) || callee === "scheduler.wait" || promisified(node.callee)) &&
        !zero(node.arguments[0])
      )
        report(node, "no-real-sleep", message);
    },
    NewExpression(node) {
      const executor = node.arguments[0];
      const resolver = executor?.params?.[0]?.name;
      if (faked || name(node.callee) !== "Promise" || !resolver) return;
      let sleeps = false;
      walk(executor.body, (part) => {
        if (
          part.type !== "CallExpression" ||
          !["setTimeout", "globalThis.setTimeout"].includes(name(part.callee)) ||
          zero(part.arguments[1])
        )
          return;
        walk(part.arguments[0], (used) => {
          if (used.type === "Identifier" && used.name === resolver) sleeps = true;
        });
      });
      if (sleeps) report(node, "no-real-sleep", message);
    },
  };
});

const registrars = /^(?:it|test|describe|suite|before|after|(?:before|after)(?:Each|All))$/;
const timeoutOverride = rule("no-timeout-override", ({ source, report }) => {
  // `it.each(table)`, `test.skipIf(x)` and `const live = x ? it : it.skip` all register tests.
  function registers(node, seen = new Set()) {
    if (!node || seen.has(node)) return false;
    seen.add(node);
    if (node.type === "ConditionalExpression")
      return registers(node.consequent, seen) || registers(node.alternate, seen);
    if (node.type === "LogicalExpression") return registers(node.right, seen);
    if (node.type === "CallExpression") return registers(node.callee, seen);
    if (node.type === "TaggedTemplateExpression") return registers(node.tag, seen);
    if (node.type === "MemberExpression")
      return (
        (["t", "context", "ctx"].includes(node.object.name) &&
          registrars.test(node.property.name)) ||
        registers(node.object, seen)
      );
    if (node.type !== "Identifier") return false;
    const init = initializer(source, node);
    return init ? registers(init, seen) : registrars.test(node.name);
  }
  function numeric(node) {
    node = unwrap(node);
    if (node?.type === "Identifier") return numeric(initializer(source, node));
    if (node?.type === "BinaryExpression") return numeric(node.left) && numeric(node.right);
    return node?.type === "Literal" && typeof node.value === "number";
  }
  function limit(node) {
    node = unwrap(node);
    if (node?.type === "Identifier") node = unwrap(initializer(source, node));
    return (
      node?.type === "ObjectExpression" &&
      node.properties.find((part) => part.type === "Property" && part.key.name === "timeout")
    );
  }
  const message = "Per-test time limit; split the test or fix what it waits on.";
  return {
    CallExpression(node) {
      const callee = name(node.callee);
      const { object, property: method } = node.callee;
      if (object?.type === "ThisExpression" && method.name === "timeout" && node.arguments.length)
        return report(node, "no-timeout-override", message);
      if (callee === "vi.setConfig") {
        walk(node.arguments[0], (part) => {
          if (part.type === "Property" && /^(?:test|hook)Timeout$/.test(part.key.name))
            report(part, "no-timeout-override", message, node);
        });
        return;
      }
      if (!registers(node.callee)) return;
      let body = false;
      for (const [index, argument] of node.arguments.entries()) {
        const property = limit(argument);
        if (property) report(property, "no-timeout-override", message, node);
        // Anything but options after the callback is vitest's numeric time limit.
        else if (index > 0 && (numeric(argument) || (body && argument.type !== "ObjectExpression")))
          report(argument, "no-timeout-override", message, node);
        if (functions.has(argument.type)) body = true;
      }
    },
  };
});

const clocks = new Set(["Date.now", "performance.now", "process.hrtime", "process.hrtime.bigint"]);
// A constant subtracted from the clock is a timestamp bound, not a measured duration.
const offset = (node) =>
  node.type === "Literal" ||
  (node.type === "Identifier" && /^[A-Z0-9_]+$/.test(node.name)) ||
  (node.type === "BinaryExpression" && offset(node.left) && offset(node.right));
const wallClock = rule("no-wall-clock-assertion", ({ source, asserts, report }) => {
  // A fake clock makes measured durations deterministic.
  if (usesFakeTimers(source)) return {};
  function variable(node) {
    let scope = source.getScope(node);
    while (scope) {
      const found = scope.set.get(node.name);
      if (found) return found;
      scope = scope.upper;
    }
    return undefined;
  }
  // Every value a local receives: initializer, assignments and pushed elements.
  function writes(node) {
    return (variable(node)?.references ?? []).flatMap((reference) => {
      if (reference.writeExpr) return [reference.writeExpr];
      const member = reference.identifier.parent;
      return member?.type === "MemberExpression" &&
        member.property.name === "push" &&
        member.parent?.type === "CallExpression"
        ? member.parent.arguments
        : [];
    });
  }
  // "stamp" is a clock reading; "elapsed" is a duration measured from one.
  function measure(node, seen = new Set()) {
    node = unwrap(node);
    if (!node || seen.has(node)) return undefined;
    seen.add(node);
    const any = (...parts) => {
      const kinds = parts.map((part) => measure(part, seen));
      return kinds.includes("elapsed") ? "elapsed" : kinds.find(Boolean);
    };
    switch (node.type) {
      case "Identifier":
        return any(...writes(node));
      case "CallExpression": {
        const callee = name(node.callee) ?? "";
        if (clocks.has(callee))
          return callee === "process.hrtime" && node.arguments.length ? "elapsed" : "stamp";
        return /^(?:Math\.\w+|Number|BigInt)$/.test(callee) ? any(...node.arguments) : undefined;
      }
      case "BinaryExpression": {
        const left = measure(node.left, seen);
        const right = measure(node.right, seen);
        if (
          node.operator === "-" &&
          ((left === "stamp" && !offset(node.right)) || (right === "stamp" && !offset(node.left)))
        )
          return "elapsed";
        return left === "elapsed" || right === "elapsed" ? "elapsed" : (left ?? right);
      }
      case "LogicalExpression":
        return any(node.left, node.right);
      case "ConditionalExpression":
        return any(node.consequent, node.alternate);
      case "UnaryExpression":
      case "SpreadElement":
      case "AwaitExpression":
        return any(node.argument);
      case "ArrayExpression":
        return any(...node.elements);
      case "MemberExpression":
        return node.property.name === "length" ? undefined : any(node.object);
      default:
        return undefined;
    }
  }
  return {
    CallExpression(node) {
      const a = assertion(node, asserts);
      if (a && [a.actual, a.expected].some((part) => measure(part) === "elapsed"))
        report(
          node,
          "no-wall-clock-assertion",
          "Assertion depends on elapsed real time; assert ordering or inject the clock.",
        );
    },
  };
});

export default {
  meta: { name: "test-quality" },
  rules: {
    "constant-assertion": constant,
    "source-spelling": spelling,
    "vacuous-universal": universal,
    "no-real-sleep": realSleep,
    "no-timeout-override": timeoutOverride,
    "no-wall-clock-assertion": wallClock,
  },
};
