/** Compatibility re-exports for source-checkout callers. Package core owns review policy. */
export {
  AGAINST,
  budgetDiff,
  buildReviewRequest,
  extractTicket,
  parseReviewArgs,
  prepareReview,
  resolveReviewRefs,
  validateTicket,
  type CommandResult,
  type CommandRunner,
  type ReviewPreparation,
  type ReviewRefusal,
  type ReviewRefs,
  type ReviewResolution,
  type ReviewRequestInput,
  type TicketExtraction,
} from "../packages/coding-agent/src/core/checkpoint-review.ts";
