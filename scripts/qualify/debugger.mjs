// debugger end to end: the model sets a conditional breakpoint in a small Node program, launches it
// under the built-in inspector adapter, reads the stack and variables, evaluates an expression and
// steps; the result cards and the /debug panel are captured.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  capture,
  check,
  click,
  connect,
  installPlugin,
  pluginCommand,
  sendMessage,
  sleep,
  transcript,
  useFakeModel,
} from "./lib.mjs";

const PROGRAM = `const orders = [
  { customer: "Falcons", items: [{ sku: "A1", qty: 2, price: 4.5 }, { sku: "B7", qty: 1, price: 12 }] },
  { customer: "Otters", items: [{ sku: "B7", qty: 3, price: 12 }] },
];

function total(order) {
  let sum = 0;
  for (const item of order.items) {
    sum += item.qty * item.price;
  }
  return sum;
}

for (const order of orders) {
  process.stdout.write(\`\${order.customer}: \${total(order)}\\n\`);
}
`;

/** What the scripted model does for each prompt. */
export const scripts = {
  "set the breakpoint": {
    tool: "debug.breakpoints",
    args: { action: "set", file: "orders.js", line: 9, condition: 'item.sku === "B7"' },
  },
  "launch the orders": { tool: "debug.launch", args: { program: "orders.js" } },
  "show the variables": { tool: "debug.variables", args: { depth: 1 } },
  "evaluate the sum": {
    tool: "debug.evaluate",
    args: { expression: "sum + item.qty * item.price" },
  },
  "step over": { tool: "debug.step", args: { kind: "over" } },
  "continue to the next stop": { tool: "debug.continue", args: {} },
};

export async function debuggerScenario({ run, out, model, log }) {
  writeFileSync(join(run.workspace, "orders.js"), PROGRAM);
  const client = await connect(run.state);
  await useFakeModel(client, model);
  await installPlugin(client, "debugger");
  await sleep(1500);
  await sendMessage(client, "set the breakpoint");
  await sendMessage(client, "launch the orders");
  await pluginCommand(client, "debug");
  await sleep(1500);
  log(capture(run, join(out, "debug-1-stopped.png"), { settle: 3, rows: 60 }));
  await sendMessage(client, "show the variables");
  await sendMessage(client, "evaluate the sum");
  await sendMessage(client, "step over");
  await sleep(1500);
  log(
    capture(run, join(out, "debug-2-cards.png"), {
      settle: 3,
      rows: 60,
      cellsOnly: true,
      keys: [click(7, 28)],
    }),
  );
  await sendMessage(client, "continue to the next stop");
  await sleep(1500);
  log(capture(run, join(out, "debug-3-finished.png"), { settle: 3, rows: 50, cellsOnly: true }));
  const tools = (await transcript(client)).filter((entry) => entry.kind === "tool");
  const said = (pattern) => tools.some((entry) => pattern.test(entry.content));
  check("the conditional breakpoint stopped in total()", said(/Stopped \(breakpoint\) in total/u));
  check("the stop shows the source line", said(/sum \+= item\.qty \* item\.price/u));
  check("variables expanded the item", said(/sku/u) && said(/B7/u));
  check("the evaluation returned the number", said(/= 12\.?\d*/u) || said(/= 21/u));
  check("the program printed its first result before the second stop", said(/Falcons: 21/u));
}
