import { boolSetting, intSetting, textSetting, type SettingDefinition } from "../registry.ts";

const ui = (group: string, label: string, tab = "Appearance") => ({ tab, group, label });
const text = (key: string, label: string, fallback: string, description: string) =>
  textSetting({
    id: `search.${key}`,
    default: fallback,
    description,
    ui: ui("Web cards", label, "Labels"),
  });

const searchShowUrl = boolSetting({
  id: "search.showUrl",
  default: true,
  description: "Show each web search result's address under its title.",
  ui: ui("Web search card", "Show addresses"),
});
const searchNumbered = boolSetting({
  id: "search.numbered",
  default: true,
  description: "Number the web search results.",
  ui: ui("Web search card", "Number results"),
});
const searchShowEngine = boolSetting({
  id: "search.showEngine",
  default: true,
  description: "Name the search engine that found each result.",
  ui: ui("Web search card", "Show engine"),
});
const searchSnippetLines = intSetting({
  id: "search.snippetLines",
  default: 2,
  min: 0,
  max: 20,
  description: "Lines of each result's excerpt; 0 hides the excerpt.",
  ui: ui("Web search card", "Excerpt lines"),
});
const searchMaxResults = intSetting({
  id: "search.maxResults",
  default: 10,
  min: 1,
  max: 100,
  description: "Most web search results a card lists.",
  ui: ui("Web search card", "Most results"),
});
const searchResultsLabel = text(
  "resultsLabel",
  "Results text",
  "{n} results",
  "Count line of a web search card; {n} is the number of results.",
);
const searchMoreLabel = text(
  "moreLabel",
  "More results text",
  "{n} more not shown",
  "Line for results beyond the limit or cut off by the tool; {n} is how many are known to be left out.",
);
const searchTruncatedLabel = text(
  "truncatedLabel",
  "Cut-off text",
  "the tool returned only part of the results",
  "Shown when the search tool says it cut its results.",
);
const searchMatchesLabel = text(
  "matchesLabel",
  "File matches text",
  "{n} matches in {files} files",
  "Count line of a file search card; {n} is the number of matches and {files} how many files hold them.",
);
const searchOffsetLabel = text(
  "offsetLabel",
  "Match at offset text",
  "{path} @{offset}",
  "One match of a file search that knows only its byte position; {path} and {offset}.",
);
const searchCopyLabel = text(
  "copyLabel",
  "Copy button",
  "copy",
  "Label of the button that copies a result's address.",
);
const searchCopiedLabel = text(
  "copiedLabel",
  "Copied text",
  "sent to clipboard",
  "Shown after an address was sent to the clipboard; a terminal cannot confirm that it arrived, so the default does not claim it.",
);
const fileText = (key: string, label: string, fallback: string, description: string) =>
  textSetting({
    id: `search.${key}`,
    default: fallback,
    description,
    ui: ui("File cards", label, "Labels"),
  });
const searchGlobLabel = fileText(
  "globLabel",
  "Path count text",
  "{n} paths",
  "Count line of a glob card; {n} is the number of paths.",
);
const searchGlobCutLabel = fileText(
  "globCutLabel",
  "Glob cut-off text",
  "more paths matched than are listed",
  "Shown when a glob found more paths than it returned.",
);
const searchGlobTimedOutLabel = fileText(
  "globTimedOutLabel",
  "Glob timeout text",
  "the search ran out of time",
  "Shown when a glob stopped walking the folders before it finished.",
);
const searchTreeLabel = fileText(
  "treeLabel",
  "Folder entries text",
  "{n} entries",
  "Count line of a folder listing; {n} is the number of entries.",
);
const searchTreeCutLabel = fileText(
  "treeCutLabel",
  "Folder cut-off text",
  "the listing was cut at its entry limit",
  "Shown when a folder listing left entries out.",
);
const searchImageLabel = fileText(
  "imageLabel",
  "Image details text",
  "{path} ({type}, {size} bytes)",
  "Line above a picture the read tool returned; {path}, {type} and {size} (bytes) describe it.",
);
export const searchShowNotice = boolSetting({
  id: "search.showNotice",
  default: true,
  description:
    "Show the caution an edit or write result carries, such as a file that looks generated.",
  ui: ui("File cards", "Show tool notices"),
});
export const fetchShowUrl = boolSetting({
  id: "search.fetchShowUrl",
  default: true,
  description: "Show the address of a fetched page.",
  ui: ui("Web fetch card", "Show address"),
});
export const fetchMarkdown = boolSetting({
  id: "search.fetchMarkdown",
  default: true,
  description: "Draw a fetched page's preview as Markdown; off shows it as plain text.",
  ui: ui("Web fetch card", "Render Markdown"),
});
export const fetchPreviewRows = intSetting({
  id: "search.fetchPreviewRows",
  default: 8,
  min: 1,
  max: 500,
  description: "Lines of a fetched page shown before 'show more'.",
  ui: ui("Web fetch card", "Preview lines"),
});
export const fetchMetaLabel = text(
  "fetchMetaLabel",
  "Page details text",
  "{type}, {size}",
  "Details line of a fetched page; {type} is its content type and {size} its size.",
);
export const fetchPageLabel = text(
  "fetchPageLabel",
  "Page range text",
  "bytes {from}-{to} of {total}",
  "Shown when a fetched document is longer than one page; {from} and {to} are byte offsets and {total} the document's size.",
);
export const fetchNextLabel = text(
  "fetchNextLabel",
  "Next page text",
  "more at offset {next}",
  "Shown after the page range when more of the document can be fetched; {next} is the offset to ask for.",
);
export const fetchStatusLabel = text(
  "fetchStatusLabel",
  "Status text",
  "HTTP {status}",
  "Status of a fetched page when the tool reports one; {status} is the code.",
);
export const fetchTruncatedLabel = text(
  "fetchTruncatedLabel",
  "Page cut-off text",
  "the tool cut the page short",
  "Shown when the fetch tool says it returned only part of the page.",
);
export const fetchMoreLabel = text(
  "fetchMoreLabel",
  "Expand button",
  "show {n} more lines",
  "Label of the button that shows the rest of a page; {n} is the number of lines left.",
);
export const fetchLessLabel = text(
  "fetchLessLabel",
  "Collapse button",
  "show less",
  "Label of the button that shortens an expanded page.",
);

