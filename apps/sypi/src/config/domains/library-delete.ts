import { textTable } from "../text-table.ts";

const UI = { tab: "Interface", group: "Session library" } as const;

/** The words and keys of deleting, pinning and renaming in the session library (same `library.*` settings). */
export const LIBRARY_DELETE_TEXT = textTable("library", UI, {
  keyDelete: [
    "ctrl+x",
    "Delete key",
    "Deletes the selected session, or every marked one, after asking.",
  ],
  keyDeleteAll: [
    "alt+x",
    "Delete all key",
    "Deletes every listed session after asking; pinned sessions and the open one are kept.",
  ],
  keyPack: [
    "ctrl+k",
    "Pack key",
    "Writes the selected session to a pack file (`sypi-session-<id>.tar`) in the folder SyPi started in. Import it with `sypi --unpack`.",
  ],
  packDone: [
    "Packed to {path} ({messages} messages, {files} files)",
    "Pack notice",
    "Shown after a session was packed; {path}, {messages} and {files} say where and what.",
  ],
  packFailed: [
    "Could not pack: {reason}",
    "Pack failure",
    "Shown when a session could not be packed; {reason} is why.",
  ],
  packUnavailable: [
    "This runtime cannot pack sessions",
    "Pack unavailable",
    "Shown when the runtime has no session packs.",
  ],
  pinLabel: ["Pin", "Pin button", "Label of the button that pins the selected session."],
  unpinLabel: ["Unpin", "Unpin button", "Label of the button that unpins the selected session."],
  markAllLabel: [
    "Mark all",
    "Mark all button",
    "Label of the button that marks every listed session.",
  ],
  clearMarksLabel: [
    "Clear marks",
    "Clear marks button",
    "Label of the mark-all button once every listed session is marked; it clears the marks.",
  ],
  deleteLabel: [
    "Delete",
    "Delete button",
    "Label of the button that deletes the selected session.",
  ],
  deleteAllLabel: [
    "Delete all",
    "Delete all button",
    "Label of the button that deletes every listed session.",
  ],
  deleteAllKeyed: [
    "Delete all ({key})",
    "Delete all button with its key",
    "The delete-all button on a keyboard, naming the key that presses it; {key} is that key.",
  ],
  deleteOne: [
    "Delete {title}? Its saved messages and helper-agent records are removed for good. Stored outputs, such as saved tool results, stay until they expire.",
    "Delete question",
    "Asked before one session is deleted; {title} is its name.",
  ],
  deleteMany: [
    "Delete {count} sessions? Their saved messages and helper-agent records are removed for good. Stored outputs, such as saved tool results, stay until they expire.",
    "Delete several question",
    "Asked before the marked sessions are deleted; {count} is how many.",
  ],
  deleteEvery: [
    "Delete the {count} listed sessions? Pinned sessions and the open one are kept. Their saved messages and helper-agent records are removed for good. Stored outputs stay until they expire.",
    "Delete all question",
    "Asked before every listed session is deleted; {count} is how many.",
  ],
  deleteConfirmLabel: ["Delete", "Delete confirm button", "Confirms the deletion."],
  deleteKeepLabel: ["Keep", "Delete cancel button", "Cancels the deletion."],
  deleteResult: [
    "{done} deleted, {failed} failed",
    "Deletion result",
    "Notice after a deletion that did not fully succeed; {done} and {failed} are counts.",
  ],
  deleteActive: [
    "{title} is the open session. Open another one first.",
    "Open session refusal",
    "Shown when the only session chosen for deletion is the open one; {title} is its name.",
  ],
  deleteNothing: [
    "Nothing to delete: pinned sessions and the open one are kept.",
    "Nothing to delete",
    "Shown when delete all finds no session it may delete.",
  ],
  deleteUnavailable: [
    "This runtime cannot delete sessions",
    "Delete unavailable",
    "Shown when the runtime has no session deletion.",
  ],
  hintsDelete: [
    "Enter delete  Esc keep",
    "Delete hints",
    "Key hints while a deletion waits for an answer.",
  ],
  renamed: [
    "Session renamed to {title}",
    "Renamed notice",
    "Shown by /rename after it named the session; {title} is the new name.",
  ],
  renameFailed: [
    "Could not rename: {reason}",
    "Rename failure",
    "Shown when /rename could not name the session; {reason} is why.",
  ],
  renameNothing: [
    "Nothing to name yet: send a message first.",
    "Nothing to name",
    "Shown when /rename has no name to give and the session has no message to name it from.",
  ],
});
