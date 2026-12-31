<p align="center">
  <a href="https://cleanseal.in/factory"><img src="docs/hero.gif" width="100%" alt="The Software Factory dashboard: tasks roll along rails into three Claude workers, stop at an orange review gate, and ship once approved."></a>
</p>

# Factory by [Cleanseal](https://cleanseal.in)

Three Claude Code workers, one person who decides. Say what you want, roughly. Each worker plans, builds and tests in its own copy of your code. Nothing merges until you approve it, and every decision makes the next task better.

**3** tasks at once · **0** packages to install · **1** database file on your computer · **Free** and open source

## Install

In Claude Code:

```
/plugin marketplace add anshull-saxena/software-factory
/plugin install software-factory@software-factory
```

Then open your project and say **"set up the software factory"**. It asks up to three short questions, sets itself up around your answers, and opens the dashboard at `http://localhost:4173`. Press **Start the factory**.

<details><summary>Without the plugin</summary>

```sh
git clone https://github.com/anshull-saxena/software-factory
sh software-factory/skills/software-factory/install.sh /path/to/your/repo
cd /path/to/your/repo && ./factory/start.sh
```

</details>

**You need** [Claude Code](https://code.claude.com/docs) signed in, Node 22.18 or newer, and a git repo. Built and tested on macOS. Linux should work if Claude Code's sandbox does (it needs bubblewrap), but we haven't tested it. Windows isn't supported.

## What happens to a task

![The dashboard](docs/dashboard.png)

1. **Context.** A worker reads your code, the lessons that fit this task, and writes a short plan. If the change is big, you see the plan first.
2. **Act.** It builds the plan in a separate git worktree on its own branch. Your files stay as they are.
3. **Verify.** Your own test and lint commands run. Then a second Claude, which didn't write the code, reviews the change.
4. **You decide.** You get three plain sentences, the one thing to check, the test results and the diff. **Approve** merges it. **Reject** needs one line on why.

**It repairs itself.** Failed tests, a failed review or a merge conflict go back into the queue with the evidence attached. After two tries it stops and asks you.

## It gets better as you use it

Everything it learns sits in one SQLite file in your repo folder. Nothing is uploaded.

- **Lessons.** Your reasons for saying no, your own rules, and what reviews turned up. Each task gets only the ones that match it.
- **A playbook it rewrites.** After every six finished tasks it studies what was approved and what wasn't, merges duplicate lessons, and rewrites its own working rules. If the new rules do clearly worse over the next six tasks, it goes back to the old ones.
- **A score you can see.** "Right first time" is the share of recent tasks you approved with no repair and no rejection.

It never rewrites a rule you gave it, and the reviewer never sees the playbook, so it can't raise its score by going easy on itself. Six tasks is a small sample: treat the score as a hint, not proof.

## Say it from anywhere

Type into the dashboard, ask Claude Code to "send this to the factory", or use the terminal:

| Command | What it does |
| --- | --- |
| `./factory/start.sh` | Open the factory |
| `./factory/start.sh add "webhooks get lost when the other app is down"` | Queue a task. Options: `--type=ask`, `--plan=always`, `--project=name` |
| `./factory/start.sh learn "No new dependencies"` | Teach it a rule, even while it is off |
| `./factory/start.sh status` | See what is waiting for you |
| `./factory/start.sh stop` | Stop everything it started |

## Make it yours

Settings live in `factory/config.json`. The skill writes it for you.

```json
{
  "owner": "Sam",
  "planFirst": "auto",
  "projects": [
    { "name": "app", "path": ".", "verify": ["npm test"], "offLimits": ["secrets/**"] },
    { "name": "api", "path": "../api" }
  ]
}
```

It can work on several repos at once. [All settings](skills/software-factory/SKILL.md)

## Safety

- Workers run in Claude Code's sandbox: they can write only in their own worktree and temporary folders, and commands get no network access. Connectors such as mail are switched off.
- Files you mark `offLimits` can be neither read nor changed by a worker.
- The dashboard answers only this computer, and refuses requests from other websites.
- Your test commands and dependency install run **outside** the sandbox, as they do when you run them yourself. They run the worker's code before you have seen it.
- Tasks use your Claude plan or API key. At a usage limit the factory pauses and tries again within 30 minutes. `maxUsdPerStep` caps one step.

## Good to know

- Workers see committed code only. Commit first if a task depends on your latest edits.
- Your tests need to pass before you start, or every task will fail its checks.
- With no tests, only the reviewer checks the work, and the gate tells you so.
- This is V0. If something breaks, [open an issue](https://github.com/anshull-saxena/software-factory/issues) with `factory/state/runs/<task>.log.txt`.

## How it is built

TypeScript that Node runs as it is: no build step and no runtime packages. The server is about six small files in [`factory/server`](skills/software-factory/factory/server), and the dashboard is plain DOM, SVG and one WebGL sheet in [`factory/dashboard`](skills/software-factory/factory/dashboard). To work on it:

```sh
cd skills/software-factory/factory && npm install && npm run check && npm test
```

MIT. A side project by [Cleanseal](https://cleanseal.in), next to [Cue](https://github.com/anshull-saxena/cue) and [Ink](https://github.com/anshull-saxena/ink). Not affiliated with Anthropic. Fonts: Manrope and DM Mono, under the SIL Open Font License.
