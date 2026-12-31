import { openMemory, PORT } from "./paths.ts";
import type { Snapshot } from "./types.ts";

const [command, ...words] = process.argv.slice(2);

async function call(method: string, path: string, body?: object) {
  const res = await fetch(`http://localhost:${PORT}${path}`, { method, headers: { "content-type": "application/json" }, body: body && JSON.stringify(body) })
    .catch(() => { console.error("The factory is not running. Start it with ./factory/start.sh"); process.exit(1); });
  const data = await res.json() as any;
  if (!res.ok) { console.error(data.error); process.exit(1); }
  return data;
}

if (command === "add") {
  const options: Record<string, string> = {};
  const text = words.filter((w) => {
    const m = w.match(/^--(type|project|plan)=(.+)$/);
    if (m) options[m[1]] = m[2];
    return !m;
  }).join(" ");
  const [title, ...rest] = text.split("\n");
  const task = await call("POST", "/api/tasks", { title, description: title.length > 200 ? text : rest.join("\n"), type: options.type, project: options.project, planFirst: options.plan });
  const { started }: Snapshot = await call("GET", "/api/state");
  console.log(`Queued ${task.id}: ${task.title}${started ? "" : "\nIt begins when you press Start in the dashboard."}`);
} else if (command === "status") {
  const s: Snapshot = await call("GET", "/api/state");
  const show = (label: string, statuses: string[]) => {
    const tasks = s.tasks.filter((t) => statuses.includes(t.status));
    console.log(`${label}: ${tasks.length}`);
    for (const t of tasks) console.log(`  ${t.id}  ${t.title}${t.note ? `\n      ${t.note}` : ""}`);
  };
  if (!s.started) console.log("Not started yet. Press Start in the dashboard.");
  if (s.paused) console.log(`Paused: ${s.paused}`);
  show("Waiting for you", ["plan", "review"]);
  show("Working", ["running", "merging"]);
  show("Queued", ["queued"]);
  console.log(`Shipped: ${s.shipped.total}   Lessons: ${s.memory.lessons.length}   Playbook version: ${s.memory.playbook.version}`);
} else if (command === "learn") {
  // These two open the database directly, so any Claude session can use them while the factory is off.
  openMemory().add("rule", words.join(" "));
  console.log("Saved. Every future task will see it.");
} else if (command === "lessons") {
  const { lessons, playbook } = openMemory().view();
  console.log(lessons.map((l) => `- ${l.text}`).join("\n") + (playbook.text ? `\n\nPlaybook\n${playbook.text}` : ""));
} else {
  await call("POST", "/api/stop", {});
  console.log("Stopped.");
}
