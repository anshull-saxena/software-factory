---
name: software-factory
description: A local software factory with a live dashboard. Three Claude Code workers take tasks from a queue, each in its own git worktree, plan, build and test them, and nothing merges until the person approves it. It learns from every decision. Use when the user asks to set up, start, open or stop the factory, to queue or "send to the factory" one or more tasks, to work on several things in parallel, to see what is waiting for review, or to teach the factory a rule.
---

# Software Factory

The factory lives in `factory/` at the root of the user's repo. The dashboard is http://localhost:4173. All the code is there already: never rebuild it by hand.

## Set up (only when `factory/start.sh` is missing, or the user asks to update)

1. Run `sh "<this skill's folder>/install.sh" "<repo root>"`. It copies the factory in and updates `.gitignore`. Running it again updates the code and keeps the queue, settings and lessons.
2. Learn who it is for. Use what you already know from this conversation, CLAUDE.md, AGENTS.md and memory. Ask only for what is missing, in one message, at most three questions:
   - What should it call you?
   - What do agents keep getting wrong for you?
   - Which repos should it work on, and what must it never touch?
3. Write `factory/config.json`, leaving out anything that matches the default:

   | Key | Default | Meaning |
   |---|---|---|
   | `owner` | first name from git | Name on the welcome screen |
   | `style` | plain, short English | How summaries should be written for this person |
   | `quotes` | none | 8 to 12 short, warm, funny lines about their work, shown on the welcome screen. Tease the work, never the person |
   | `planFirst` | `auto` | Show the plan before building: `auto` (only big changes), `always`, `never` |
   | `projects` | this repo | List of `{ name, path, base, setup, verify, rules, offLimits }`. `path` is relative to the repo root; other repos are fine. `verify` is the list of test commands, found on its own for npm, pnpm, yarn, bun, Cargo, Go and pytest. `offLimits` is a list of file patterns workers can neither read nor change |
   | `model` | the CLI's default | Model for the workers |
   | `maxUsdPerStep` | none | Spending limit for one step |
   | `stepTimeoutMinutes` | 30 | Time limit for one step |
   | `notify` | true | macOS notification when something needs them |

4. Save each thing agents get wrong as a rule: `./factory/start.sh learn "Show me the plan before a big change"`. Write rules a stranger could check. Never put secrets, or facts the person would not want in the repo, in the config or rules.
5. Run the project's own tests once. If they already fail, say so: every task will fail its checks until they pass.
6. Start it.

## Start and show it

Run `./factory/start.sh` in the background, wait for the address, then open http://localhost:4173 in the user's browser and tell them to press **Start the factory**. Work, and token use, begin only then. Do not press it for them.

## Everyday use

| The user wants | Do |
|---|---|
| Something built | `./factory/start.sh add "the task in their words"`. One command per separate task. Options: `--type=ask` for a question, `--type=alert` for something broken, `--project=name`, `--plan=always` |
| To know what is going on | `./factory/start.sh status` |
| To teach it something, or they correct you on how to work | `./factory/start.sh learn "the rule"`. Works while the factory is off |
| To see what it knows | `./factory/start.sh lessons` |
| To stop | `./factory/start.sh stop`. Open tasks carry on next time |

- When you work in this repo yourself, run `./factory/start.sh lessons` first and follow them.
- Approving and rejecting is the person's job. Never approve for them, by API or otherwise. If asked for an opinion, read the diff in `factory/state/runs/<task>.diff.patch` and give one.
- Tasks are built from committed code. If the work they mean is uncommitted, tell them before queueing it.
- `factory/state/NOW.md` always says where things stand. Read it, or hand it to another agent, to pick the work up cold.
- If the factory pauses, the dashboard says why: usually a usage limit or a signed-out CLI. It tries again within 30 minutes.
