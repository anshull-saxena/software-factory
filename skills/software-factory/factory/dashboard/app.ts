import { Dots, textLayout } from "./dots.ts";
import { Sheet } from "./sheet.ts";
import type { Lesson, Phase, Slot, Snapshot, Task } from "../server/types.ts";

const $ = <T extends Element = HTMLElement>(selector: string) => document.querySelector(selector) as unknown as T;
const SVG = "http://www.w3.org/2000/svg";

/** Builds an element. Text always goes in as text, never as HTML: titles, diffs and logs are untrusted. */
function el(tag: string, props: Record<string, unknown> = {}, ...children: (Node | string | null | false | undefined)[]): HTMLElement {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k in node) (node as any)[k] = v;
    else node.setAttribute(k, String(v));
  }
  node.append(...children.filter((c): c is Node | string => !!c));
  return node;
}

async function api(method: string, path: string, body?: object) {
  const res = await fetch(path, { method, headers: { "content-type": "application/json" }, body: body && JSON.stringify(body) });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error);
  return data;
}

let state: Snapshot;
const calm = matchMedia("(prefers-reduced-motion: reduce)");
const ORANGE = [255, 75, 19];
const lastLine = new Map<string, string>();
let openTask: string | null = null; // whose log is in the drawer

const percent = (n: number) => `${Math.round(n * 100)}%`;
const badge = (t: Task) => el("span", { className: `badge ${stuck(t) ? "alert" : t.type}` }, stuck(t) ? "stuck" : t.status === "plan" ? "plan" : t.type);
const stuck = (t: Task) => t.status === "review" && !t.review?.ok;
const waiting = () => state.tasks.filter((t) => t.status === "plan" || t.status === "review");

// ---- drawing ----

const PHASES: Phase[] = ["context", "act", "verify"];

function svgNode(parent: Element, tag: string, attrs: Record<string, string | number>, text = "") {
  const n = document.createElementNS(SVG, tag);
  for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, String(v));
  n.textContent = text;
  parent.append(n);
  return n;
}

/** The loop as a ring of three arcs: context on top, then act, then verify, clockwise. */
function dial(slot: Slot, n: number) {
  const svg = document.createElementNS(SVG, "svg");
  svg.setAttribute("viewBox", "0 0 100 100");
  svg.setAttribute("class", "dial");
  svg.setAttribute("aria-hidden", "true");
  const point = (deg: number) => { const a = (deg * Math.PI) / 180; return `${50 + 44 * Math.cos(a)} ${50 + 44 * Math.sin(a)}`; };
  const at = slot.phase ? PHASES.indexOf(slot.phase) : -1;
  PHASES.forEach((_, i) => {
    const middle = -90 + i * 120;
    const d = `M${point(middle - 49)}A44 44 0 0 1 ${point(middle + 49)}`;
    svgNode(svg, "path", { d, class: i < at ? "done" : i === at ? "now" : "" });
    if (i === at && !calm.matches) svgNode(svg, "path", { d, class: "comet", pathLength: 100 });
  });
  svgNode(svg, "text", { x: 50, y: 56, ...(slot.since ? { "data-since": slot.since } : {}) }, slot.since ? elapsed(slot.since) : String(n));
  return svg;
}

