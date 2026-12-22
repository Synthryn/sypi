# Spelling

Checks the words of each message you send with your machine's spell checker.

- **Checker:** the macOS spell checker (NSSpellChecker, through `osascript`) on a Mac; `aspell`, else
  `hunspell`, when installed elsewhere. With none, the package stays quiet and the status line says
  `Spelling: no checker (install aspell)`.
- **Name typos** (`typoDetection`, on): after you send a message the status line reads
  `Typo: recieve → receive`.
- **Complete words I spell correctly** (`autocomplete`, on): words of your sent messages that the checker
  accepts finish the word you are typing (Tab); a typo is never learned as a word.
- **Offer corrections of my typos** (`autocorrect`, off): the right spelling of each word you misspelt
  comes first in those words.

Nothing is sent anywhere and no model is asked. Code, links, paths and CamelCase words are skipped.
Words are checked in one batch per message, off the event path, so typing is never held up. The
vocabulary lives in memory for this run only.

Limits: SyPi gives a package no view of the draft, so the package cannot underline a typo as you type or
rewrite it; it works on what you sent. When another package (prompt-suggest word completion) also offers
words, the newest offer is the one used.

## Install

```sh
sypi --plugin install spelling
```

Or open `/plugins` in a session, choose **Spelling**, review it and press **Install**. Installing grants nothing by
itself: tools and commands ask for consent. Enable, disable or remove the plugin from `/plugins`.
