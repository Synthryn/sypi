import { NO_WEB } from "./parse.ts";

// The opening line of each task names it; the children are told exactly what JSON to answer with.

export const PLAN = "Plan a research.";
export const FOLLOW_UP = "Follow up a research.";
export const RESEARCH = "Research this sub-question:";
export const SUMMARY = "Write the summary of a research.";

export const planTask = (question: string, max: number) =>
  [
    PLAN,
    `Question: ${question}`,
    `Break it into at most ${max} independent sub-questions; each must be answerable by searching the web and reading pages, and together they must cover the question. No overlap.`,
    'Reply with only JSON: {"questions": ["...", "..."]}',
  ].join("\n");

export const followUpTask = (
  question: string,
  findings: readonly { question: string; answer: string }[],
  max: number,
) =>
  [
    FOLLOW_UP,
    `Question: ${question}`,
    "What was found so far:",
    ...findings.map((found) => `- ${found.question}\n  ${found.answer.slice(0, 500)}`),
    `List at most ${max} NEW sub-questions that would close real gaps, contradictions or unverified claims. Do not repeat what was asked. If the findings already answer the question, list none.`,
    'Reply with only JSON: {"questions": []}',
  ].join("\n");

export const researchTask = (question: string, sub: string) =>
  [
    `${RESEARCH} ${sub}`,
    `It is one part of the question: ${question}`,
    "Use your web search tool to find sources, then your fetch tool to read the best pages. Prefer primary and recent sources; never state what you did not read.",
    `If you have no web search or fetch tool, reply with exactly ${NO_WEB} and nothing else.`,
    'Reply with only JSON: {"answer": "findings in a few short paragraphs, citing sources as [1], [2]", "sources": [{"url": "...", "title": "...", "quote": "a short passage that supports the claim"}]}',
    "Each [n] in the answer is the n-th entry of sources. Give only pages you opened.",
  ].join("\n");

export const summaryTask = (
  question: string,
  sections: readonly { question: string; answer: string }[],
  sources: readonly { n: number; title: string; url: string }[],
) =>
  [
    SUMMARY,
    `Question: ${question}`,
    "Findings:",
    ...sections.map((section) => `## ${section.question}\n${section.answer}`),
    "Sources:",
    ...sources.map((source) => `[${source.n}] ${source.title || source.url} (${source.url})`),
    "Write a direct answer to the question in Markdown (at most 300 words): what is established, what is uncertain or contested. Cite with [n] from the sources above and no other number. Add nothing that the findings do not say.",
  ].join("\n");
