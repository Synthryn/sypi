import { stripVTControlCharacters } from "node:util";
import { type RenderContext, type RenderedRegion, visibleWidth } from "@synthryn/sypi-tui";
import { describe, expect, test, vi } from "vitest";
import { Tree, type TreeNode, type TreeSelection } from "../src/core/tui/tree.ts";

function regionsInto(regions: RenderedRegion[]): RenderContext {
  const context: RenderContext = {
    publish: (region) => regions.push(region),
    offset: () => context,
  };
  return context;
}

interface Item {
  readonly text: string;
}

function node(id: string, parentId: string | null, text = id): TreeNode<Item> {
  return { id, parentId, label: id, value: { text } };
}

describe("Tree shared hierarchy contract", () => {
  test("owns branch-segment folding and navigation for rebuilt parent hierarchies", () => {
    const nodes = [
      node("root", null),
      node("trunk", "root"),
      node("branch", "trunk"),
      node("a", "branch"),
      node("a-leaf", "a"),
      node("b", "branch"),
      node("b-leaf", "b"),
    ];
    const tree = new Tree({
      nodes,
      hierarchy: "parent",
      defaultExpanded: true,
      initialId: "a-leaf",
      wrapNavigation: true,
    });

    tree.foldOrMoveBranch("up");
    expect(tree.getSelection()?.node.id).toBe("a");
    tree.foldOrMoveBranch("up");
    expect(tree.getCollapsedIds().has("a")).toBe(true);

    tree.moveSelection(1);
    expect(tree.getSelection()?.node.id).toBe("b");
    tree.foldOrMoveBranch("down");
    expect(tree.getSelection()?.node.id).toBe("b-leaf");

    tree.setNodes(
      nodes.filter((candidate) => candidate.id !== "a-leaf"),
      {
        selectedId: "a",
      },
    );
    expect(tree.getSelection()?.node.id).toBe("a");
  });

  test("supports horizontal custom rows, stable regions, and domain actions", () => {
    const copied: string[] = [];
    const edited: string[] = [];
    const selected: string[] = [];
    const regions: RenderedRegion[] = [];
    const nodes = [
      node("root", null),
      node("one", "root"),
      node("two", "one"),
      node("three", "two"),
      node("deep", "three", "deep payload"),
    ];
    const tree = new Tree({
      nodes,
      hierarchy: "parent",
      defaultExpanded: true,
      initialId: "deep",
      pageRows: 5,
      viewportAlignment: "center",
      horizontalViewport: true,
      renderRow: (item) => ({
        fixed: item.selected ? "> " : "  ",
        body: `${"      ".repeat(item.depth)}${item.value?.text ?? ""}`,
        anchorColumn: item.depth * 6,
      }),
      pointerRegionId: (selection) => `session-tree:${selection.node.id}`,
      onSelect: (selection) => {
        selected.push(selection.node.id);
      },
      onCopy: (selection) => {
        copied.push(selection.value?.text ?? "");
      },
      onEdit: (selection) => {
        edited.push(selection.node.id);
      },
    });

    const lines = tree.renderViewport(14, 5, regionsInto(regions));
    const plain = lines.map(stripVTControlCharacters);
    expect(plain.some((line) => line.includes("deep"))).toBe(true);
    expect(plain.every((line) => visibleWidth(line) <= 14)).toBe(true);
    expect(regions.map((region) => region.id)).toContain("session-tree:deep");
    expect(regions.find((region) => region.id === "session-tree:deep")?.activateOnRelease).toBe(
      true,
    );

    tree.copySelected();
    tree.editSelected();
    regions
      .find((region) => region.id === "session-tree:deep")
      ?.handlePointer({ kind: "activate", column: 1, row: 4 });
    expect(copied).toEqual(["deep payload"]);
    expect(edited).toEqual(["deep"]);
    expect(selected).toEqual(["deep"]);
  });

  test("reports rejected shared actions through the component error sink", async () => {
    const failure = new Error("copy failed");
    const errors: unknown[] = [];
    const tree = new Tree({
      nodes: [node("root", null)],
      onCopy: async (_selection: TreeSelection<Item>) => {
        throw failure;
      },
      onError: (error) => errors.push(error),
    });

    tree.copySelected();

    await vi.waitFor(() => expect(errors).toEqual([failure]));
  });
});
