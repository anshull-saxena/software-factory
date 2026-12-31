#!/usr/bin/env node
// Stands in for `claude -p`. What it does is chosen by words in the task, so tests spend no tokens.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
const prompt = readFileSync(0, "utf8");
const args = process.argv.slice(2);
const task = prompt.match(/<task[^>]*>([\s\S]*?)<\/task>/)?.[1] ?? "";
const out = (o) => console.log(JSON.stringify(o));
const done = (structured_output) => out({ type: "result", subtype: "success", is_error: false, result: "The answer is 42.", structured_output, total_cost_usd: 0.01 });
if (task.includes("LIMIT")) {
  out({ type: "result", subtype: "success", is_error: true, result: "You've hit your session limit" });
  process.exit(1);
}
if (prompt.includes("improve a software factory")) done({ merge: [], retire: [], playbook: "Read the test first.", note: "n", quotes: ["quip"] });
else if (prompt.includes("planning step")) done({ understood: "u", steps: ["s"], doneWhen: ["d"], big: task.includes("BIG") });
else if (prompt.includes("independent reviewer")) done({ pass: !task.includes("BADREVIEW"), summary: "s", problems: task.includes("BADREVIEW") ? ["x.js:1 wrong"] : [], lookAt: "l", lesson: task.includes("BADREVIEW") ? "" : `lesson from ${task.trim().split("\n")[0]}` });
else {
  if (task.includes("SLOW")) await new Promise((r) => setTimeout(r, 60_000));
  if (args.join(" ").includes("Edit,Write,Bash")) {
    const file = task.match(/file=(\S+)/)?.[1] ?? "new.txt";
    const breaks = task.includes("ALWAYSBREAK") || (task.includes("BREAKONCE") && !task.includes("What failed last time"));
    writeFileSync(file, breaks ? "broken" : `${existsSync(file) ? "again " : ""}fine ${task.trim().split("\n")[0]}`);
  }
  done();
}
