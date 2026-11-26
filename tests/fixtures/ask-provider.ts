import type { ControlObject } from "../../packages/protocol/src/session-contract.ts";
import { call, message, responseParts } from "./private-provider.ts";

/** One scripted question: the arguments of the model's `ask` call, every key present as a strict schema needs. */
const QUESTIONS: readonly ControlObject[] = [
  {
    question: "Which package manager should the project use?",
    mode: "single",
    options: [
      { label: "pnpm", description: "Fast installs and a strict, shared store." },
      { label: "npm", description: "Ships with Node; no extra setup." },
      { label: "yarn", description: null },
    ],
    recommended: ["pnpm"],
    timeoutSeconds: null,
  },
  {
    question: "Which checks should run before every commit?",
    mode: "multiple",
    options: [
      { label: "Lint", description: "Static analysis of the source." },
      { label: "Types", description: "The type checker, without emitting files." },
      { label: "Tests", description: "The unit test suite." },
    ],
    recommended: ["Lint", "Types"],
    timeoutSeconds: null,
  },
  {
    question: "What should the project be called?",
    mode: "text",
    options: null,
    recommended: null,
    timeoutSeconds: null,
  },
];

const reply = (responseId: string, output: readonly ControlObject[]) =>
  new Response(responseParts(responseId, output).join(""), {
    headers: { "content-type": "text/event-stream; charset=utf-8" },
  });

/**
 * Explicit contributor-only model fixture for the question demo. Whatever the person types, the
 * model asks three questions in turn (a single choice, a multiple choice, free text), one per
 * request, and then thanks them with the answers it received. It never uses the network.
 */
export function createAskProviderFixture() {
  const credentialReference = "private-fixture-credential";
  const modelReference = "private-fixture-model";
  const fetcher: typeof fetch = async (_input, init) => {
    if (new Headers(init?.headers).get("authorization") !== "Bearer fixture-only-key")
      throw new Error("fixture request did not use its selected credential");
    if (typeof init?.body !== "string") throw new Error("fixture request has no body");
    const text = init.body;
    const body = JSON.parse(text) as { readonly tools?: readonly ControlObject[] };
    const id = `fixture-ask-${text.length}-${Date.now()}`;
    if (!body.tools?.some((tool) => tool["name"] === "ask"))
      return reply(id, [
        message(`${id}-off`, "The ask tool is not offered, so I will decide alone."),
      ]);
    // Each answered question leaves one tool result in the request: that says which one is next.
    const asked = text.split("function_call_output").length - 1;
    const question = QUESTIONS[asked];
    if (question === undefined) {
      const answers = [...text.matchAll(/\\"outcome\\":\\"(\w[\w-]*)\\"/gu)].map((hit) => hit[1]);
      return reply(id, [
        message(`${id}-done`, `Thanks, I have all three answers (${answers.join(", ")}).`),
      ]);
    }
    return reply(id, [
      message(`${id}-lead`, asked === 0 ? "Before I start I need a few decisions. " : "One more. "),
      call(`${id}-ask`, `${id}-ask-call`, "ask", JSON.stringify(question)),
    ]);
  };
  return {
    label: "Deterministic private fixture · no network",
    credentialReference,
    modelReference,
    selection: {
      accountId: "private-fixture-account",
      apiKey: "fixture-only-key",
      model: modelReference,
    },
    fetcher,
    requests: () => 0,
    firstResponseEnded: () => true,
    releaseFirstResponse: () => undefined,
    firstRequestStarted: Promise.resolve(),
  };
}
