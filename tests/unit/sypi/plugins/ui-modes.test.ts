import { afterEach, describe, expect, it } from "vitest";
import { checkManifest } from "../../../../plugins/manifest-contract.ts";
import { clientModules } from "../../../../apps/sypi/src/client-extensions/modules.ts";
import stats from "../../../../plugins/stats/sypi-plugin.json" with { type: "json" };
import review from "../../../../plugins/review/sypi-plugin.json" with { type: "json" };

const withUi = (manifest: { ui: object }, ui: object): never =>
  ({ ...manifest, ui: { ...manifest.ui, ...ui } }) as never;

describe("manifest contract for interface modes", () => {
  it("accepts a package drawn by the host without any modes, and one that names them", () => {
    expect(() => checkManifest(review as never)).not.toThrow();
    expect(() => checkManifest(withUi(review, { modes: ["full", "minimal"] }))).not.toThrow();
  });

  it("refuses a client module that names no modes", () => {
    const { modes: _modes, ...ui } = stats.ui as { modes: string[] };
    expect(() => checkManifest({ ...stats, ui })).toThrow(/ui\.modes/u);
  });

  it("accepts a client module marked Full only", () => {
    expect(stats.ui.modes).toEqual(["full"]);
    expect(() => checkManifest(stats as never)).not.toThrow();
  });

  it("refuses to claim Minimal for a client module that ships no Minimal variant", () => {
    expect(() => checkManifest(withUi(stats, { modes: ["full", "minimal"] }))).toThrow(
      /no Minimal variant/u,
    );
  });

  describe("a package layout", () => {
    const layout = {
      kind: "layout",
      contributionId: "mine",
      placement: { slot: "left", position: 0 },
      style: { direction: "column", gap: 1 },
      components: ["part"],
      fallback: { kind: "text", text: "Mine" },
    };
    const withLayout = (modes?: string[]): never =>
      ({
        ...review,
        ui: { ...review.ui, layouts: [layout], ...(modes === undefined ? {} : { modes }) },
      }) as never;

    it("cannot claim Minimal, which has no layout regions", () => {
      expect(() => checkManifest(withLayout(["minimal"]))).toThrow(
        /layout has no Minimal variant/u,
      );
      expect(() => checkManifest(withLayout(["full", "minimal"]))).toThrow(
        /layout has no Minimal variant/u,
      );
    });

    it("is accepted as Full only, and refused when it names no modes", () => {
      expect(() => checkManifest(withLayout(["full"]))).not.toThrow();
      expect(() => checkManifest(withLayout())).toThrow(/ui\.modes/u);
    });
  });

  describe("once the client module ships a Minimal variant", () => {
    const loader = clientModules["usage-stats"];
    afterEach(() => {
      (clientModules as Record<string, unknown>)["usage-stats"] = loader;
    });
    it("accepts claiming Minimal", () => {
      (clientModules as Record<string, unknown>)["usage-stats"] = { ...loader, minimal: true };
      expect(() => checkManifest(withUi(stats, { modes: ["full", "minimal"] }))).not.toThrow();
    });
  });
});
