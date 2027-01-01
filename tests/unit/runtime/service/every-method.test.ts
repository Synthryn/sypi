import { expect, it } from "vitest";
import { httpRevisionFixture } from "../../../fixtures/mcp-revisions.mjs";
import type { ControlObject } from "../../../../packages/protocol/src/session-contract.ts";
import {
  EVENT_RULES,
  METHOD_RULES,
  type RuntimeMethod,
} from "../../../../packages/runtime/src/service/application/private-rules.ts";
import { PARAMS, plain, UNHEARD, UNREACHED, type Names } from "./every-method.fixture.ts";
import { profileOf } from "./folder-mcp.fixture.ts";
import {
  attach,
  helperAtWork,
  installPlugin,
  permitPlugin,
  pluginAtWork,
} from "./plugin-at-work.fixture.ts";
import { withFolders, type Window } from "./folder-runs.fixture.ts";
import { atWork, follow, makeProfile, saveServers } from "./private-at-work.fixture.ts";
import { privateWindow } from "./private-session.fixture.ts";

// Everything a client may ask for and everything it is sent, from a window beside a private one.

const UNAVAILABLE = "session is unavailable";

/**
 * What `method` answers once its parameters are right, without what the window itself named; undefined
 * when none that it takes are known.
 */
async function answered(window: Window, method: RuntimeMethod, names: Names) {
  const refuses = METHOD_RULES.get(method) === "names";
  const own = PARAMS[method];
  for (const params of own === undefined ? plain : [own]) {
    const given = params(names);
    const answer = await window.rpc(method, given).then(
      (result) => JSON.stringify(result),
      (error: Error) => error.message,
    );
    if (/"code":-3260[12]|without changing caller authority/u.test(answer)) continue;
    if (!refuses && answer.includes(UNAVAILABLE)) continue;
    const named = Object.values(names).filter(
      (value) => typeof value === "string" && JSON.stringify(given).includes(value),
    );
    return named.reduce((rest: string, value) => rest.replaceAll(value as string, ""), answer);
  }
  return undefined;
}

const stops = (method: string) => /\.(?:disconnect|quit|retire)$/u.test(method);
/** Every method, with those last that end what others need. */
const methods = [...METHOD_RULES].toSorted(([a], [b]) => Number(stops(a)) - Number(stops(b)));

it("nothing another window asks for or hears tells it of a private session", async () => {
  const servers = [
    await httpRevisionFixture("2024-11-05"),
    await httpRevisionFixture("2025-11-25"),
  ];
  const [asking, remote] = servers as [(typeof servers)[0], (typeof servers)[0]];
  try {
    await withFolders(async (f) => {
      await installPlugin(f);
      const other = await f.window("other", f.folders.a);
      await permitPlugin(other);
      await saveServers(other, remote.endpoint);
      const profile = profileOf(other);
      const starter = await makeProfile(other, { displayName: "Started", starter: "General" });
      const exported = await other.rpc("client.profile.export", { profileId: profile });
      const spare = await makeProfile(other, { displayName: "Spare" });
      // Before another profile is picked: a window opens under the one its folder had last.
      const hidden = await privateWindow(f, f.folders.a);
      const third = await f.window("third", f.folders.a);
      await third.rpc("client.profile.select", { profileId: spare });
      await follow(third);
      const queue = await follow(other);
      const helper = await helperAtWork(hidden);
      const secrets = await atWork(f, hidden, asking);
      const press = await pluginAtWork(hidden);
      const { invoke, identity } = await attach(other, "other-plugins");
      const names: Names = {
        ...secrets,
        helper: helper.run,
        folder: f.folders.a,
        profile,
        starter,
        spare,
        queue,
        invoke,
        own: identity,
        document: exported["document"] as ControlObject,
        offer: await other.rpc("client.profile.starter.offer", { profileId: starter }),
        origin: new URL(remote.endpoint).origin,
        selection: other.opened["selectionRevision"] as string,
      };
      const { secret, session, copy, submission, job, approval, question } = secrets;
      const own = [secret, session, copy, submission, job, approval, question];
      const ids = [...own, helper.run, helper.session];
      for (const id of ids) expect(hidden.notices.join() + JSON.stringify(names)).toContain(id);
      const tells = (text: string) => ids.filter((id) => text.includes(id));

      await expect(other.rpc("client.invented")).rejects.toThrow("method not found");
      for (const attachmentId of ["hidden-plugins", "other-plugins"])
        await expect(other.rpc("client.view.action", { ...press, attachmentId })).rejects.toThrow(
          "private runtime request failed",
        );
      await expect(hidden.rpc("client.view.action", press)).resolves.toMatchObject({
        status: "accepted",
      });
      const told: Record<string, unknown> = {};
      const unreached: string[] = [];
      for (const [method, rule] of methods) {
        const answer = await answered(other, method as RuntimeMethod, names);
        if (answer === undefined) unreached.push(method);
        else if (tells(answer).length > 0) told[method] = tells(answer);
        else if (rule === "names" && !answer.includes(UNAVAILABLE)) told[method] = answer;
      }
      const { activeStop } = await hidden.rpc("client.command.state.get");
      const { status: _active, ...running } = activeStop as ControlObject;
      await hidden.rpc("client.session.stop", running);
      // The answer comes after all that the window was sent before it.
      for (const window of [other, third]) {
        await window.rpc("client.queue.snapshot");
        window.notices.forEach((notice, at) => {
          if (tells(notice).length > 0) told[window.heard[at] as string] = tells(notice);
        });
      }
      expect(told).toEqual({});
      expect(unreached.toSorted()).toEqual(Object.keys(UNREACHED).toSorted());
      const heard = new Set([...hidden.heard, ...other.heard, ...third.heard]);
      const unheard = [...EVENT_RULES.keys()].filter((event) => !heard.has(event));
      expect(unheard.toSorted()).toEqual(Object.keys(UNHEARD).toSorted());
      expect([...heard].filter((event) => !EVENT_RULES.has(event))).toEqual([]);
    });
  } finally {
    await Promise.all(servers.map(async (server) => server.close()));
  }
});
