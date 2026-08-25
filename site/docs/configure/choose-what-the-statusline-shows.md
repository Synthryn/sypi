# Choose what the statusline shows

Turn any of the 21 statusline segments on, turn it off, and put it where you want it.

```
/settings statusline-order
```

Press enter on the `statusline segments` row. The editor opens with a live preview at the top and
the segment list below it.

## Keys in the segment editor

| Key                                 | Effect                                              |
| ----------------------------------- | --------------------------------------------------- |
| space, enter, or click              | show or hide the selected segment                   |
| `shift+↑` / `shift+↓`, or `[` / `]` | move the selected segment one slot                  |
| `v`                                 | switch between the category view and the order view |
| `c`                                 | restore the built-in default order                  |
| esc                                 | close the editor                                    |

The category view lists segments by what they report, so you can find one. The order view lists
the shown segments in display order, then the hidden ones, so a move visibly relocates a row. A
move switches you to the order view first, because a swap is invisible in the category view.

Each row shows its position, its id, what it reports, and `on` or `off`. A hidden segment shows
`--` for its position.

## The 21 segments

| Group            | Segments                                                              |
| ---------------- | --------------------------------------------------------------------- |
| model & speed    | `model`, `tps`, `tempo`, `latency`                                    |
| context & tokens | `context`, `tokens`, `cache`                                          |
| cost & limits    | `cost`, `usage`, `usageLimit`, `blocked`                              |
| workspace & git  | `dir`, `branch`, `follow`                                             |
| session & agents | `profile`, `elapsed`, `goal`, `plan`, `agent`, `agentsPill`, `egress` |

The groups are how the editor lists them. They put no constraint on where a segment can sit in the
order. [Read the statusline](../session/read-the-statusline.md) says what each one reports.

## Turn the five extra readouts on

Five segments need a profile field as well as a place in the order. Listing one in the order alone
shows nothing.

| Profile field           | Turns on                   |
| ----------------------- | -------------------------- |
| `statusline.tempo`      | the `tempo` segment        |
| `statusline.latency`    | the `latency` segment      |
| `statusline.usageLimit` | the `usageLimit` peak pill |
| `statusline.follow`     | the `follow` segment       |
| `statusline.egress`     | the `egress` counter       |

One more toggle changes a segment rather than adding one: `statusline.contextMeter` redraws the
`context` cell as a fill bar instead of a bare percentage.

Set them in the active profile:

```json
{
  "statusline": {
    "contextMeter": true,
    "usageLimit": true,
    "tempo": true
  }
}
```

All six are off in a profile that does not mention them.

## Show nothing

Hide every segment in the editor. SyPi writes the marker `none`, because an empty list means "use
the built-in order" and would bring all 21 segments back.

## Where the order is stored

The editor writes `statusline.order` in the active profile, at
`~/.sypi/profiles/<name>.json`. A profile that shows seven segments reads:

```json
{
  "statusline": {
    "order": ["blocked", "model", "context", "usageLimit", "follow", "branch", "profile"]
  }
}
```

The list is a whitelist. Any segment not on it stays hidden. SyPi drops ids it does not know and
keeps only the first of a duplicate, so a hand-edited list never carries junk into the editor.

## Restore the built-in default

Press `c`, then enter to confirm:

```
restore the built-in default order? this overwrites your saved order and cannot be undone
```

Press esc to cancel. Confirming clears `statusline.order`, and every segment comes back in its
built-in position.

## If the editor is read-only

A trusted project that pins `statusline.order` in its own `.sypi/profile.json` wins over your
global profile. The editor lists the pinned order and refuses to write:

```
read-only · this project pins statusline.order in .sypi/profile.json
```

Edit that file, or drop project trust, to take the order back.

## Next

- [Read the statusline](../session/read-the-statusline.md) — what each segment reports
- [Change a profile setting](edit-a-profile.md) — set the `statusline` block by hand
- [Profile fields](../reference/profile-fields.md) — every profile field and its default
