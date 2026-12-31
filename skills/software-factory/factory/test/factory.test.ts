import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, readdirSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { Config, Task } from "../server/types.ts";

process.env.FACTORY_CLAUDE = join(import.meta.dirname, "fake-claude.mjs");
const { Memory } = await import("../server/memory.ts");
const { Factory } = await import("../server/factory.ts");
const { LiveRunner } = await import("../server/live.ts");

function setup(project: object = {}) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "factory-")));
  const git = (...args: string[]) => execFileSync("git", args, { cwd: home, encoding: "utf8" }).trim();
  git("init", "-qb", "main");
  git("config", "user.name", "T");
  git("config", "user.email", "t@t");
  writeFileSync(join(home, ".gitignore"), ".factory/\nstate/\nbrain/\nCLAUDE.md\n");
  writeFileSync(join(home, "AGENTS.md"), "hi\n");
  git("add", "-A");
  git("commit", "-qm", "first");
  const config: Config = {
    owner: "T", style: "plain", planFirst: "auto", notify: false, quotes: [], model: null, maxUsdPerStep: null, stepTimeoutMinutes: 1,
    projects: [{ name: "p", path: ".", verify: ["! grep -rq broken --include='*.txt' ."], ...project }],
  };
  const make = () => new Factory(join(home, "state"), new Memory(join(home, "brain/memory.db"), join(home, "brain/lessons.md"), home), new LiveRunner(home, config), config, () => {});
  const factory = make();
  factory.start();
  return { home, git, factory, make };
}

