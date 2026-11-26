import type { FixtureScript } from "./runtime.ts";

/** Results as the search-fetch plugin returns them (a live DuckDuckGo search and a documentation page, trimmed). */
const SEARCH = {
  sourceUrl: "https://html.duckduckgo.com/html/?q=rust+programming+language",
  engine: "duckduckgo",
  results: [
    {
      title: "Rust Programming Language",
      url: "https://rust-lang.org/",
      snippet:
        "Rust is a fast, reliable, and productive programming language that can run on embedded devices, web services, and more. Learn how to get started, why Rust is different, and what companies are using it",
      engine: "duckduckgo",
    },
    {
      title: "Rust (programming language) - Wikipedia",
      url: "https://en.wikipedia.org/wiki/Rust_(programming_language)",
      snippet:
        "Rust (programming language) ... Rust is a general-purpose programming language that emphasizes performance, type safety, concurrency, and memory safety. Rust supports multiple programming paradigms. I",
      engine: "duckduckgo",
    },
    {
      title: "Getting started - Rust Programming Language",
      url: "https://rust-lang.org/learn/get-started/",
      snippet:
        "Learn how to install Rust, use Cargo, and write a small app with a dependency. Find out more about Rust, its features, and its community.",
      engine: "duckduckgo",
    },
    {
      title: "The Rust Programming Language",
      url: "https://doc.rust-lang.org/book/",
      snippet:
        "The Rust Programming Language by Steve Klabnik, Carol Nichols, and Chris Krycho, with contributions from the Rust Community This version of the text assumes you're using Rust 1.98.0 (released 2026-08-",
      engine: "duckduckgo",
    },
    {
      title: "Rust Tutorial - W3Schools",
      url: "https://www.w3schools.com/rust/",
      snippet:
        "Rust is a popular programming language used to build everything from web servers to game engines.",
      engine: "duckduckgo",
    },
  ],
  truncated: true,
};
const PAGE = {
  sourceUrl: "https://doc.rust-lang.org/book/ch01-01-installation.html",
  contentType: "text/html",
  truncated: false,
  format: "markdown",
  title: "Installation - The Rust Programming Language",
  text: "## Installation\n\nThe first step is to install Rust. We’ll download Rust through `rustup`, a command line tool for managing Rust versions and associated tools. You’ll need an internet connection for the download.\n\nNote: If you prefer not to use `rustup` for some reason, please see the [Other Rust Installation Methods page](https://forge.rust-lang.org/infra/other-installation-methods.html) for more options.\n\nThe following steps install the latest stable version of the Rust compiler. Rust’s stability guarantees ensure that all the examples in the book that compile will continue to compile with newer Rust versions. The output might differ slightly between versions because Rust often improves error messages and warnings. In other words, any newer, stable version of Rust you install using these steps should work as expected with the content of this book.\n\n### Command Line Notation\n\nIn this chapter and throughout the book, we’ll show some commands used in the terminal. Lines that you should enter in a terminal all start with `$`. You don’t need to type the `$` character; it’s the command li",
  offset: 0,
  totalBytes: 9400,
  nextOffset: 1100,
};

/** A web search, then a fetched page cut into pages. */
export const web: FixtureScript = {
  async run(turn) {
    turn.begin("Find the Rust installation guide and show me how to install it.");
    await turn.say("assistant-1", "assistant", "Searching first. ");
    await turn.tool("tool-search-1", "web.search", "rust programming language", [
      JSON.stringify(SEARCH),
    ]);
    await turn.tool("tool-fetch-1", "web.fetch", PAGE.sourceUrl, [JSON.stringify(PAGE)]);
    await turn.say("assistant-2", "assistant", "The page covers installing with rustup.");
  },
};
