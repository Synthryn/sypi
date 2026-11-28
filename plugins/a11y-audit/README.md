# Accessibility audit (optional)

`@sypi/a11y-audit` is separately installed; core neither imports nor bundles it. It audits one web page for
accessibility problems with a rules engine that ships inside the package, run in a locally installed
Chromium-family browser (Google Chrome, Chromium, Microsoft Edge or Brave; the `engine` setting names an
executable) in headless mode with a throwaway profile. Nothing is downloaded, nothing is sent anywhere, and
the page is only read: nothing on it is clicked, typed into or submitted.

## What it adds

| Surface      | What it does                                                                                                                                                                                                                                                                                                                             |
| ------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/a11y`      | `/a11y [address or html file]` audits the page (the last one again with no argument, the `defaultUrl` setting the first time) and opens the panel: a chip per impact, then the violations grouped by impact. Each rule shows what is wrong and how to fix it, its elements (CSS selector and HTML snippet) and **Ask the agent to fix**. |
| `a11y.audit` | The model's read-only tool: `{url}` or `{path}` (an html file in the workspace). It gets the violations by impact with selectors, snippets and what to change, sized to fit the host's answer cap.                                                                                                                                       |

**Ask the agent to fix** puts a message on the message you are writing (client setting _Plugins > Buttons
that fill the message_); it names the rule and the first element and asks for a re-audit afterwards.

## What is checked

Missing text alternatives (`image-alt`), names for buttons, links, form fields and frames (`button-name`,
`link-name`, `label`, `frame-title`), colour contrast from computed styles (`color-contrast`, WCAG 1.4.3,
text over a picture is not judged), page title and language, heading order and empty headings, a main
landmark, duplicate ids, a viewport that stops zooming, meta refresh, data tables without header cells,
ARIA misuse (`aria-valid-role`, `aria-valid-attr`, `aria-required-attr`, `aria-reference`,
`aria-hidden-focus`), positive tabindex, focusable elements without a name and inline click handlers on
elements a keyboard cannot reach. Each rule has an impact (critical, serious, moderate, minor) and a WCAG
success criterion. The rules are this package's own code; they are not a copy of any other tool's rule set.

Automated rules catch only part of the problems: keyboard use and a screen reader still need a person, and a
page with no violations is not thereby accessible. The result says so.

## Targets and consent

An address must be `http` or `https` on a loopback host (`localhost`, `127.x.x.x`, `[::1]`, `*.localhost`)
unless the `allowRemote` setting is on. A `path` must be an `.html`, `.htm` or `.xhtml` file inside the
workspace (links are followed and must still end inside it) of at most `maxFileKilobytes`. A page that sends
the browser to an address the settings would not have allowed is not reported. The page is untrusted: its
text reaches the model only as bounded selectors and snippets, and the tool description tells the model to
treat them as data. `a11y.audit` goes through the host's ordinary plugin approval.

## Settings

| Setting                           | Default                  | Meaning                                                                      |
| --------------------------------- | ------------------------ | ---------------------------------------------------------------------------- |
| `enabled`, `modelTool`            | on, on                   | The plugin at all; whether the model may call `a11y.audit`                   |
| `defaultUrl`                      | `http://localhost:3000/` | What an audit with no target opens                                           |
| `allowRemote`                     | off                      | Audit addresses that are not loopback                                        |
| `engine`, `pathFolders`           | empty                    | The browser executable; folders searched for one                             |
| `viewportWidth`, `viewportHeight` | 1280, 800                | The window the page is laid out in (contrast and visibility depend on it)    |
| `settleSeconds`, `timeoutSeconds` | 1, 30                    | Wait after the page loads; the longest a whole audit takes                   |
| `minImpact`                       | `minor`                  | The least severe impact checked and reported                                 |
| `disabledRules`                   | none                     | Rule ids never checked                                                       |
| `contrastNormal`, `contrastLarge` | 45, 30                   | Contrast ratios in tenths (45 is 4.5:1) for normal and large text            |
| `nodesPerRule`, `snippetChars`    | 10, 160                  | Elements kept per rule; characters of their HTML                             |
| `toolRules`, `toolNodes`          | 30, 3                    | Most rules and elements per rule the model is told (fewer when over the cap) |
| `panelRules`, `panelNodes`        | 12, 2                    | Most rules expanded in the panel and elements shown per rule                 |
| `panelSnippets`, `askAgent`       | on, on                   | HTML snippets in the panel; the Ask the agent to fix button                  |
| `maxFileKilobytes`                | 1024                     | Largest html file `path` may name                                            |

The panel keeps inside the host's limits (128 nodes, 32 children a group, 64 KiB): rules that do not fit are
listed by name and element count at the end of their impact group.

## Without a browser

The call is refused with what to install; nothing is downloaded.
