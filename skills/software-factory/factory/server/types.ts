export type TaskType = "feature" | "ask" | "alert" | "self-heal";
export type Phase = "context" | "act" | "verify";
export type PlanFirst = "auto" | "always" | "never";
export type Status =
  | "queued" | "running"
  | "plan"      // waiting for a person to approve the plan
  | "review"    // waiting for a person to approve the work
  | "merging" | "shipped" | "answered" | "rejected" | "failed" | "cancelled";

export interface Check { command: string; ok: boolean; output: string }

export interface Review {
  ok: boolean;
  summary: string;
  problems: string[];
  lookAt: string;
  lesson: string;
  checks: Check[];
  files: number;
}

export interface Task {
  id: string;
  title: string;
  description: string;
  type: TaskType;
  status: Status;
  createdAt: string;
  project: string;
  planFirst: PlanFirst;
  attempt: number;       // automatic repairs used so far
  parentId?: string;
  from?: string;         // branch of the earlier attempt this task continues
  branch?: string;
  base?: string;
  verifiedBase?: string; // base commit the checks ran against
  plan?: string;
  answer?: string;
  review?: Review;
  note?: string;         // why the last action on this task did not go through
  finishedAt?: string;
  costUsd?: number;
}

export interface Project {
  name: string;
  path: string;
  base?: string;
  setup?: string;
  verify?: string[];
  rules?: string[];
  offLimits?: string[];
}

export interface Config {
  owner: string;
  style: string;
  planFirst: PlanFirst;
  notify: boolean;
  quotes: string[];
  model: string | null;
  maxUsdPerStep: number | null;
  stepTimeoutMinutes: number;
  projects: Project[];
}

export interface Slot { id: string; taskId: string | null; phase: Phase | null; since: string | null; /** lessons given to the current task */ recalled: number[] }

export interface Lesson { id: number; text: string; kind: string; used: number; worked: number }

export interface MemoryView {
  lessons: Lesson[];
  playbook: { version: number; text: string; note: string };
  /** Share of recent tasks approved with no repair and no rejection. */
  right: { tasks: number; now: number; before: number | null };
}

export interface Improvement {
  merge: { ids: number[]; text: string }[];
  retire: number[];
  playbook: string;
  note: string;
  quotes: string[];
}

export interface Snapshot {
  started: boolean;
  learning: boolean;
  paused: string | null;
  owner: string;
  planFirst: PlanFirst;
  projects: string[];
  slots: Slot[];
  tasks: Task[];
  shipped: { total: number; days: { day: string; count: number }[] };
  memory: MemoryView;
  quotes: string[];
}

export interface Ctx {
  log: (line: string) => void;
  lessons: string;
  playbook: string;
  signal: AbortSignal;
}

export interface Runner {
  prepare(task: Task, ctx: Ctx): Promise<void>;
  plan(task: Task, ctx: Ctx): Promise<{ plan: string; big: boolean }>;
  act(task: Task, ctx: Ctx): Promise<void>;
  verify(task: Task, ctx: Ctx): Promise<{ review: Review; diff: string }>;
  ship(task: Task, ctx: Ctx): Promise<void>;
  /** Remove the worktree. keepBranch leaves the work for a follow-up task to continue. */
  drop(task: Task, keepBranch: boolean): Promise<void>;
  /** Study recent results and propose better lessons and working rules. */
  learn(evidence: string, signal: AbortSignal): Promise<Improvement>;
}

/** Claude itself cannot run (usage limit, signed out). Retrying a task would only burn attempts. */
export class StopLine extends Error {}

/** Approved work that no longer fits, because the base branch moved on. */
export class Outdated extends Error {}
