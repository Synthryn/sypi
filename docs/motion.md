# Motion language

How this interface moves. Motion here is a standard, not a mood: an animation
either says something a still frame cannot, or it does not ship.

The rules are code, not prose. `packages/coding-agent/src/core/tui/motion.ts`
holds the registry, and `packages/coding-agent/test/tui-motion.test.ts` asserts
the invariants this page states.

## What may animate

Every animation the product runs is a row in `MOTION_SPECS`. There is no other
way to animate: a surface that reaches for a timer without a row has no frame
budget, no stated reason, and no way for a user to switch it off.

| id                 | intensity | period | duration  | why                                                     |
| ------------------ | --------- | ------ | --------- | ------------------------------------------------------- |
| `activity`         | essential | 120ms  | sustained | a stopped mark and a live one look identical without it |
| `onboarding.intro` | signature | 80ms   | 800ms     | first run introduces sypi once without delaying input   |

Three intensities, and they are a ladder rather than a taste:

- **essential** carries meaning a still frame cannot. The live indicator's mark
  is the whole category: without it, a running turn and a hung one look the same.
- **decorative** is polish. It is the first thing a reduced setting drops, and
  losing it costs the user no information.
- **signature** is the one deliberately elaborate moment. The registry admits
  exactly one, it is spent at first run, and the suite fails on a second.

## Where it may animate

A level alone is not enough, because the same animation is welcome in one place
and hostile in another. Every surface declares what it is doing to the user:

| surface    | what it is                         | may run                          |
| ---------- | ---------------------------------- | -------------------------------- |
| `settled`  | being read - a finished entry      | nothing                          |
| `live`     | reporting work in flight           | essential                        |
| `operated` | being driven by the user right now | essential, decorative, signature |

The rule that follows: **nothing animates on a surface that is being read.**
A terminal that is being scrolled or copied out of must not be repainting, and
a transcript entry that has settled is finished changing.

## For how long

A period is milliseconds between repaints, not a target frame rate. Every
terminal frame is a full redraw over a stream, so the cost is real and a slow
link turns a generous budget into visible tearing.

`reduced` admits the essential rows and nothing else, and it stretches their
period fourfold. That is why it is the right default over a multiplexer or an
ssh session, and not only an accessibility preference. `none` admits nothing
and returns a period of zero. A zero period means the caller schedules no timer
at all, rather than polling and discarding.

A finite animation holds its last frame once its duration is spent. That is
deliberate: the last frame and the still frame are the same lines, so a user at
`reduced` or `none` sees the finished state immediately and loses nothing.

## What motion may never do

- **Never delay input.** Every animation is a pure function of elapsed time. It
  holds no lock and queues no keypress; the surface that owns input still owns it
  while the frames run.
- **Never block progress.** The signature moment is skippable, and skipping it
  is a jump to the settled frame, never a cancel with side effects.
- **Never be the only carrier of information.** If a still frame cannot say it,
  the surface says it in words as well.

## Switching it off

`profile.ui.motion` takes `full` (default), `reduced`, or `none`. Two
environment variables win over the profile, in this order: `NO_MOTION` set to
anything other than empty or `0` forces `none`, then `SYPI_MOTION` names a
level directly.

## Adding an animation

1. Add a row to `MOTION_SPECS` with an intensity, a period, a duration, and a
   one-sentence reason naming what the movement says.
2. Give it a still form. The settled frame is it; if there is no sensible
   settled frame, the animation is carrying information a still surface cannot,
   and the design is wrong.
3. Gate it on `motionAllowed(level, intensity, surface)` and schedule it on
   `motionPeriodMs(...)`. A zero period means do not start a timer.

If the row wants `signature`, the answer is no. There is one, it is spent, and
`admits exactly one signature moment` in the suite fails on a second.

## Next

- [command-bar.md](command-bar.md) - the bar a new command or tool must clear.
- [philosophy.md](philosophy.md) - the design values behind these rules.
