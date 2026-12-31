import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { writeAtomic } from "./memory.ts";
import type { Memory } from "./memory.ts";
import { Outdated, StopLine } from "./types.ts";
import type { Config, Ctx, Phase, PlanFirst, Runner, Slot, Snapshot, Task, TaskType } from "./types.ts";

export const MAX_REPAIRS = 2;
const PAUSE_MS = 30 * 60_000;
const OPEN = new Set(["queued", "running", "plan", "review", "merging"]);

export class UserError extends Error {}

export interface NewTask {
  title: string;
  description?: string;
  type?: TaskType;
  project?: string;
  planFirst?: PlanFirst;
}

type Emit = (event: "state" | "log" | "attention", data: unknown) => void;

export class Factory {
  dir: string;
  memory: Memory;
  runner: Runner;
  config: Config;
  emit: Emit;
  tasks: Task[] = [];
  slots: Slot[] = [1, 2, 3].map((n) => ({ id: `slot-${n}`, taskId: null, phase: null, since: null, recalled: [] }));
  started = false;
  learning: AbortController | null = null;
  paused: string | null = null;
  private pauseTimer: NodeJS.Timeout | undefined;
  private running = new Map<string, { abort: AbortController; done: Promise<void> }>();
  private merges: Promise<void> = Promise.resolve();

  constructor(dir: string, memory: Memory, runner: Runner, config: Config, emit: Emit) {
    this.dir = dir;
    this.memory = memory;
    this.runner = runner;
    this.config = config;
    this.emit = emit;
    mkdirSync(join(dir, "runs"), { recursive: true });
    const file = join(dir, "queue.json");
    if (existsSync(file)) this.tasks = JSON.parse(readFileSync(file, "utf8")).tasks;
    for (const t of this.tasks) {
      if (t.status === "running") t.status = "queued";
      if (t.status === "merging") t.status = "review";
      if (OPEN.has(t.status) && !config.projects.some((p) => p.name === t.project)) {
        t.status = "cancelled";
        t.note = `Project ${t.project} is no longer in factory/config.json`;
      }
    }
  }

  // ---- reading ----

  get(id: string): Task {
    const task = this.tasks.find((t) => t.id === id);
    if (!task) throw new UserError(`No task ${id}`);
    return task;
  }

  runFile(task: Task, name: "log.txt" | "diff.patch") {
    return join(this.dir, "runs", `${task.id}.${name}`);
  }

  readRun(task: Task, name: "log.txt" | "diff.patch"): string {
    const file = this.runFile(task, name);
    return existsSync(file) ? readFileSync(file, "utf8") : "";
  }

  snapshot(): Snapshot {
    const shipped = this.tasks.filter((t) => t.status === "shipped");
    const days = Array.from({ length: 14 }, (_, i) => {
      const d = new Date();
      d.setDate(d.getDate() - 13 + i);
      const day = d.toLocaleDateString("en-CA");
      return { day, count: shipped.filter((t) => new Date(t.finishedAt!).toLocaleDateString("en-CA") === day).length };
    });
    return {
      started: this.started,
      learning: !!this.learning,
      paused: this.paused,
      owner: this.config.owner,
      planFirst: this.config.planFirst,
      projects: this.config.projects.map((p) => p.name),
      slots: this.slots,
      tasks: [...this.tasks.filter((t) => OPEN.has(t.status)), ...this.tasks.filter((t) => !OPEN.has(t.status)).slice(-40)],
      shipped: { total: shipped.length, days },
      memory: this.memory.view(),
      quotes: [...this.memory.quotes(), ...this.config.quotes],
    };
  }

  save() {
    writeAtomic(join(this.dir, "queue.json"), JSON.stringify({ tasks: this.tasks }, null, 2));
    writeAtomic(join(this.dir, "NOW.md"), this.handover());
    this.emit("state", null);
  }

  /** A short page any person or agent can read to pick the work up cold. */
  private handover(): string {
    const list = (title: string, statuses: string[]) => {
      const tasks = this.tasks.filter((t) => statuses.includes(t.status));
      return `## ${title}\n\n${tasks.map((t) => `- ${t.id} (${t.project}): ${t.title}${t.note ? ` (${t.note})` : ""}`).join("\n") || "- nothing"}\n`;
    };
    return [
      `# Factory: where things stand\n\nWritten by the factory at ${new Date().toLocaleString()}.${this.paused ? ` Paused: ${this.paused}` : ""}\n`,
      list("Waiting for you", ["plan", "review"]),
      list("Being worked on", ["running", "merging"]),
      list("Queued", ["queued"]),
      `## Last finished\n\n${this.tasks.filter((t) => ["shipped", "answered"].includes(t.status)).slice(-10).map((t) => `- ${t.finishedAt?.slice(0, 10)} ${t.title}`).join("\n") || "- nothing"}\n`,
    ].join("\n");
  }

  // ---- queue ----

