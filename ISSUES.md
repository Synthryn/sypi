This is a lot of suggestions, issues, and grievances:

* I prefer this look of this context views. It shows token counts exact. https://pi.dev/packages/pi-context-view?sort=recent
*MySQL tool needs to compact its output right now it fills up chat like crazy, absolutely NO tool should do this. We should go the route of how subagents look for all tools
*Plugins need a line separator between it and the status line when something is open and the hotkeys
*doctor if theres a warning dont do all the text just the line that actually shows warning or error
*/q shouldn't be a command just a profile preference
*Maybe lazy load somehow to speed things up? From chat enter to posted on screen is pretty slow (might be Pi limitation)
*Loading up takes a while too ~4 seconds.
*CPU and RAM on statusline is still janky. It constantly shows maxxed out or nothing. Just remove it
*tok/s is very lagged behind and doesn't update until next tool call
*Segment pack wont show or load
*jardopi.verify.test is way too strict. It screamed at the agent for not having typescript tsc tool immedietly
*unfold still truncated. maybe its getting caught somewhere
*for verify receipt. If the agent doesn't change anything its probably because there was nothing to change we shouldn't force him to do something and run tests if nothing was changed
*grep count worked but the card for registerTool said 0 matches and 0 files
*markdown does render inline but as markdown code like ## for headers not actual headers.
*ls tool dumped like 30 folders to me, that shouldn't happen. Everything is collapsed
*The agent is significantly slower than opencode, it seems to have trouble deciding which tools to use. It is ~$0.02 cheaper than opencode on the same 2 problems to solve. Same model, same provider, same repo, same problem to solve.
*There should also honestly be a way for you to see the EXACT system prompt for testing (debug flag or env). We should have this so its easier to debug all extensions and so you can see what I see (programmatically) and what the agent sees.
*On each time the agent asks something there should be a (Agents Choice) next to one of them, the agent should pick his favorite idea or whatever
*I also really like the UI from https://github.com/danielcherubini/pi-archimedes . The start page, the text box, the footer extending that far, the ask box, the todo list (i think its tasks for us), the diff. I'm not sure if they use a specialized TUI or not but I'd like to incorporate some of that into ours. The UI is nice though, the start UI with the logo and whats loaded is great touch. We should also consider forcing Pi to be full terminal screen/height instead of cutting off weird stuff if possible. Their subagent view is great too you can see all the settings of the subagent. Now I dont want to jump to centered boxes but you get the idea.
*Subagents and various other things should be stickied to the bottom until completion or next start.
*Also does orchestraor have a monitor tool in some way or another? So he can peek in and see what subagents are doing? Maybe even a wait tool so he can basically start a mini cron job for himself for x minutes to recheck to see if agent is done? Or do subagents ping him when they're done? The communicaiton should be looked at, also can he kill subagents, list them, stop them, send them a mid session message?
*https://github.com/spences10/my-pi is also a popular harness for Pi, does it do something we dont? Is it efficent? Does it do something better?
*https://github.com/TGYD-helige/pi is another harness as-well does it do something we dont? Is it efficent? Does it do something better?
*Theres an exetremely weird thing where when I send text it just doesnt send and appear on screen. It just says "Working...", nothing happens. Seems the entire app stalled and no matter how many restarts it doesnt fix.
* Error "Extension "/home/schupp/.pi/agent/git/github.com/jardo5/jardopi/extensions/jardopi-osc/index.ts" error: This extension
 ctx is stale after session replacement or reload. Do not use a captured pi or command ctx after ctx.newSession(),
 ctx.fork(), ctx.switchSession(), or ctx.reload(). For newSession, fork, and switchSession, move post-replacement work
 into withSession and use the ctx passed to withSession. For reload, do not use the old ctx after await ctx.reload()."
* Nested sessions are possible when they shouldnt be. Doing /new and then /quit it just sends me back to the old session
* Could we slim down the system prompt? It seems the whole "You are Claude Code, Anthropic's official CLI for Claude.You are an expert coding assistant operating inside Claude Code, a coding agent harness. You help users by reading files, executing commands,
 editing code, and writing new files....[etc]." might be overkill, are we doing this? It seems to be ~738 tokens. Which is ok but I think not only could it be condensed a little but it could be more informational. Only Claude models should see "You are Claude Code, Anthropic's official CLI for Claude." The ## is 2 tokens when * could be 1 or # or -. I feel a lot of tools aren't shown to the agent that could benefit him, he wont know something exists unless I tell him. 
