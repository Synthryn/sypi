import type { PluginHostScope } from "sypi/sdk/host";
import { noticeDelivery } from "./delivery.ts";
import type { Host } from "./host.ts";
import type { Publisher, Registration } from "./publisher.ts";
import type { Settings } from "./settings.ts";

const clip = (value: string, max: number) =>
  value.length > max ? `${value.slice(0, max - 1)}…` : value;

/** Posts `{text}` to the connected API (a Slack incoming webhook); the reason when it did not arrive. */
async function post(
  host: Host,
  occurrenceId: string,
  destination: NonNullable<Settings["post"]>,
  message: string,
): Promise<string> {
  const sent = await host.effect(
    occurrenceId,
    {
      kind: "network.request",
      destinationId: destination.destinationId,
      destinationRevision: destination.destinationRevision,
      method: "POST",
      url: destination.url,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: clip(message, 3000) }),
    },
    30_000,
  );
  const value = sent.value as { statusCode?: unknown } | null;
  if (sent.status !== "completed") return `post ${sent.status}`;
  const code = value?.statusCode;
  return typeof code === "number" && code >= 200 && code < 300 ? "" : `post HTTP ${String(code)}`;
}

/**
 * Tells the person that a check-in needs them, through the ways the settings turn on. A way that
 * fails never blocks the others; the reasons come back for the history.
 */
export async function raise(
  host: Host,
  publisher: Publisher,
  notice: Registration,
  occurrenceId: string,
  scope: PluginHostScope,
  settings: Settings,
  message: string,
): Promise<string[]> {
  const problems: string[] = [];
  const attempt = async (name: string, send: () => Promise<string | void>) => {
    try {
      const why = await send();
      if (why) problems.push(why);
    } catch (error) {
      problems.push(`${name}: ${error instanceof Error ? error.message : String(error)}`);
    }
  };
  if (settings.notify === "inbox" || settings.notify === "both")
    await attempt("inbox", () =>
      publisher.publish(
        occurrenceId,
        scope,
        notice,
        noticeDelivery(host.instance, scope, `Heartbeat: ${clip(message, 900)}`),
      ),
    );
  if (settings.notify === "desktop" || settings.notify === "both")
    await attempt("desktop", async () => {
      const shown = await host.effect(occurrenceId, {
        kind: "desktop.submit",
        title: "Heartbeat",
        body: clip(message, 500),
      });
      return shown.status === "completed" ? "" : `desktop ${shown.status}`;
    });
  if (settings.post !== null) {
    const destination = settings.post;
    await attempt("post", () => post(host, occurrenceId, destination, message));
  }
  return problems;
}