  add(input: NewTask, extra: Partial<Task> = {}): Task {
    const title = String(input.title ?? "").trim();
    if (!title) throw new UserError("Say what you want done.");
    const type = input.type ?? "feature";
    if (!["feature", "ask", "alert", "self-heal"].includes(type)) throw new UserError(`Unknown type ${type}`);
    const planFirst = input.planFirst ?? this.config.planFirst;
    if (!["auto", "always", "never"].includes(planFirst)) throw new UserError(`Unknown planFirst ${planFirst}`);
    const project = input.project ?? this.config.projects[0].name;
    if (!this.config.projects.some((p) => p.name === project)) throw new UserError(`Unknown project ${project}`);
    const now = new Date();
    const stamp = `${String(now.getMonth() + 1).padStart(2, "0")}${String(now.getDate()).padStart(2, "0")}`;
    let id: string;
    do id = `${stamp}-${Math.random().toString(36).slice(2, 6).padEnd(4, "0")}`;
    while (this.tasks.some((t) => t.id === id));
    const task: Task = {
      id, title: title.slice(0, 200), description: String(input.description ?? "").trim(), type,
      status: "queued", createdAt: now.toISOString(), project, planFirst, attempt: 0, ...extra,
    };
    this.tasks.push(task);
    this.save();
    this.tick();
    return task;
  }

  start() {
    this.started = true;
    this.save();
    this.tick();
  }

  pause(reason: string) {
    this.paused = reason;
    clearTimeout(this.pauseTimer);
    this.pauseTimer = setTimeout(() => this.resume(), PAUSE_MS);
    this.pauseTimer.unref();
    this.emit("attention", `Factory paused: ${reason}`);
  }

  resume() {
    this.paused = null;
    clearTimeout(this.pauseTimer);
    this.save();
    this.tick();
  }

  tick() {
    if (!this.started || this.paused) return;
    for (const slot of this.slots) {
      if (slot.taskId) continue;
      const task = this.tasks.find((t) => t.status === "queued");
      if (!task) return;
      slot.taskId = task.id;
      slot.since = new Date().toISOString();
      task.status = "running";
      task.note = undefined;
      const abort = new AbortController();
      this.running.set(task.id, { abort, done: this.run(slot, task, abort) });
    }
  }

  // ---- the loop: context, act, verify ----

  private ctx(task: Task, signal: AbortSignal, lessons = ""): Ctx {
    return {
      signal,
      lessons,
      playbook: this.memory.playbook().text,
      log: (line) => {
        appendFileSync(this.runFile(task, "log.txt"), `${line}\n`);
        this.emit("log", { id: task.id, line });
      },
    };
  }