export const SEARCH_SETTINGS = [
  searchShowUrl,
  searchNumbered,
  searchShowEngine,
  searchSnippetLines,
  searchMaxResults,
  searchResultsLabel,
  searchMoreLabel,
  searchTruncatedLabel,
  searchMatchesLabel,
  searchOffsetLabel,
  searchCopyLabel,
  searchCopiedLabel,
  searchGlobLabel,
  searchGlobCutLabel,
  searchGlobTimedOutLabel,
  searchTreeLabel,
  searchTreeCutLabel,
  searchImageLabel,
  searchShowNotice,
  fetchShowUrl,
  fetchMarkdown,
  fetchPreviewRows,
  fetchMetaLabel,
  fetchPageLabel,
  fetchNextLabel,
  fetchStatusLabel,
  fetchTruncatedLabel,
  fetchMoreLabel,
  fetchLessLabel,
] as const;

export interface SearchConfig {
  readonly showUrl: boolean;
  readonly numbered: boolean;
  readonly showEngine: boolean;
  readonly snippetLines: number;
  readonly maxResults: number;
  readonly resultsLabel: string;
  readonly moreLabel: string;
  readonly truncatedLabel: string;
  readonly matchesLabel: string;
  readonly offsetLabel: string;
  readonly copyLabel: string;
  readonly copiedLabel: string;
  readonly globLabel: string;
  readonly globCutLabel: string;
  readonly globTimedOutLabel: string;
  readonly treeLabel: string;
  readonly treeCutLabel: string;
  readonly imageLabel: string;
  readonly showNotice: boolean;
  readonly fetchShowUrl: boolean;
  readonly fetchMarkdown: boolean;
  readonly fetchPreviewRows: number;
  readonly fetchMetaLabel: string;
  readonly fetchPageLabel: string;
  readonly fetchNextLabel: string;
  readonly fetchStatusLabel: string;
  readonly fetchTruncatedLabel: string;
  readonly fetchMoreLabel: string;
  readonly fetchLessLabel: string;
}

export function searchConfig(get: <T>(definition: SettingDefinition<T>) => T): SearchConfig {
  return {
    showUrl: get(searchShowUrl),
    numbered: get(searchNumbered),
    showEngine: get(searchShowEngine),
    snippetLines: get(searchSnippetLines),
    maxResults: get(searchMaxResults),
    resultsLabel: get(searchResultsLabel),
    moreLabel: get(searchMoreLabel),
    truncatedLabel: get(searchTruncatedLabel),
    matchesLabel: get(searchMatchesLabel),
    offsetLabel: get(searchOffsetLabel),
    copyLabel: get(searchCopyLabel),
    copiedLabel: get(searchCopiedLabel),
    globLabel: get(searchGlobLabel),
    globCutLabel: get(searchGlobCutLabel),
    globTimedOutLabel: get(searchGlobTimedOutLabel),
    treeLabel: get(searchTreeLabel),
    treeCutLabel: get(searchTreeCutLabel),
    imageLabel: get(searchImageLabel),
    showNotice: get(searchShowNotice),
    fetchShowUrl: get(fetchShowUrl),
    fetchMarkdown: get(fetchMarkdown),
    fetchPreviewRows: get(fetchPreviewRows),
    fetchMetaLabel: get(fetchMetaLabel),
    fetchPageLabel: get(fetchPageLabel),
    fetchNextLabel: get(fetchNextLabel),
    fetchStatusLabel: get(fetchStatusLabel),
    fetchTruncatedLabel: get(fetchTruncatedLabel),
    fetchMoreLabel: get(fetchMoreLabel),
    fetchLessLabel: get(fetchLessLabel),
  };
}
