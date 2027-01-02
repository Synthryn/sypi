import {
  boolSetting,
  choiceSetting,
  intSetting,
  sensitive,
  type ReadSetting,
} from "../registry.ts";
import { textTable, textValues, type TextValues } from "../text-table.ts";

const UI = { tab: "Interface", group: "Change-by-change approval" } as const;

const details = textTable(
  "approvals",
  { group: "Approvals" },
  {
    detailsOff: [
      "Your settings hide what is asked for. Show all shows it.",
      "Details off note",
      "Shown when `approvals.showArguments` or `approvals.showDiff` leaves the request's details off the card.",
    ],
    notShown: [
      "Rows not shown yet: {count}",
      "Skipped rows note",
      'Shown in place of "More below" after a jump over rows of a request, until they were on screen; {count} is how many. The key that leads there follows, and a press shows them.',
    ],
  },
);
/** Said on any request's card, not on a review alone; a project file cannot blank them. */
const DETAILS_TEXT = {
  detailsOff: sensitive(details.detailsOff),
  notShown: sensitive(details.notShown),
};

const REVIEW_TEXT = textTable("approvals", UI, {
  reviewHunk: [
    "Change {n} of {total} \u00b7 line {line}",
    "Change heading",
    "Heading of one change of an edit being reviewed; {n}, {total}, {line}, {added} and {removed}.",
  ],
  reviewEdited: ["edited", "Edited mark", "Shown on a change whose new text you rewrote."],
  reviewMasked: [
    "hides a secret \u00b7 keep or drop it only",
    "Secret change note",
    "Shown on a change that contains a masked secret, which cannot be rewritten.",
  ],
  reviewApply: [
    "Apply {kept} of {total}",
    "Apply button",
    "Button that writes only the changes you kept; {kept} and {total}.",
  ],
  reviewWhole: [
    "Review as a whole",
    "Whole review button",
    "Button that goes back to the single diff and the usual allow buttons.",
  ],
  reviewByChange: [
    "Review change by change",
    "Change review button",
    "Button that offers keeping or dropping each change on its own.",
  ],
  reviewCheckOn: ["\u2611", "Kept checkbox", "Marker of a change that will be applied."],
  reviewCheckOff: ["\u2610", "Dropped checkbox", "Marker of a change that will not be applied."],
  reviewHints: [
    "{next}/{prev} move  {toggle} keep or drop  {all} keep all  {none} drop all  {edit} rewrite  Enter apply  Esc back",
    "Key hints",
    "Hints under the changes; pairs of key, two spaces, meaning. {next}, {prev}, {toggle}, {all}, {none} and {edit} are the keys below.",
  ],
  reviewEditHints: [
    "Esc stop rewriting  Ctrl+{reset} undo the rewrite",
    "Rewrite hints",
    "Hints while a change's new text is being rewritten; {reset} is the key (with Ctrl) that undoes it.",
  ],
  reviewKeyNext: ["j", "Next change key", "Moves to the next change."],
  reviewKeyPrev: ["k", "Previous change key", "Moves to the previous change."],
  reviewKeyToggle: [
    "space",
    "Keep or drop key",
    "Keeps or drops the change under the cursor; write a space as space.",
  ],
  reviewKeyAll: ["a", "Keep all key", "Keeps every change."],
  reviewKeyNone: ["r", "Drop all key", "Drops every change."],
  reviewKeyEdit: ["e", "Rewrite key", "Rewrites the new text of the change under the cursor."],
  reviewKeyReset: [
    "u",
    "Undo rewrite key",
    "Pressed with Ctrl while rewriting: puts back the model's new text of the change.",
  ],
});

const reviewEnabled = boolSetting({
  id: "approvals.reviewEnabled",
  default: true,
  description:
    "Offer keeping or dropping each change of an edit approval on its own when the edit has several.",
  ui: { ...UI, label: "Change-by-change review" },
});
const reviewDefault = choiceSetting({
  id: "approvals.reviewDefault",
  default: "all",
  options: ["all", "none"] as const,
  description: "Which changes start out kept when a review opens: all of them or none.",
  ui: { ...UI, label: "Changes kept at the start" },
});
const reviewMinHunks = intSetting({
  id: "approvals.reviewMinHunks",
  default: 2,
  min: 2,
  max: 50,
  description: "Fewest separate changes an edit needs before it is offered change by change.",
  ui: { ...UI, label: "Fewest changes to review" },
});
const reviewEdit = boolSetting({
  id: "approvals.reviewEdit",
  default: true,
  description: "Let a kept change's new text be rewritten before it is applied.",
  ui: { ...UI, label: "Rewrite changes" },
});

export const APPROVAL_REVIEW_SETTINGS = [
  ...Object.values(DETAILS_TEXT),
  ...Object.values(REVIEW_TEXT),
  reviewEnabled,
  reviewDefault,
  reviewMinHunks,
  reviewEdit,
] as const;

export type ApprovalReviewConfig = TextValues<typeof DETAILS_TEXT> &
  TextValues<typeof REVIEW_TEXT> & {
    readonly reviewEnabled: boolean;
    readonly reviewDefault: "all" | "none";
    readonly reviewMinHunks: number;
    readonly reviewEdit: boolean;
  };

export function approvalReviewConfig(get: ReadSetting): ApprovalReviewConfig {
  return {
    ...textValues(DETAILS_TEXT, get),
    ...textValues(REVIEW_TEXT, get),
    reviewEnabled: get(reviewEnabled),
    reviewDefault: get(reviewDefault),
    reviewMinHunks: get(reviewMinHunks),
    reviewEdit: get(reviewEdit),
  };
}
