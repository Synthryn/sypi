import { expect } from "vitest";
import type { ClientSubmitResult } from "../../../../packages/runtime/src/sessions/client-submit.ts";
import type { PluginCommandDispatcher } from "../../../../packages/runtime/src/plugins/dispatch.ts";
import { bindRequestTransforms } from "../../../../packages/runtime/src/plugins/request-transforms.ts";

export type Admitted = NonNullable<ClientSubmitResult["admitted"]>;
export type Handler = (input: Record<string, unknown>) => unknown;

const controller = (phase: string | undefined) =>
  phase === "run.before_settle" || phase === "stream.watch";

export function fixture(
  hooks: readonly {
    id: string;
    phase: string;
    handle: Handler;
    displayName?: string;
    includeResults?: true;
  }[],
  role?: object,
  events?: Parameters<typeof bindRequestTransforms>[2],
) {
  const reads: unknown[] = [];
  const invoked: string[] = [];
  const owners: { permissionCeiling: unknown }[] = [];
  const admitted = {
    execution: { runId: "run", profileId: "profile", configRevision: "config", generation: "g" },
    admission: {
      profileId: "profile",
      scope: {
        identity: { runtimeId: "runtime", historyId: "history", sessionId: "session" },
        clientId: "client",
        submissionId: "submission",
      },
      profile: { profile: { profileId: "profile", sections: {} } },
      receipt: role
        ? {
            queue: {
              enqueue: {
                references: {},
                child: { snapshot: { role, parent: { identity: { sessionId: "root-session" } } } },
              },
            },
          }
        : {},
    },
    customization: {
      bindings: hooks.map(({ id }) => ({
        registrationId: id,
        revision: `${id}-r`,
        key: { origin: "origin", packageId: id },
      })),
    },
    tools: {
      read: async (input: unknown) => {
        reads.push(input);
        return { status: "completed", operation: "read", text: "ok", revision: "sha256:x" };
      },
    },
  } as unknown as Admitted;
  const dispatcher = {
    generations: {
      current: () => ({
        graph: {
          packages: hooks.map(({ id, displayName }) => ({
            review: {
              manifest: {
                identity: { origin: "origin", id },
                ...(displayName === undefined ? {} : { displayName }),
              },
            },
          })),
        },
      }),
    },
    customizationDescriptor: (_run: string, reference: { registrationId: string }) => {
      const hook = hooks.find(({ id }) => id === reference.registrationId);
      return (
        hook && {
          kind: controller(hook.phase) ? "controller" : "transforming-hook",
          phase: hook.phase,
          ...(hook.includeResults ? { includeResults: true } : {}),
        }
      );
    },
    invokeCustomization: async (
      reference: { registrationId: string },
      input: Record<string, unknown>,
      owner: { permissionCeiling: unknown },
      _run: string,
      phase: string,
    ) => {
      const hook = hooks.find(({ id }) => id === reference.registrationId);
      expect(phase).toBe(controller(hook?.phase) ? "settle" : "transform");
      invoked.push(reference.registrationId);
      owners.push(owner);
      if (!hook) throw new Error("unknown hook");
      return { status: "completed", output: hook.handle(input) };
    },
  } as unknown as PluginCommandDispatcher;
  bindRequestTransforms(admitted, dispatcher, events);
  return { admitted, dispatcher, reads, invoked, owners };
}