const elapsed = (since: string) => {
  const s = Math.max(0, Math.round((Date.now() - Date.parse(since)) / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
};
setInterval(() => { for (const t of document.querySelectorAll<SVGElement>("[data-since]")) t.textContent = elapsed(t.dataset.since!); }, 1000);

function slotBox(slot: Slot, n: number) {
  const task = state.tasks.find((t) => t.id === slot.taskId);
  return el("button", { className: `slot${task ? " busy" : ""}`, disabled: !task, onclick: () => task && openLog(task.id) },
    dial(slot, n),
    task
      ? el("div", {},
          el("div", { className: "meta" }, el("b", {}, slot.phase ?? ""), badge(task), task.id),
          el("div", { className: "title" }, task.title),
          el("div", { className: "last" }, lastLine.get(task.id) ?? slot.phase ?? ""))
      : el("div", {}, el("div", { className: "meta" }, slot.id), el("div", { className: "title" }, "waiting for work"), el("div", { className: "phases" }, ...PHASES.map((p) => el("span", {}, p)))));
}

/** Only touch the page when something changed, so animations and keyboard focus survive updates. */
const drawn = new Map<string, string>();
function draw(selector: string, key: unknown, children: () => Node[]) {
  const text = JSON.stringify(key);
  if (drawn.get(selector) === text) return;
  drawn.set(selector, text);
  $(selector).replaceChildren(...children());
}

function render() {
  const queue = state.tasks.filter((t) => t.status === "queued");
  const gate = waiting();

  document.title = `${gate.length ? `(${gate.length}) ` : ""}Software Factory`;
  $("#paused").hidden = !state.paused;
  $("#paused span").textContent = state.paused ? `Paused. ${state.paused} It tries again on its own within 30 minutes.` : "";

  const next = $<HTMLButtonElement>("#next");
  const busy = state.slots.filter((s) => s.taskId).length;
  next.classList.toggle("waiting", gate.length > 0);
  next.textContent = gate.length ? `Next for you: ${gate[0].status === "plan" ? "check the plan for" : "review"} "${gate[0].title}"`
    : busy ? `Nothing for you right now. ${busy} ${busy === 1 ? "task is" : "tasks are"} being worked on.`
    : "Nothing is running. Tell it what you want.";

  $("#gear").classList.toggle("on", busy > 0 || state.learning);

  draw("#queue-list", queue.map((t) => [t.id, t.title]), () => queue.length
    ? queue.map((t) => el("li", {},
        el("div", { className: "meta" }, badge(t), t.id), t.title,
        el("button", { ariaLabel: `Remove ${t.title}`, title: "Remove", onclick: () => api("POST", `/api/tasks/${t.id}/cancel`, {}) }, "×")))
    : [el("li", { className: "space" }, "Empty. Say what you want next."), ...[1, 2, 3].map(() => el("li", { className: "space" }))]);

  const slots = $("#slots");
  state.slots.forEach((s, i) => {
    const key = JSON.stringify(s);
    const old = slots.children[i] as HTMLElement | undefined;
    if (old?.dataset.key === key) return;
    const box = slotBox(s, i + 1);
    box.dataset.key = key;
    box.dataset.task = s.taskId ?? "";
    const focused = old === document.activeElement;
    // The bar slides in once per task, not at every phase.
    if (old && box.dataset.task && old.dataset.task === box.dataset.task) box.classList.add("still");
    if (old) old.replaceWith(box); else slots.append(box);
    if (focused) box.focus();
  });

  $("#slab").classList.toggle("waiting", gate.length > 0);
  $("#gate-count").textContent = String(gate.length);
  const merging = state.tasks.filter((t) => t.status === "merging");
  draw("#gate-list", [gate.map((t) => [t.id, t.status, t.note]), merging.map((t) => t.id)], () => [
    ...merging.map((t) => el("li", { className: "empty" }, `Merging: ${t.title}`)),
    ...gate.map((t) => el("li", {}, el("button", { onclick: () => openReview(t.id) }, el("div", { className: "meta" }, badge(t), t.id), el("div", { className: "title" }, t.title)))),
  ]);

  $("#shipped").textContent = String(state.shipped.total);
  const top = Math.max(1, ...state.shipped.days.map((d) => d.count));
  $("#chart").ariaLabel = `Tasks shipped per day: ${state.shipped.days.map((d) => `${d.day}: ${d.count}`).join(", ")}`;
  draw("#chart", state.shipped.days, () => state.shipped.days.map((d) => {
    const bar = el("i", { className: d.count ? "some" : "", title: `${d.day}: ${d.count} shipped` });
    bar.style.height = `${(d.count / top) * 100}%`;
    return bar;
  }));

  const { lessons, playbook, right } = state.memory;
  $("#lesson-count").textContent = String(lessons.length);
  $("#lesson-word").textContent = lessons.length === 1 ? "lesson" : "lessons";
  draw("#lessons", lessons, () => lessons.map((l) => el("button", {
    className: l.kind === "rule" ? "rule" : l.used >= 3 && l.worked / l.used >= 0.7 ? "good" : "", title: l.text, ariaLabel: `Lesson: ${l.text}`, "data-id": l.id, onclick: openMemory,
  })));
  draw("#right", right, () => right.tasks < 3 ? [] : [
    el("strong", {}, percent(right.now)), `right first time, last ${right.tasks}`,
    right.before === null ? "" : el("div", {}, `was ${percent(right.before)} before that`)] as Node[]);
  $("#playbook-note").textContent = state.learning ? "Studying the last results to improve the way it works."
    : playbook.version ? `Playbook ${playbook.version}: ${playbook.note}` : "After every 6 finished tasks it studies the results and rewrites its own playbook.";

  $("#stop-task").hidden = !state.tasks.some((t) => t.id === openTask && t.status === "running");
  $("#memory").classList.toggle("learning", state.learning);
  requestAnimationFrame(() => { flows(); weigh(); celebrate(); });
}

/** The dot in a worker's loop runs faster while its log is moving, and slows when Claude is thinking. */
const calming = new Map<string, number>();
function hurry(id: string) {
  const speed = (rate: number) => $("#slots").querySelector(`[data-task="${id}"] .comet`)?.getAnimations().forEach((a) => a.updatePlaybackRate(rate));
  speed(3);
  clearTimeout(calming.get(id));
  calming.set(id, window.setTimeout(() => speed(1), 1800));
}

// ---- movement: every packet is something that really happened ----

const routes = new Map<string, string>();
let before: { status: Map<string, string>; slot: Map<string, number>; lessons: number; learning: boolean } | null = null;

let trips = 0;
function fly(route: string, colour = "", then?: () => void) {
  const d = routes.get(route);
  if (!d || calm.matches || document.hidden || $("#app").inert || innerWidth < 1081) return then?.();
  const origin = $("#canvas").getBoundingClientRect();
  const path = document.createElementNS(SVG, "path");
  path.setAttribute("d", d);
  const length = path.getTotalLength();
  const packet = el("i", { className: `packet ${colour}` });
  $("#canvas").append(packet);
  const name = `trip-${++trips}`;
  const time = Math.min(1500, 520 + length * 0.9);
  const started = performance.now();
  // The packet rolls over the sheet as a real weight, so the cloth and its rails dip under it all the way.
  const move = (now: number) => {
    const t = Math.min(1, (now - started) / time);
    const k = t < 0.5 ? 4 * t ** 3 : 1 - (-2 * t + 2) ** 3 / 2;
    const at = path.getPointAtLength(k * length), ahead = path.getPointAtLength(Math.min(length, k * length + 2)), behind = path.getPointAtLength(Math.max(0, k * length - 2));
    packet.style.transform = `translate(${at.x - 17}px, ${at.y - 5.5}px) rotate(${Math.atan2(ahead.y - behind.y, ahead.x - behind.x)}rad)`;
    sheet.put(name, { x: origin.left + at.x, y: origin.top + at.y, w: 26, h: 10, depth: 26 });
    if (t < 1) return requestAnimationFrame(move);
    packet.remove();
    sheet.lift(name);
    then?.();
  };
  requestAnimationFrame(move);
}

function land(selector: string, power: number) {
  const node = $(selector);
  const r = node.getBoundingClientRect();
  sheet.ring(r.left + r.width / 2, r.top + r.height / 2, 7 * power);
  if (selector === "#slab") sheet.push("gate", 330);
  if (!calm.matches) node.animate([{ scale: 1 }, { scale: 0.975 }, { scale: 1 }], { duration: 520, easing: "cubic-bezier(.3,1.7,.5,1)" });
}

/** Everything that is busy or waiting lies heavy on the sheet. */
function weigh() {
  const lay = (name: string, node: Element, depth: number) => {
    const r = node.getBoundingClientRect();
    if (depth && innerWidth >= 1081 && !$("#app").inert) sheet.put(name, { x: r.left + r.width / 2, y: r.top + r.height / 2, w: r.width - 24, h: r.height - 24, depth });
    else sheet.lift(name);
  };
  state.slots.forEach((s, i) => lay(s.id, $("#slots").children[i], s.taskId ? 30 : 0));
  lay("gate", $("#slab"), waiting().length ? Math.min(46, 24 + waiting().length * 4) : 0);
}

/** Shows which lessons a starting task was given: their blocks light up and a thin line runs to the worker. */
function recall(slot: number) {
  const ids = state.slots[slot].recalled;
  const path = routes.get(`recall-${slot}`);
  if (!ids.length || !path || calm.matches) return;
  for (const id of ids) $(`#lessons [data-id="${id}"]`)?.animate([{ background: "#7f9cff", scale: 1.35 }, { background: "#7f9cff", scale: 1, offset: 0.4 }, {}], { duration: 1600, easing: "ease-out" });
  const line = document.createElementNS(SVG, "path");
  line.setAttribute("d", path);
  line.setAttribute("class", "recall");
  line.setAttribute("pathLength", "1");
  $("#flows").append(line);
  line.animate([{ strokeDashoffset: 1.25 }, { strokeDashoffset: 0 }], { duration: 900, easing: "ease-in-out" }).onfinish = () => line.remove();
}

function celebrate() {
  const now = {
    status: new Map(state.tasks.map((t) => [t.id, t.status as string])),
    slot: new Map(state.slots.flatMap((s, i) => (s.taskId ? [[s.taskId, i] as [string, number]] : []))),
    lessons: state.memory.lessons.length,
    learning: state.learning,
  };
  const was = before;
  before = now;
  if (!was) return;
  for (const [id, status] of now.status) {
    const old = was.status.get(id);
    if (old === status) continue;
    if (status === "running") {
      const i = now.slot.get(id)!;
      fly(`queue-${i}`, "accent");
      recall(i);
    }
    if (status === "review" && old === "merging") continue;
    if (status === "review" || status === "plan") fly(`gate-${was.slot.get(id)}`, "moved", () => land("#slab", 1.4));
    if (status === "shipped") fly("ship", "", () => land("#production", 3));
    if (status === "failed") fly("heal", "moved", () => fly("next", "moved"));
  }
  if (now.lessons > was.lessons) fly("lesson", "accent", () => land("#memory", 0.8));
  if (was.learning && !now.learning) { land("#memory", 2); fly("next", "accent", () => land("#queue", 0.6)); }
}

function flows() {
  if (innerWidth < 1081 || $("#app").inert) { printedRails = ""; sheet.print(() => {}); return; }
  const svg = $<SVGSVGElement>("#flows");
  const origin = $("#canvas").getBoundingClientRect();
  const box = (node: Element) => {
    const r = node.getBoundingClientRect();
    const l = r.left - origin.left, t = r.top - origin.top;
    return { l, t, r: l + r.width, b: t + r.height, x: l + r.width / 2, y: t + r.height / 2 };
  };
  const q = box($("#queue")), slab = box($("#slab")), p = box($("#production")), memory = box($("#memory"));
  const rows = state.slots.map((_, i) => box($("#slots").children[i]));
  routes.clear();
  const live: string[] = [];
  const middle = rows[1].y;
  rows.forEach((row, i) => {
    const busy = !!state.slots[i].taskId;
    routes.set(`queue-${i}`, `M${q.r + 6} ${middle}C${q.r + 42} ${middle} ${q.r + 26} ${row.y} ${row.l} ${row.y}`);
    routes.set(`gate-${i}`, `M${row.r} ${row.y}H${slab.l}`);
    if (busy) live.push(`queue-${i}`, `gate-${i}`);
  });
  routes.set("ship", `M${slab.r} ${middle}H${p.l - 8}`);
  if (state.tasks.some((t) => t.status === "merging")) live.push("ship");
  routes.set("lesson", `M${slab.x} ${slab.b}V${memory.t}`);
  routes.set("heal", `M${rows[1].x} ${rows[2].b}V${memory.t}`);
  routes.set("next", `M${q.l + 40} ${memory.t}V${q.b}`);
  const printed = new Map(routes);
  rows.forEach((row, i) => routes.set(`recall-${i}`, `M${row.l + 30} ${memory.t}V${row.b}`));

  svg.replaceChildren();
  for (const [name, d] of printed) {
    svgNode(svg, "path", { d, class: "base" });
    if (live.includes(name)) svgNode(svg, "path", { d, class: "live", pathLength: 100 });
  }
  const key = JSON.stringify([...printed, origin.left, origin.top, innerWidth, innerHeight]);
  if (key === printedRails) return;
  printedRails = key;
  sheet.print((g) => {
    g.translate(origin.left, origin.top);
    g.strokeStyle = "rgb(11 12 14 / .3)";
    g.fillStyle = "rgb(11 12 14 / .3)";
    for (const d of printed.values()) {
      // Each rail is a pair of lines with a sleeper every few pixels, like a track.
      g.lineWidth = 9; g.setLineDash([1.5, 9]); g.stroke(new Path2D(d));
      g.lineWidth = 1.5; g.setLineDash([]); g.stroke(new Path2D(d));
    }
    g.fillStyle = "#555b66";
    g.font = '400 12px "DM Mono"';
    const gap = (memory.t + slab.b) / 2 + 4;
    g.fillText("lesson", slab.x + 14, gap);
    g.fillText("self-healing", rows[1].x + 14, gap);
    g.fillText("next loop", q.l + 54, gap);
  });
}
let printedRails = "";

// ---- live log ----

const colour = (line: string) => (line.startsWith("===") ? "hunk" : /^(Failed|Paused|Not merged):/.test(line) ? "bad" : "");

function addLog(lines: string[]) {
  const log = $("#log");
  const follow = log.scrollHeight - log.scrollTop - log.clientHeight < 40;
  log.append(...lines.map((l) => el("span", { className: colour(l) }, `${l}\n`)));
  while (log.childElementCount > 4000) log.firstElementChild!.remove();
  if (follow) log.scrollTop = log.scrollHeight;
}

async function openLog(id: string) {
  const { task, log } = await api("GET", `/api/tasks/${id}`);
  openTask = id;
  $("#drawer").hidden = false;
  $("#drawer-title").textContent = task.title;
  $("#log").replaceChildren();
  addLog(log.split("\n"));
  $("#log").scrollTop = $("#log").scrollHeight;
  $("#close-drawer").focus();
  render();
}

function closeLog() {
  openTask = null;
  $("#drawer").hidden = true;
}

// ---- review gate ----

function diffView(diff: string) {
  const pre = el("pre", { className: "diff" });
  const lines = diff.split("\n");
  for (const line of lines.slice(0, 5000)) {
    const cls = /^(\+\+\+|---|diff|index)/.test(line) ? "" : line[0] === "+" ? "add" : line[0] === "-" ? "del" : line.startsWith("@@") ? "hunk" : "";
    pre.append(el("span", { className: cls }, line));
  }
  if (lines.length > 5000) pre.append(el("span", { className: "bad" }, `${lines.length - 5000} more lines are not shown here. See factory/state/runs.`));
  return pre;
}

const fold = (title: string | Node, open: boolean, content: Node) => el("details", { open }, el("summary", {}, title), content);

async function openReview(id: string) {
  const { task, diff } = await api("GET", `/api/tasks/${id}`) as { task: Task; diff: string };
  const r = task.review;
  const isPlan = task.status === "plan";
  const error = el("p", { className: "error", role: "alert" });
  const reason = el("textarea", { rows: 1, placeholder: "Rejecting? Say why in one line. It becomes a lesson.", ariaLabel: "Why reject" }) as HTMLTextAreaElement;
  const again = el("input", { type: "checkbox", checked: true }) as HTMLInputElement;
  const act = (button: string, body: object) => async (e: Event) => {
    const b = e.currentTarget as HTMLButtonElement;
    b.disabled = true;
    try {
      await api("POST", `/api/tasks/${id}/${button}`, body);
      $<HTMLDialogElement>("#review-dialog").close();
    } catch (x) {
      error.textContent = (x as Error).message;
      b.disabled = false;
    }
  };

  $("#review").replaceChildren(
    el("div", { className: "meta" }, badge(task), el("span", {}, task.id), el("span", {}, task.project), task.costUsd ? el("span", {}, `$${task.costUsd.toFixed(2)} of usage`) : ""),
    el("h2", {}, isPlan ? `Check the plan: ${task.title}` : task.title),
    task.note ? el("p", { className: "bad" }, task.note) : "",
    isPlan ? el("pre", {}, task.plan ?? "") : el("div", {},
      r?.summary ? el("p", {}, r.summary) : "",
      r?.lookAt ? el("p", { className: "look" }, `Check this before you approve: ${r.lookAt}`) : "",
      r?.problems.length ? el("div", {}, el("h3", {}, "Problems found"), el("pre", { className: "bad" }, r.problems.join("\n\n"))) : "",
      task.answer ? el("div", {}, el("h3", {}, "Answer"), el("pre", {}, task.answer)) : "",
      task.type !== "ask" && el("div", {}, el("h3", {}, "Tests"),
        ...(r?.checks.length
          ? r.checks.map((c) => fold(el("span", { className: c.ok ? "ok" : "bad" }, `${c.ok ? "passed" : "failed"}: ${c.command}`), !c.ok, el("pre", {}, c.output)))
          : [el("p", { className: "bad" }, "No tests ran. Only the reviewer checked this.")])),
      diff && fold(`Changes in ${r?.files} ${r?.files === 1 ? "file" : "files"}`, true, diffView(diff)),
      task.plan && fold("Plan", false, el("pre", {}, task.plan))),
    el("div", { className: "decide" },
      reason,
      error,
      el("div", { className: "actions" },
        el("label", { className: "check" }, again, "After a reject, try again"),
        el("button", { className: "btn ghost", onclick: () => $<HTMLDialogElement>("#review-dialog").close() }, "Close"),
        el("button", { className: "btn ghost", onclick: (e: Event) => act("reject", { reason: reason.value, followUp: again.checked })(e) }, "Reject + Write Lesson"),
        el("button", { className: "btn", disabled: !isPlan && !r?.ok, onclick: act("approve", {}) }, isPlan ? "Approve plan" : task.type === "ask" ? "Accept answer" : "Approve and merge"))));
  const dialog = $<HTMLDialogElement>("#review-dialog");
  if (!dialog.open) dialog.showModal();
  dialog.scrollTop = 0;
}

function openNext() {
  const [first] = waiting();
  if (first) openReview(first.id);
}

// ---- memory ----

function lessonRow(l: Lesson) {
  const text = el("textarea", { rows: 1, value: l.text, ariaLabel: "Lesson" }) as HTMLTextAreaElement;
  const save = async (value: string) => { if (value.trim() !== l.text) { await api("PUT", `/api/lessons/${l.id}`, { text: value }); await openMemory(); } };
  text.onchange = () => save(text.value);
  return el("div", { className: "lesson" }, text,
    el("div", { className: "meta" }, el("span", { className: "badge" }, l.kind === "rule" ? "your rule" : l.kind), l.used ? `used in ${l.used} finished ${l.used === 1 ? "task" : "tasks"}, ${l.worked} right first time` : "not used yet"),
    el("button", { className: "btn ghost", ariaLabel: `Forget: ${l.text}`, onclick: () => save("") }, "Forget"));
}

async function openMemory() {
  const { lessons, playbook } = ((await api("GET", "/api/state")) as Snapshot).memory;
  const rule = el("textarea", { rows: 1, placeholder: "Teach it a rule, in your own words", ariaLabel: "New rule" }) as HTMLTextAreaElement;
  const dialog = $<HTMLDialogElement>("#memory-dialog");
  const top = dialog.scrollTop;
  $("#memory-body").replaceChildren(
    el("h2", {}, "Local memory"),
    el("p", {}, "Kept in one database file on this computer. Every task gets the lessons that fit it. Change the text of any lesson to correct it."),
    el("h3", {}, "Teach it"),
    el("div", { className: "teach" }, rule, el("button", { className: "btn", onclick: async () => { if (rule.value.trim()) { await api("POST", "/api/lessons", { text: rule.value }); await openMemory(); } } }, "Save rule")),
    playbook.version ? el("div", {}, el("h3", {}, `Playbook ${playbook.version}, written by the factory`), el("p", {}, playbook.note), el("details", {}, el("summary", {}, "Read it"), el("pre", {}, playbook.text)),
      el("div", { className: "actions" }, el("button", { className: "btn ghost", onclick: async () => { await api("POST", "/api/playbook/undo", {}); await openMemory(); } }, "Go back to the one before"))) : "",
    el("h3", {}, `${lessons.length} ${lessons.length === 1 ? "lesson" : "lessons"}`),
    ...lessons.toReversed().map(lessonRow),
    el("div", { className: "actions" }, el("button", { className: "btn ghost", onclick: () => dialog.close() }, "Close")));
  if (!dialog.open) dialog.showModal();
  dialog.scrollTop = top;
}

// ---- welcome ----

const pick = <T>(list: T[]) => list[Math.floor(Math.random() * list.length)];

function quote(): string {
  const wait = waiting().length;
  const hour = new Date().getHours();
  const now = [
    wait > 1 && `${wait} things are waiting for you. They have started a group chat.`,
    hour < 5 && "It is past midnight. The workers don't sleep, but you are allowed to.",
    state.shipped.total >= 10 && `${state.shipped.total} shipped. The bugs are asking for a meeting.`,
  ].filter((q): q is string => !!q);
  const lines = state.quotes.length ? state.quotes : [
    "Three workers, no coffee breaks, and only you can press Approve.",
    "Describe it badly. We have seen worse tickets.",
    "The bug you are thinking about is also thinking about you.",
    "Every great product began as \"it should only take an hour\".",
  ];
  return now.length && Math.random() < 0.35 ? pick(now) : pick(lines);
}

let greeted = false;
const hello = new Dots($<HTMLCanvasElement>("#hello-dots"), textLayout(() => {
  if (!greeted) return [];
  return innerWidth < 760 ? ["Welcome,", `${state.owner}.`] : [`Welcome, ${state.owner}.`];
}, () => $("#hello-box").getBoundingClientRect()), { ink: [11, 12, 14], hot: ORANGE, alpha: 1, reach: 90 }, true);
const sheet = new Sheet($<HTMLCanvasElement>("#sheet"));
if (!sheet.ok) document.body.classList.add("no-sheet");
$("#welcome").addEventListener("pointerdown", (e) => hello.ring(e.clientX, e.clientY, 1.4));

function greet() {
  greeted = true;
  $("#hello").textContent = `Welcome, ${state.owner}.`;
  document.fonts.load("600 100px Manrope").finally(() => { hello.build(); });
  $("#quote").textContent = quote();
  $("#quote").classList.add("in");
  const start = $<HTMLButtonElement>("#start");
  start.disabled = false;
  start.focus({ focusVisible: false } as FocusOptions);
}

$("#start").onclick = async () => {
  const start = $<HTMLButtonElement>("#start");
  start.disabled = true;
  try { await api("POST", "/api/start", {}); } catch (x) {
    $("#welcome .error").textContent = (x as Error).message;
    start.disabled = false;
    return;
  }
  const still = calm.matches;
  const from = start.getBoundingClientRect();
  hello.ring(from.left + from.width / 2, from.top, 9);
  sheet.ring(from.left + from.width / 2, from.top, 40);
  setTimeout(() => $("#wipe").classList.add("go"), still ? 0 : 380);
  setTimeout(() => {
    $("#welcome").hidden = true;
    $("#app").inert = false;
    document.body.classList.remove("closed");
    document.body.classList.add("opening");
    $("#text").focus();
    before = null;
    flows();
    weigh();
    setTimeout(() => sheet.ring(innerWidth / 2, innerHeight / 2, 26), 350);
  }, still ? 0 : 860);
  setTimeout(() => { $("#wipe").classList.remove("go"); document.body.classList.remove("opening"); }, still ? 0 : 2600);
};

// ---- writing a task ----

const composer = $<HTMLFormElement>("#composer");
composer.onsubmit = async (e) => {
  e.preventDefault();
  const { text, ...rest } = Object.fromEntries(new FormData(composer)) as Record<string, string>;
  const title = text.trim().split("\n")[0];
  const error = composer.querySelector(".error")!;
  error.textContent = "";
  try {
    await api("POST", "/api/tasks", { ...rest, title, description: title.length > 200 ? text : text.trim().slice(title.length) });
    $<HTMLTextAreaElement>("#text").value = "";
  } catch (x) { error.textContent = (x as Error).message; }
};
$("#text").onkeydown = (e) => {
  if (e.key === "Enter" && !e.shiftKey && !e.isComposing) { e.preventDefault(); composer.requestSubmit(); }
};

$("#open-memory").onclick = openMemory;
$("#open-gate").onclick = openNext;
$("#next").onclick = openNext;
$("#resume").onclick = () => api("POST", "/api/resume", {});
$("#close-drawer").onclick = closeLog;
$("#stop-task").onclick = () => api("POST", `/api/tasks/${openTask}/cancel`, {});
document.addEventListener("keydown", (e) => {
  // Space opens the next review, as long as nothing else has the keyboard.
  if (e.key === " " && document.activeElement === document.body && !$("#app").inert && waiting().length) { e.preventDefault(); openNext(); }
});
document.addEventListener("keydown", (e) => { if (e.key === "Escape" && !document.querySelector("dialog[open]")) closeLog(); });
document.fonts.ready.then(() => { printedRails = ""; if (state) flows(); });
new ResizeObserver(() => { if (state) { flows(); weigh(); } }).observe($("#canvas"));

const events = new EventSource("/api/events");
events.addEventListener("state", (e) => {
  state = JSON.parse(e.data);
  if (!greeted) {
    const project = composer.elements.namedItem("project") as HTMLSelectElement;
    project.replaceChildren(...state.projects.map((p) => el("option", { value: p }, p)));
    project.hidden = state.projects.length < 2;
    (composer.elements.namedItem("planFirst") as HTMLSelectElement).value = state.planFirst;
    greet();
  }
  render();
});
events.addEventListener("log", (e) => { const { id, line } = JSON.parse(e.data); if (id === openTask) addLog(line.split("\n"));
  const text = line.trim().split("\n").at(-1) ?? "";
  if (!text || text.startsWith("===")) return;
  lastLine.set(id, text);
  const slot = $("#slots").querySelector(`[data-task="${id}"] .last`);
  if (slot) {
    slot.textContent = text;
    slot.classList.remove("new");
    void (slot as HTMLElement).offsetWidth; // restarts the animation
    slot.classList.add("new");
  }
  hurry(id);
});
events.onerror = () => {
  $("#next").textContent = "Lost the connection to the factory. Is ./factory/start.sh still running?";
  if (!greeted) $("#welcome .error").textContent = "The factory is not answering. Is ./factory/start.sh still running?";
};

// Buttons lean towards the pointer, as on cleanseal.in.
for (const b of document.querySelectorAll<HTMLElement>("#start, #composer .btn, #open-memory")) {
  b.addEventListener("pointermove", (e) => {
    if (calm.matches || e.pointerType !== "mouse") return;
    const r = b.getBoundingClientRect();
    b.style.transform = `translate(${(e.clientX - r.left - r.width / 2) * 0.16}px, ${(e.clientY - r.top - r.height / 2) * 0.24}px)`;
  });
  b.addEventListener("pointerleave", () => { b.style.transform = ""; });
}
