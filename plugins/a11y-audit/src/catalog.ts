export const IMPACTS = ["critical", "serious", "moderate", "minor"] as const;
export type Impact = (typeof IMPACTS)[number];

export interface RuleInfo {
  readonly id: string;
  readonly impact: Impact;
  /** WCAG success criterion, for the person's reference. */
  readonly wcag: string;
  /** What is wrong and what to change, in one or two sentences. */
  readonly help: string;
}

const rule = (id: string, impact: Impact, wcag: string, help: string): RuleInfo => ({
  id,
  impact,
  wcag,
  help,
});

/** Every rule the page code checks; an id the page reports that is not here is dropped. */
export const CATALOG: readonly RuleInfo[] = [
  rule(
    "image-alt",
    "critical",
    "1.1.1",
    'Pictures need a text alternative: add an alt attribute (alt="" for decoration) or an aria-label.',
  ),
  rule(
    "button-name",
    "critical",
    "4.1.2",
    "Buttons need a name: put text inside, or add aria-label or aria-labelledby.",
  ),
  rule(
    "label",
    "critical",
    "4.1.2",
    "Form fields need a label: add a <label for>, wrap the field in one, or add aria-label. A placeholder is not a label.",
  ),
  rule(
    "video-caption",
    "critical",
    "1.2.2",
    'Videos with sound need captions: add a <track kind="captions">.',
  ),
  rule(
    "meta-refresh",
    "critical",
    "2.2.1",
    "A page that refreshes itself on a timer takes control from the person: remove the delay.",
  ),
  rule(
    "aria-valid-attr",
    "critical",
    "4.1.2",
    "This aria-* attribute does not exist: fix the spelling or remove it.",
  ),
  rule(
    "link-name",
    "serious",
    "2.4.4",
    "Links need a name: put text inside, or add aria-label or aria-labelledby.",
  ),
  rule(
    "frame-title",
    "serious",
    "4.1.2",
    "Frames need a title attribute that says what they hold.",
  ),
  rule("document-title", "serious", "2.4.2", "The page needs a non-empty <title>."),
  rule("html-has-lang", "serious", "3.1.1", 'Set the page language: <html lang="en">.'),
  rule(
    "html-lang-valid",
    "serious",
    "3.1.1",
    "The lang value is not a valid language tag: use a code such as en or pt-BR.",
  ),
  rule(
    "color-contrast",
    "serious",
    "1.4.3",
    "Text needs enough contrast with its background (4.5:1, 3:1 for large text): darken the text or lighten the background.",
  ),
  rule(
    "meta-viewport",
    "serious",
    "1.4.4",
    "The viewport must not stop zooming: remove user-scalable=no and a low maximum-scale.",
  ),
  rule(
    "aria-valid-role",
    "serious",
    "4.1.2",
    "This role is not a real ARIA role: fix the spelling or use a native element.",
  ),
  rule(
    "aria-required-attr",
    "serious",
    "4.1.2",
    "This role needs an attribute that carries its state (for example aria-checked); add it and keep it updated.",
  ),
  rule(
    "aria-reference",
    "serious",
    "1.3.1",
    "This aria attribute names an id that is not in the page: fix the id or remove the attribute.",
  ),
  rule(
    "aria-hidden-focus",
    "serious",
    "4.1.2",
    'Hidden-from-assistive-tech content must not be focusable: remove aria-hidden, or make the focusable things inside not tabbable (tabindex="-1" or inert).',
  ),
  rule(
    "tabindex-positive",
    "serious",
    "2.4.3",
    "A tabindex above 0 changes the tab order unpredictably: use 0, or fix the order in the document.",
  ),
  rule(
    "focusable-name",
    "serious",
    "4.1.2",
    "A focusable element with no name is announced as nothing: give it text or an aria-label, or make it not focusable.",
  ),
  rule(
    "click-handler-semantics",
    "serious",
    "2.1.1",
    "An element with a click handler that is not a button or link cannot be reached by keyboard: use a <button>, or add role and tabindex and key handling.",
  ),
  rule(
    "deprecated-motion",
    "serious",
    "2.2.2",
    "Blinking and scrolling elements cannot be paused: replace them with static content.",
  ),
  rule(
    "table-header",
    "moderate",
    "1.3.1",
    'A data table needs header cells: use <th> (with scope) for headers, or role="presentation" for a layout table.',
  ),
  rule(
    "heading-order",
    "moderate",
    "1.3.1",
    "Heading levels should go down one at a time: do not skip from one level to a deeper one.",
  ),
  rule(
    "empty-heading",
    "moderate",
    "2.4.6",
    "A heading with no text is announced as empty: add text or remove the element.",
  ),
  rule("page-has-h1", "moderate", "2.4.6", "The page needs one <h1> that names it."),
  rule(
    "landmark-main",
    "moderate",
    "1.3.1",
    "The page needs a <main> landmark around its primary content.",
  ),
  rule("landmark-one-main", "moderate", "1.3.1", "The page has more than one <main>: keep one."),
  rule("duplicate-id", "minor", "4.1.1", "An id must be unique in the page: rename the repeats."),
];

export const INFO = new Map(CATALOG.map((info) => [info.id, info]));
/** Lower index is worse. */
export const rank = (impact: Impact) => IMPACTS.indexOf(impact);