  private async run(slot: Slot, task: Task, abort: AbortController) {
    const lessons = this.memory.recall(task);
    slot.recalled = lessons.ids;
    const ctx = this.ctx(task, abort.signal, lessons.text);
    const enter = (phase: Phase) => {
      abort.signal.throwIfAborted();
      slot.phase = phase;
      ctx.log(`\n=== ${phase.toUpperCase()} ===`);
      this.save();
    };
    try {
      enter("context");
      await this.runner.prepare(task, ctx);
      if (!task.plan) {
        const { plan, big } = await this.runner.plan(task, ctx);
        task.plan = plan;
        if (task.planFirst === "always" || (task.planFirst === "auto" && big)) {
          task.status = "plan";
          this.emit("attention", `Plan ready to check: ${task.title}`);
          return;
        }
      }
      enter("act");
      await this.runner.act(task, ctx);
      enter("verify");
      const { review, diff } = await this.runner.verify(task, ctx);
      abort.signal.throwIfAborted();
      task.review = review;
      writeFileSync(this.runFile(task, "diff.patch"), diff);
      if (review.ok) {
        task.status = "review";
        this.emit("attention", `Ready for your review: ${task.title}`);
      } else {
        const failed = review.checks.filter((c) => !c.ok);
        await this.fail(task, [...review.problems, ...failed.map((c) => `$ ${c.command}\n${c.output.slice(-6000)}`)].join("\n\n"));
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (abort.signal.aborted) {
        if (task.status === "running") task.status = "queued"; // server is stopping; cancel() sets its own status
      } else if (error instanceof StopLine) {
        task.status = "queued";
        ctx.log(`Paused: ${message}`);
        this.pause(message);
      } else {
        ctx.log(`Failed: ${message}`);
        await this.fail(task, message);
      }
    } finally {
      slot.taskId = null;
      slot.phase = null;
      slot.recalled = [];
      slot.since = null;
      this.running.delete(task.id);
      this.save();
      this.tick();
    }
  }

  private async fail(task: Task, failure: string, ownFault = true) {
    if (task.review?.lesson) this.memory.add("failed check", task.review.lesson, task.project);
    if (ownFault) this.decided(task, "failed check", failure);
    if (task.attempt >= MAX_REPAIRS) {
      task.status = "review";
      task.review = { summary: "", lookAt: "", lesson: "", checks: [], files: 0, problems: [failure], ...task.review, ok: false };
      task.note = `Still failing after ${MAX_REPAIRS} automatic repairs. It cannot be approved: reject it with a hint, or drop it.`;
      this.emit("attention", `Stuck, needs you: ${task.title}`);
      return;
    }
    task.status = "failed";
    task.finishedAt = new Date().toISOString();
    await this.quietly(task, () => this.runner.drop(task, true));
    this.add(
      {
        title: task.title.startsWith("Fix: ") ? task.title : `Fix: ${task.title}`,
        description: `${original(task)}\n\n--- What failed last time ---\n${failure.slice(-12_000)}`,
        type: "self-heal", project: task.project, planFirst: "never",
      },
      { attempt: task.attempt + 1, parentId: task.id, from: task.branch },
    );
  }

  private async quietly(task: Task, work: () => Promise<void>) {
    try { await work(); } catch (error) { this.ctx(task, new AbortController().signal).log(`Cleanup problem: ${(error as Error).message}`); }
  }

  // ---- the gate: a person decides ----

  approve(id: string) {
    const task = this.get(id);
    if (task.status === "plan") {
      task.status = "queued";
      task.planFirst = "never";
      this.save();
      this.tick();
      return;
    }
    if (task.status !== "review") throw new UserError("This task is not waiting for review.");
    if (!task.review?.ok) throw new UserError("The checks failed, so this cannot be approved.");
    task.status = "merging";
    task.note = undefined;
    this.save();
    // One merge at a time, so each one is checked against what the previous one left behind.
    this.merges = this.merges.then(() => this.ship(task));
  }

  private async ship(task: Task) {
    const ctx = this.ctx(task, new AbortController().signal);
    try {
      ctx.log("\n=== SHIP ===");
      await this.runner.ship(task, ctx);
      await this.quietly(task, () => this.runner.drop(task, false));
      task.status = task.type === "ask" ? "answered" : "shipped";
      task.finishedAt = new Date().toISOString();
      if (task.review?.lesson) this.memory.add("approved", task.review.lesson, task.project);
      this.decided(task, "approved", task.review?.summary ?? "");
    } catch (error) {
      const message = (error as Error).message;
      ctx.log(`Not merged: ${message}`);
      if (error instanceof Outdated) {
        await this.fail(task, message, false);
        this.save();
        return;
      }
      task.status = "review";
      task.note = `Not merged: ${message}`;
    }
    this.save();
  }

  async reject(id: string, reason: string, followUp = true) {
    const task = this.get(id);
    const why = String(reason ?? "").trim().replace(/\s+/g, " ");
    if (!why) throw new UserError("Write one line on why, so the factory can learn from it.");
    if (task.status !== "plan" && task.status !== "review") throw new UserError("This task is not waiting for you.");
    const wasPlan = task.status === "plan";
    task.status = "rejected";
    task.finishedAt = new Date().toISOString();
    this.memory.add("rejected", why, task.project);
    this.decided(task, "rejected", why);
    this.save();
    await this.quietly(task, () => this.runner.drop(task, followUp));
    if (followUp) {
      this.add(
        {
          title: task.title,
          description: `${original(task)}\n\n--- Feedback on the last ${wasPlan ? "plan" : "attempt"} ---\n${why}${wasPlan ? `\n\nThe rejected plan was:\n${task.plan}` : ""}`,
          type: task.type, project: task.project, planFirst: wasPlan ? "always" : "never",
        },
        { parentId: task.id, from: task.branch },
      );
    }
  }

  async cancel(id: string) {
    const task = this.get(id);
    if (task.status !== "queued" && task.status !== "running") throw new UserError("Only queued or running tasks can be stopped.");
    task.status = "cancelled";
    task.finishedAt = new Date().toISOString();
    const run = this.running.get(id);
    run?.abort.abort();
    await run?.done;
    await this.quietly(task, () => this.runner.drop(task, false));
    this.save();
  }

  // ---- getting better ----

  private decided(task: Task, outcome: "approved" | "rejected" | "failed check", detail: string) {
    this.memory.record(task, outcome, detail);
    void this.learn();
  }

  private async learn() {
    const evidence = this.memory.due();
    if (!evidence || this.learning || this.paused || !this.started) return;
    this.learning = new AbortController();
    this.emit("state", null);
    try {
      this.memory.improve(await this.runner.learn(evidence, this.learning.signal));
    } catch (error) {
      // Not worth stopping work for. The evidence stays, so the next decision tries again.
      if (!this.learning.signal.aborted) console.error(`Learning step failed: ${(error as Error).message}`);
    }
    this.learning = null;
    this.emit("state", null);
  }

  /** Stop every worker and wait, so nothing is left running in the background. */
  async stop() {
    this.started = false;
    this.learning?.abort();
    const runs = [...this.running.values()];
    for (const r of runs) r.abort.abort();
    await Promise.all([...runs.map((r) => r.done), this.merges]);
  }
}

/** The request and any human feedback, without old failure logs, so repeated repairs do not pile up. */
const original = (task: Task) => task.description.split("\n\n--- What failed last time ---")[0];
