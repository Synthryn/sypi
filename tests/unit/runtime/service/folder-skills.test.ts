import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { expect, it } from "vitest";
import type {
  ControlObject,
  ControlValue,
} from "../../../../packages/protocol/src/session-contract.ts";
import { withFolders, type Window } from "./folder-runs.fixture.ts";

// A window's Skills settings and instruction preview are those of its folder, though the runtime
// started in another.

const skill = (text: string) => `---\nname: reader\ndescription: Bounded guidance\n---\n${text}\n`;
const profileOf = (window: Window) => (window.opened["profile"] as ControlObject)["id"] as string;
const settings = (window: Window) =>
  window.rpc("client.skills.settings.get", { profileId: profileOf(window) });

const setProject = (shown: Window, revision: ControlValue | undefined) =>
  shown.rpc("client.skills.settings.set", {
    scope: "project",
    expectedRevision: revision,
    selectedSkillIds: ["reader"],
  });

it("project Skill settings set, read and cleared in a window belong to its folder", async () => {
  await withFolders(async ({ folders, window }) => {
    // Only folder b has the skill, so only a window of b finds it.
    mkdirSync(join(folders.b, "reader"));
    writeFileSync(join(folders.b, "reader", "SKILL.md"), skill("Read b carefully."));
    const a = await window("folder-a", folders.a);
    const b = await window("folder-b", folders.b);
    const inB = await setProject(b, (await settings(b))["revision"]);
    expect(inB["status"]).toBe("updated");

    const seenFromB = await settings(b);
    expect(seenFromB).toMatchObject({
      projectIdentity: folders.b,
      project: { selectedSkillIds: ["reader"] },
      effective: { enabledSkillIds: ["reader"] },
    });
    expect(JSON.stringify(seenFromB["skills"])).toContain("reader");
    expect(await settings(a)).toMatchObject({
      projectIdentity: folders.a,
      project: {},
      effective: { enabledSkillIds: [] },
      skills: [],
    });

    // Once a selects it too, a window of a is told the skill is missing there.
    const inA = await setProject(a, inB["revision"]);
    expect(JSON.stringify((await settings(a))["diagnostics"])).toContain("reader");
    const cleared = await b.rpc("client.skills.settings.clear", {
      scope: "project",
      expectedRevision: inA["revision"],
      selectedSkillIds: true,
    });
    expect(cleared["status"]).toBe("updated");
    expect((await settings(b))["project"]).not.toHaveProperty("selectedSkillIds");
    expect((await settings(a))["project"]).toMatchObject({ selectedSkillIds: ["reader"] });
  });
});

it("a window's instruction preview reads its folder's rules, files, skills and added folders", async () => {
  await withFolders(async ({ folders, window }) => {
    for (const name of ["a", "b"] as const) {
      const folder = folders[name];
      writeFileSync(join(folder, "AGENTS.md"), `Rule of folder ${name}.`);
      writeFileSync(join(folder, `only-${name}.txt`), "");
      mkdirSync(join(folder, "reader"));
      writeFileSync(join(folder, "reader", "SKILL.md"), skill(`Read ${name} carefully.`));
      mkdirSync(join(dirname(folder), `extra-${name}`));
    }
    const preview = async (shown: Window, name: "a" | "b") => {
      const profileId = profileOf(shown);
      await shown.rpc("client.workspace.directories", {
        action: "add",
        path: join(dirname(folders[name]), `extra-${name}`),
      });
      await shown.rpc("client.profile.instructions.set", { profileId, text: "Profile text." });
      await shown.rpc("client.profile.context.settings.set", {
        profileId,
        updates: { workspaceTree: "shallow" },
      });
      const answer = await shown.rpc("client.profile.instructions.preview", { profileId });
      expect(answer["status"]).toBe("ready");
      return answer["instructions"] as string;
    };
    // Only b's project selects the skill, so only b's preview carries one, and it is b's.
    const b = await window("folder-b", folders.b);
    await setProject(b, (await settings(b))["revision"]);
    const fromB = await preview(b, "b");
    const fromA = await preview(await window("folder-a", folders.a), "a");
    expect(fromB).toContain("Read b carefully.");
    expect(fromA).not.toContain("carefully.");
    expect(fromB).not.toContain("Read a carefully.");

    for (const [shown, own, other] of [
      [fromB, "b", "a"],
      [fromA, "a", "b"],
    ] as const) {
      expect(shown).toContain(`Rule of folder ${own}.`);
      expect(shown).toContain(`only-${own}.txt`);
      expect(shown).toContain(`extra-${own}`);
      expect(shown).not.toContain(`Rule of folder ${other}.`);
      expect(shown).not.toContain(`only-${other}.txt`);
      expect(shown).not.toContain(`extra-${other}`);
    }
  });
});

it("a window's instruction preview offers @git only where its folder is readable", async () => {
  await withFolders(
    async ({ folders, window }) => {
      const kinds = async (shown: Window) => {
        const answer = await shown.rpc("client.profile.instructions.preview", {
          profileId: profileOf(shown),
        });
        expect(answer["status"]).toBe("ready");
        return answer["instructions"] as string;
      };
      // The runtime only grants reads in folder b, so only b's runs may read its history.
      expect(await kinds(await window("folder-b", folders.b))).toContain("@git");
      expect(await kinds(await window("folder-a", folders.a))).not.toContain("@git");
    },
    { readGrant: (folders) => folders.b },
  );
});

it("a request names the folder's skills by place, not their text, until the list is off", async () => {
  await withFolders(async ({ folders, requests, window }) => {
    const place = join(".agents", "skills", "reader", "SKILL.md");
    mkdirSync(dirname(join(folders.a, place)), { recursive: true });
    writeFileSync(join(folders.a, place), skill("Read a carefully."));
    const a = await window("folder-a", folders.a);
    await expect(a.run("attach:")).resolves.toBe("completed");
    expect(requests).toHaveLength(1);
    expect(requests[0]).toContain(`- reader: ${place}`);
    expect(requests[0]).not.toContain("Read a carefully.");

    // The change is this window's draft, so its next run has to name the revision that holds it.
    const changed = await a.rpc("client.profile.context.settings.set", {
      profileId: profileOf(a),
      updates: { skillList: "off" },
    });
    a.opened = { ...a.opened, selectionRevision: changed["selectionRevision"] };
    await expect(a.run("attach:")).resolves.toBe("completed");
    expect(requests).toHaveLength(2);
    expect(requests[1]).not.toContain(place);
  });
});