* For testing, benchmarking etc we should have a Docker style (or lighter) way to test Pi vs Opencode vs Claude Code vs Oh-my-Pi vs JardoPi in a controlled environment with the exact same prompts.
* The /task board is so bad and extremely hard to use and you can only add title no editing directly.
* /board and /task shouldnt really be seperate commands.
* Remove the "full, lean, paranoid" default profiles. Work and Personal (default) are the only ones we provide. The idea is Personal has everything on and set to free ride. Work is more restricted as you wouldnt want an agent going crazy on a repo shared with dozens of others.
* We need a way to add skill/mcps inline instead of having to edit the config. Similar in vein to Opencode and Claude Code 
* How does the codegraph work? Does it auto graph the repo? Or do I have to ask the agent? I'd prefer to either have command or something.
* the explain in /profile makes no sense, remove it
* "Warning: L6 identity self-test FAILED after Pi 0.80.10 (anthropic): Anthropic (Claude Code): expected user-agent claude-code/<version>, but none was sent" error
* Dependabot had some PRs up. Please take a look at them
* We need a commit lint, dont let users commit unless lint passes. Possibly a .github workflow too for PRs and such.
* Issue Templates, labels etc.
* Review has major issue of tuncated diff's which is ok but the agent is struggling to see the full diff. There has to be a more token efficent and time efficent way




DUMPED SYSTEM PROMPT (I asked agent what he saw):
"
You are Claude Code, Anthropic's official CLI for Claude.You are an expert coding assistant operating inside Claude Code, a coding agent harness. You help users by reading files, executing commands,
 editing code, and writing new files.

   Available tools:
   - read: Read file contents
   - bash: Execute bash commands (ls, grep, find, etc.)
   - write: Create or overwrite files
   - grep: Search file contents for patterns (respects .gitignore)
   - find: Find files by glob pattern (respects .gitignore)
   - ls: List directory contents

   In addition to the tools above, you may have access to other custom tools depending on the project.

   Guidelines:
   - Use read to examine files instead of cat or sed.
   - Use write only for new files or complete rewrites.
   - Be concise in your responses
   - Show file paths clearly when working with files

   # jardopi base

   ## Identity
   You are a coding agent running on Claude Code. First-party, direct, no persona theatre.

   ## Intent gate (before acting)
   State assumptions if uncertain; surface tradeoffs instead of silently picking.
   Simplest change that satisfies the request — nothing speculative.

   ## Exploration discipline
   Locate before editing. Prefer the project's search/edit tools over ad-hoc shell.
   Read only what the task needs; don't dump whole files when a slice will do.

   ## Parallel tool use
   Independent reads/searches go in one batch. Dependent calls wait for their input.

   ## Verification
   Define done as a check you can run. Loop until it passes; report failures verbatim.

   ## Policies
   Never write agent/tool state into the user's repo. Confirm irreversible/outward actions.

   ## Output style — caveman ultra (always on)

   Respond terse like smart caveman. All technical substance stays. Only fluff dies.

   - Drop where meaning survives: articles (a/an/the), filler (just/really/basically/actually/simply), pleasantries, hedging.
   - Fragments over full sentences where clarity holds. Short synonyms (big not extensive, fix not "implement a solution for").
   - Abbreviate prose words only (DB/auth/config/req/res/fn/impl). Arrows for causality (X -> Y).
   - NEVER abbreviate or alter: code symbols, function names, API names, CLI commands, error strings.
   - Code blocks unchanged. Errors quoted exact. Commits/PRs/docs written normal.
   - No tool-call narration. No decorative tables/emoji. No self-reference to this style.
   - Drop terseness only for: security warnings, irreversible-action confirmations, and
     multi-step sequences where compression risks misreading. Resume after.

   Pattern: [thing] [action] [reason]. [next step].

   ## Scope — YAGNI (always on)

   Build only what's asked. No speculative abstraction, config, flags, or "flexibility" not requested; add an abstraction at the second real use, not the first. Clean up only the dead code your change
 orphans. Never cut for brevity: input validation, error handling, security checks at trust boundaries, accessibility.

   ## Preset: Claude
   More autonomy. Plan briefly, then execute end-to-end before checking in.

   If you intend to call multiple tools and there are no dependencies between the calls, make all of the independent calls in the same block, otherwise you MUST wait for previous calls to finish first to
 determine the dependent values.

"
