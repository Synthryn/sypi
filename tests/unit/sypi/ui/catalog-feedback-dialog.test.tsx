import { describe, expect, it } from "vitest";
import {
  ApproveCard,
  Banner,
  EmptyState,
  ErrorState,
  Notice,
  ToolCardFrame,
} from "../../../../apps/sypi/src/ui/index.ts";
import { ConfirmDialog } from "../../../../apps/sypi/src/features/confirm-dialog.tsx";
import { mountKit } from "./testing.tsx";

describe("ConfirmDialog", () => {
  it("runs onConfirm when the primary confirm button is pressed", async () => {
    let confirmed = 0;
    let closed = 0;
    const t = await mountKit(
      <ConfirmDialog
        title="Delete session"
        message="This removes the local transcript."
        confirm="Delete"
        tone="error"
        onConfirm={() => {
          confirmed += 1;
        }}
        onClose={() => {
          closed += 1;
        }}
      />,
    );
    try {
      const frame = t.view.frame();
      expect(frame).toContain("Delete session");
      expect(frame).toContain("This removes the local transcript.");
      await t.view.user.press(t.view.getByRole("button", { name: "Delete" }));
      expect(confirmed).toBe(1);
      expect(closed).toBe(0);
    } finally {
      await t.view.unmount();
    }
  });

  it("runs onClose when Cancel is pressed", async () => {
    let confirmed = 0;
    let closed = 0;
    const t = await mountKit(
      <ConfirmDialog
        title="Discard changes"
        message="Unsaved edits will be lost."
        onConfirm={() => {
          confirmed += 1;
        }}
        onClose={() => {
          closed += 1;
        }}
      />,
    );
    try {
      await t.view.user.press(t.view.getByRole("button", { name: "Cancel" }));
      expect(closed).toBe(1);
      expect(confirmed).toBe(0);
    } finally {
      await t.view.unmount();
    }
  });

  it("dismisses on Escape without confirming", async () => {
    let confirmed = 0;
    let closed = 0;
    const t = await mountKit(
      <ConfirmDialog
        title="Reset layout"
        message="Restore default workspace panes?"
        onConfirm={() => {
          confirmed += 1;
        }}
        onClose={() => {
          closed += 1;
        }}
      />,
    );
    try {
      await t.view.user.keyboard("{Escape}");
      expect(closed).toBe(1);
      expect(confirmed).toBe(0);
    } finally {
      await t.view.unmount();
    }
  });
});

describe("Banner, ErrorState, EmptyState, and Notice", () => {
  it("renders Banner with title, description, action callback, and dismiss callback", async () => {
    let acted = 0;
    let dismissed = 0;
    const t = await mountKit(
      <Banner
        tone="warning"
        title="Offline mode"
        description="Reconnect to send requests."
        action="Reconnect"
        onAction={() => {
          acted += 1;
        }}
        onDismiss={() => {
          dismissed += 1;
        }}
      />,
    );
    try {
      const frame = t.view.frame();
      expect(frame).toContain("Offline mode");
      expect(frame).toContain("Reconnect to send requests.");
      await t.view.user.press(t.view.getByRole("button", { name: "Reconnect" }));
      expect(acted).toBe(1);
      await t.view.user.press(t.view.getByRole("button", { name: "Close" }));
      expect(dismissed).toBe(1);
    } finally {
      await t.view.unmount();
    }
  });

  it("renders ErrorState with explanation and invokes onRetry when Retry is pressed", async () => {
    let retries = 0;
    const t = await mountKit(
      <ErrorState
        title="Could not load models"
        detail="The local service did not respond."
        onRetry={() => {
          retries += 1;
        }}
      />,
    );
    try {
      const frame = t.view.frame();
      expect(frame).toContain("Could not load models");
      expect(frame).toContain("The local service did not respond.");
      await t.view.user.press(t.view.getByRole("button", { name: "Retry" }));
      expect(retries).toBe(1);
    } finally {
      await t.view.unmount();
    }
  });

  it("renders EmptyState with icon, sentence, and primary action callback", async () => {
    let created = 0;
    const t = await mountKit(
      <EmptyState
        icon="session"
        title="No sessions yet"
        hint="Start a conversation to see it here."
        actionLabel="New session"
        onAction={() => {
          created += 1;
        }}
      />,
    );
    try {
      const frame = t.view.frame();
      expect(frame).toContain("No sessions yet");
      expect(frame).toContain("Start a conversation to see it here.");
      await t.view.user.press(t.view.getByRole("button", { name: "New session" }));
      expect(created).toBe(1);
    } finally {
      await t.view.unmount();
    }
  });

  it("renders Notice for both semantic and muted tones", async () => {
    const t = await mountKit(
      <div className="flex flex-col gap-1">
        <Notice tone="info">Indexed 42 files.</Notice>
        <Notice tone="muted">Local workspace only.</Notice>
      </div>,
    );
    try {
      const frame = t.view.frame();
      expect(frame).toContain("Indexed 42 files.");
      expect(frame).toContain("Local workspace only.");
    } finally {
      await t.view.unmount();
    }
  });
});

describe("ToolCardFrame and ApproveCard", () => {
  it("renders ToolCardFrame diff summary, duration, and toggles collapsed body", async () => {
    const t = await mountKit(
      <ToolCardFrame
        title="Edit"
        arg="src/app.ts"
        added={4}
        removed={2}
        duration="0.4 s"
        status="success"
        collapsible
        defaultOpen={false}
      >
        <span>Diff body payload</span>
      </ToolCardFrame>,
      { progress: { reduceMotion: true } },
    );
    try {
      const closedFrame = t.view.frame();
      expect(closedFrame).toContain("Edit");
      expect(closedFrame).toContain("src/app.ts");
      expect(closedFrame).toContain("+4");
      expect(closedFrame).toContain("-2");
      expect(closedFrame).toContain("0.4 s");
      expect(closedFrame).not.toContain("Diff body payload");

      await t.view.user.press(t.view.getByRole("button", { name: "Edit" }));
      expect(t.view.frame()).toContain("Diff body payload");
    } finally {
      await t.view.unmount();
    }
  });

  it("wires ApproveCard Allow and Deny actions", async () => {
    let approved = 0;
    let denied = 0;
    const t = await mountKit(
      <ApproveCard
        title="Run command"
        target="git status"
        note="Nothing runs until you allow."
        onApprove={() => {
          approved += 1;
        }}
        onDeny={() => {
          denied += 1;
        }}
      >
        git status --short
      </ApproveCard>,
    );
    try {
      const frame = t.view.frame();
      expect(frame).toContain("Run command");
      expect(frame).toContain("Needs approval");
      expect(frame).toContain("git status --short");
      await t.view.user.press(t.view.getByRole("button", { name: "Allow" }));
      await t.view.user.press(t.view.getByRole("button", { name: "Deny" }));
      expect(approved).toBe(1);
      expect(denied).toBe(1);
    } finally {
      await t.view.unmount();
    }
  });
});
