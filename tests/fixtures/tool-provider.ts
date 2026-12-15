import type { ControlObject } from "../../packages/protocol/src/session-contract.ts";
import { call, message, responseParts } from "./private-provider.ts";

const reply = (responseId: string, output: readonly ControlObject[]) =>
  new Response(responseParts(responseId, output).join(""), {
    headers: { "content-type": "text/event-stream; charset=utf-8" },
  });

/** What a package tool answered: its `text` when it has one, else its whole value as JSON. */
function resultText(output: unknown): string {
  // A tool that returns a picture answers with content parts: its text, and `input_image` parts.
  if (Array.isArray(output))
    return output
      .map((part: { type?: string; text?: string }) =>
        part.type === "input_image" ? "[image]" : (part.text ?? ""),
      )
      .join(" ")
      .trim();
  const raw = typeof output === "string" ? output : JSON.stringify(output);
  try {
    const { value } = JSON.parse(raw) as { value?: { text?: unknown } };
    return typeof value?.text === "string" && value.text !== ""
      ? value.text
      : (JSON.stringify(value) ?? raw);
  } catch {
    return raw;
  }
}

const squash = (value: string): string => value.toLowerCase().replace(/[^a-z0-9]/gu, "");

interface InputItem {
  readonly type?: string;
  readonly role?: string;
  readonly output?: unknown;
  readonly content?: readonly { readonly text?: string }[] | string;
}

/**
 * Explicit contributor-only model fixture that calls the tool a person names. A message
 * `call repository status` or `call Read text, page count {"path":"d.pdf"}` makes the model call the offered tool whose
 * description contains that text (ignoring punctuation and case) with those JSON arguments; once
 * the tool answered, the model quotes the start of its result. A request to write a commit message
 * is answered with a fixed Conventional Commit. Package tools reach the model under
 * opaque names, so the description is what a person can name. It never uses the network.
 */
export function createToolProviderFixture() {
  const credentialReference = "private-fixture-credential";
  const modelReference = "private-fixture-model";
  const fetcher: typeof fetch = async (_input, init) => {
    if (new Headers(init?.headers).get("authorization") !== "Bearer fixture-only-key")
      throw new Error("fixture request did not use its selected credential");
    if (typeof init?.body !== "string") throw new Error("fixture request has no body");
    const body = JSON.parse(init.body) as {
      readonly tools?: readonly ControlObject[];
      readonly input?: readonly InputItem[];
    };
    const id = `fixture-tools-${init.body.length}-${Date.now()}`;
    const items = body.input ?? [];
    const last = items.at(-1);
    if (last?.type === "function_call_output")
      return reply(id, [
        message(`${id}-done`, `The tool answered: ${resultText(last.output).slice(0, 600)}`),
      ]);
    const user = items.findLast((item) => item.role === "user");
    const content =
      typeof user?.content === "string"
        ? user.content
        : user?.content?.map((part) => part.text ?? "").join("\n");
    if (content?.includes("Write a Conventional Commit message"))
      return reply(id, [
        message(
          `${id}-commit`,
          JSON.stringify({
            type: "fix",
            scope: "a",
            subject: "raise the exported constant",
            body: "",
          }),
        ),
      ]);
    // The advisor package's role binds to this same model; it answers its brief with fixed advice.
    if (content?.includes("You are the advisor"))
      return reply(id, [
        message(
          `${id}-advice`,
          "Split this into two commits: first the parser change with its tests, then the rename. " +
            "Risk: the rename touches the public export, so run the type check before you push. " +
            "Verify the lockfile did not change by accident.",
        ),
      ]);
    const request = /^call ([^{]+?)\s*(\{.*\})?\s*$/su.exec(content ?? "");
    if (request === null)
      return reply(id, [message(`${id}-help`, "Say `call <tool> [json arguments]`.")]);
    const wanted = squash(request[1] ?? "");
    const tool = body.tools?.find((entry) =>
      squash(String(entry["description"])).includes(wanted),
    )?.["name"];
    if (typeof tool !== "string")
      return reply(id, [message(`${id}-none`, `No offered tool matches ${request[1]}.`)]);
    return reply(id, [
      message(`${id}-lead`, `Calling ${tool}. `),
      call(`${id}-call`, `${id}-tool-call`, tool, request[2] ?? "{}"),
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