async function until<T>(what: string, get: () => T | undefined | false): Promise<T> {
  for (let i = 0; i < 600; i++) {
    const value = get();
    if (value) return value;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error(`Timed out waiting for: ${what}`);
}
const reaches = (f: InstanceType<typeof Factory>, status: Task["status"], title?: string) =>
  until(status, () => f.tasks.find((t) => t.status === status && (!title || t.title === title)));
const trees = (home: string) => (existsSync(join(home, ".factory/worktrees")) ? readdirSync(join(home, ".factory/worktrees")) : []);

test("approve merges the work, cleans up and leaves a lesson", async () => {
  const { home, git, factory } = setup();
  factory.add({ title: "Add a thing" });
  const task = await reaches(factory, "review");
  assert.equal(git("log", "--oneline").split("\n").length, 1, "nothing is merged before a person approves");
  assert.match(factory.readRun(task, "diff.patch"), /new\.txt/);
  factory.approve(task.id);
  await reaches(factory, "shipped");
  assert.ok(existsSync(join(home, "new.txt")));
  assert.deepEqual(trees(home), []);
  assert.equal(git("branch", "--format=%(refname:short)"), "main");
  assert.equal(factory.snapshot().shipped.total, 1);
  assert.equal(factory.memory.lessons()[0].text, "lesson from Add a thing");
  assert.match(readFileSync(join(home, "CLAUDE.md"), "utf8"), /^@AGENTS\.md[\s\S]*lesson from Add a thing/);
});

test("a failed check comes back as a repair and then passes", async () => {
  const { factory, home, git } = setup();
  factory.add({ title: "BREAKONCE" });
  const task = await reaches(factory, "review");
  assert.equal(task.type, "self-heal");
  assert.equal(task.attempt, 1);
  factory.approve(task.id);
  await reaches(factory, "shipped");
  assert.deepEqual(trees(home), []);
  assert.equal(git("branch", "--format=%(refname:short)"), "main");
});

test("repairs stop after two and the result cannot be approved", async () => {
  const { factory } = setup();
  factory.add({ title: "ALWAYSBREAK" });
  const task = await reaches(factory, "review");
  assert.equal(factory.tasks.length, 3);
  assert.equal(task.attempt, 2);
  assert.throws(() => factory.approve(task.id), /cannot be approved/);
});

test("a reviewer can fail work whose tests pass", async () => {
  const { factory } = setup();
  factory.add({ title: "BADREVIEW" });
  await reaches(factory, "failed");
});

test("reject needs a reason, teaches the brain and queues a follow-up", async () => {
  const { factory } = setup();
  const first = factory.add({ title: "Thing" });
  await reaches(factory, "review");
  await assert.rejects(factory.reject(first.id, "  "), /one line/);
  await factory.reject(first.id, "Too many files");
  assert.ok(factory.memory.lessons().some((l) => l.kind === "rejected" && l.text === "Too many files"));
  const next = await reaches(factory, "review");
  assert.equal(next.parentId, first.id);
  assert.match(next.description, /Too many files/);
});

test("big changes wait for the plan to be approved", async () => {
  const { factory } = setup();
  const task = factory.add({ title: "BIG move" });
  await reaches(factory, "plan");
  assert.ok(factory.slots.every((s) => !s.taskId), "a waiting plan does not hold a slot");
  factory.approve(task.id);
  await reaches(factory, "review");
});

test("a usage limit pauses the line without using up repairs", async () => {
  const { factory } = setup();
  factory.add({ title: "LIMIT" });
  await until("paused", () => factory.paused);
  await reaches(factory, "queued");
  assert.equal(factory.tasks.length, 1);
  assert.equal(factory.tasks[0].attempt, 0);
});

test("two tasks on the same file: the second is repaired, not merged over the first", async () => {
  const { factory, git } = setup();
  factory.add({ title: "One file=same.txt" });
  factory.add({ title: "Two file=same.txt" });
  await until("both", () => factory.tasks.filter((t) => t.status === "review").length === 2);
  factory.tasks.forEach((t) => factory.approve(t.id));
  await reaches(factory, "shipped");
  const fixed = await until("repair", () => factory.tasks.find((t) => t.type === "self-heal" && t.status === "review"));
  assert.match(fixed.description, /conflicts with newer work/);
  assert.equal(git("status", "--porcelain"), "");
  factory.approve(fixed.id);
  await until("shipped", () => factory.snapshot().shipped.total === 2);
});

test("off-limits files cannot be changed", async () => {
  const { factory } = setup({ offLimits: ["secret*"] });
  factory.add({ title: "Touch file=secret.txt" });
  const task = await reaches(factory, "failed");
  assert.match(task.review!.problems[0], /off limits/);
});

test("ask returns an answer and changes nothing", async () => {
  const { factory, git } = setup();
  const task = factory.add({ title: "Why?", type: "ask" });
  await reaches(factory, "review");
  assert.equal(task.answer, "The answer is 42.");
  factory.approve(task.id);
  await reaches(factory, "answered");
  assert.equal(git("log", "--oneline").split("\n").length, 1);
});

test("stopping ends workers, and a restart picks the task up again", async () => {
  const { factory, make, home } = setup();
  const task = factory.add({ title: "SLOW" });
  await until("act", () => factory.slots[0].phase === "act");
  const started = Date.now();
  await factory.stop();
  assert.ok(Date.now() - started < 10_000);
  assert.equal(make().get(task.id).status, "queued");
  const again = make();
  await again.cancel(task.id);
  assert.deepEqual(trees(home), []);
});

test("three tasks run at once, a fourth waits", async () => {
  const { factory } = setup();
  for (let i = 0; i < 4; i++) factory.add({ title: `SLOW ${i}` });
  await until("acting", () => factory.slots.every((s) => s.phase === "act"));
  assert.equal(factory.tasks.filter((t) => t.status === "queued").length, 1);
  await factory.stop();
});

test("the factory studies its results, and drops a playbook that makes things worse", async () => {
  const { factory } = setup();
  const { memory } = factory;
  memory.add("rule", "Never touch billing");
  memory.add("approved", "Tests go in test/");
  memory.add("approved", "Put tests in the test folder");
  const [rule, a, b] = memory.lessons().map((l) => l.id);
  let n = 0;
  const finish = (outcome: "approved" | "rejected") =>
    memory.record({ id: `t${n++}`, title: "x", description: "", type: "feature", status: "shipped", createdAt: "", project: "p", planFirst: "never", attempt: 0 }, outcome, "");
  for (let i = 0; i < 5; i++) finish("approved");
  assert.equal(memory.due(), null, "too little evidence so far");
  finish("approved");
  assert.ok(memory.due());
  memory.improve({ merge: [{ ids: [a, b], text: "Tests live in test/" }], retire: [rule], playbook: "Guess more", note: "n", quotes: ["ha"] });
  assert.deepEqual(memory.lessons().map((l) => l.text), ["Never touch billing", "Tests live in test/"], "duplicates merge, the person's rule stays");
  assert.equal(memory.playbook().text, "Guess more");
  assert.equal(memory.due(), null);
  await new Promise((r) => setTimeout(r, 5));
  for (let i = 0; i < 6; i++) finish("rejected");
  assert.equal(memory.playbook().version, 0, "the worse playbook was rolled back");
});

test("recall picks the lessons that match the task", () => {
  const { factory } = setup();
  factory.memory.add("approved", "Invoices round to two decimals");
  for (let i = 0; i < 30; i++) factory.memory.add("approved", `Unrelated note number ${i}`);
  const task = factory.add({ title: 'Fix "invoice" totals (urgent) AND NOT' });
  assert.match(factory.memory.recall(task).text, /Invoices round/);
  assert.ok(factory.memory.recall(task).ids.length < 20);
  return factory.stop();
});

test("six finished tasks trigger one learning pass", async () => {
  const { factory } = setup();
  for (let i = 0; i < 6; i++) factory.add({ title: `Q${i}`, type: "ask" });
  for (let i = 0; i < 6; i++) factory.approve((await reaches(factory, "review")).id);
  await until("playbook", () => factory.memory.playbook().text === "Read the test first.");
  assert.deepEqual(factory.memory.quotes(), ["quip"]);
});
