import { createSignal } from "solid-js";
import { tryMountSolid } from "../dist/index.js";

const expectation = process.argv[2];

if (expectation === "server-rejected") {
  const mounted = tryMountSolid((_, context) => context.createElement("text"));
  if (
    mounted.ok ||
    mounted.error.code !== "solid-adapter-invalid-input" ||
    mounted.error.operation !== "solid.mount.runtime" ||
    !mounted.error.remedy.includes("--conditions=browser")
  ) {
    throw new Error("solid node runtime did not reject the non-reactive server condition");
  }
} else if (expectation === "reactive") {
  const [value, setValue] = createSignal("first");
  const mounted = tryMountSolid((_, context) => {
    const node = context.createElement("text");
    context.setProp(node, "id", 1n);
    context.effect(() => {
      context.setProp(node, "text", value());
    });
    return node;
  });
  if (!mounted.ok) throw new Error(`solid reactive runtime mount failed: ${mounted.error.code}`);
  setValue("second");
  const flushed = await mounted.value.flush();
  if (!flushed.ok) throw new Error(`solid reactive runtime flush failed: ${flushed.error.code}`);
  const node = flushed.value.scene.nodes.find((candidate) => candidate.id === "1");
  if (flushed.value.scene.revision !== "2" || node?.props.kind !== "text") {
    throw new Error("solid reactive runtime did not publish revision two");
  }
  if (node.props.text !== "second") {
    throw new Error("solid reactive runtime did not publish the updated signal value");
  }
  const disposed = mounted.value.dispose();
  if (!disposed.ok)
    throw new Error(`solid reactive runtime disposal failed: ${disposed.error.code}`);
} else {
  throw new Error("solid node runtime requires server-rejected or reactive expectation");
}

process.stdout.write(`solid-node-runtime: ${expectation} passed\n`);
