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
  type ReviewCommandResult as CommandResult,
  type ReviewCommandRunner as CommandRunner,
  type ReviewPreparation,
  type ReviewRefusal,
  type ReviewRefs,
  type ReviewResolution,
  type ReviewRequestInput,
  type TicketExtraction,
} from "@synthryn/sypi-coding-agent";
