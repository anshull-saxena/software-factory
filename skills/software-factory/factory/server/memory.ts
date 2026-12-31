import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { Improvement, Lesson, MemoryView, Task } from "./types.ts";

const START = "<!-- factory:lessons:start -->";
const END = "<!-- factory:lessons:end -->";
const IN_CLAUDE_MD = 15;
/** Finished tasks between two self-improvement passes, and the least needed to judge a playbook. */
export const LEARN_EVERY = 6;
const WORSE_BY = 0.2;
const MAX_PLAYBOOK = 3000;

export function writeAtomic(file: string, text: string) {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(`${file}.tmp`, text);
  renameSync(`${file}.tmp`, file);
}

const oneLine = (s: string) => s.replace(/<!--|-->/g, "").replace(/\s+/g, " ").trim().slice(0, 400);
const rate = (rows: { right: number }[]) => (rows.length ? rows.reduce((n, r) => n + r.right, 0) / rows.length : 0);

/**
 * What the factory knows, in one SQLite file on this machine.
 * lessons.md is a readable copy for people and other agents. It is only read once, to fill an empty database.
 */
export class Memory {
  db: DatabaseSync;
  copy: string;
  home: string;

  constructor(file: string, copy: string, home: string) {
    mkdirSync(dirname(file), { recursive: true });
    this.copy = copy;
    this.home = home;
    this.db = new DatabaseSync(file);
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA busy_timeout = 3000;
      CREATE TABLE IF NOT EXISTS lessons (id INTEGER PRIMARY KEY AUTOINCREMENT, text TEXT NOT NULL, kind TEXT NOT NULL, project TEXT, created TEXT NOT NULL, active INTEGER NOT NULL DEFAULT 1);
      CREATE VIRTUAL TABLE IF NOT EXISTS lesson_words USING fts5(text, tokenize = 'porter');
      CREATE TABLE IF NOT EXISTS uses (task TEXT NOT NULL, lesson INTEGER NOT NULL, PRIMARY KEY (task, lesson));
      CREATE TABLE IF NOT EXISTS outcomes (task TEXT PRIMARY KEY, first INTEGER NOT NULL, right INTEGER NOT NULL, outcome TEXT NOT NULL, project TEXT NOT NULL, type TEXT NOT NULL, title TEXT NOT NULL, detail TEXT NOT NULL, cost REAL NOT NULL, playbook INTEGER NOT NULL, at TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS playbooks (version INTEGER PRIMARY KEY AUTOINCREMENT, text TEXT NOT NULL, note TEXT NOT NULL, created TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    `);
    if (!this.db.prepare("SELECT 1 FROM lessons LIMIT 1").get() && existsSync(copy)) {
      for (const m of readFileSync(copy, "utf8").matchAll(/^\d+\. (.+)$/gm)) this.insert("rule", m[1]);
    }
    this.publish();
  }

  // ---- lessons ----

  lessons(): Lesson[] {
    return this.db.prepare(`
      SELECT l.id, l.text, l.kind, count(o.task) AS used, coalesce(sum(o.right), 0) AS worked
      FROM lessons l LEFT JOIN uses u ON u.lesson = l.id LEFT JOIN outcomes o ON o.task = u.task
      WHERE l.active = 1 GROUP BY l.id ORDER BY l.id`).all() as unknown as Lesson[];
  }

  private insert(kind: string, text: string, project: string | null = null) {
    const line = oneLine(text);
    if (!line || this.db.prepare("SELECT 1 FROM lessons WHERE active = 1 AND lower(text) = lower(?)").get(line)) return;
    const { lastInsertRowid } = this.db.prepare("INSERT INTO lessons (text, kind, project, created) VALUES (?, ?, ?, ?)").run(line, kind, project, new Date().toISOString());
    this.db.prepare("INSERT INTO lesson_words (rowid, text) VALUES (?, ?)").run(lastInsertRowid, line);
  }

  /** kind "rule" is something the person said outright. The factory never rewrites or retires those by itself. */
  add(kind: "rule" | "rejected" | "approved" | "failed check" | "merged", text: string, project?: string) {
    this.insert(kind, text, project);
    this.publish();
  }

  edit(id: number, text: string) {
    const line = oneLine(text);
    if (!line) return this.retire(id);
    this.db.prepare("UPDATE lessons SET text = ?, kind = 'rule' WHERE id = ?").run(line, id);
    this.db.prepare("UPDATE lesson_words SET text = ? WHERE rowid = ?").run(line, id);
    this.publish();
  }

  retire(id: number) {
    this.db.prepare("UPDATE lessons SET active = 0 WHERE id = ?").run(id);
    this.db.prepare("DELETE FROM lesson_words WHERE rowid = ?").run(id);
    this.publish();
  }

  /** The lessons worth giving to this task: standing rules, the closest matches, and the newest few. */
  recall(task: Task): { ids: number[]; text: string } {
    const all = this.lessons();
    const words = [...new Set(`${task.title} ${task.description}`.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) ?? [])].slice(0, 60);
    const close = words.length
      ? this.db.prepare("SELECT rowid AS id, rank FROM lesson_words WHERE lesson_words MATCH ? ORDER BY rank LIMIT 30").all(words.map((w) => `"${w}"`).join(" OR ")) as { id: number; rank: number }[]
      : [];
    const byId = new Map(all.map((l) => [l.id, l]));
    const weight = ({ id, rank }: { id: number; rank: number }) => {
      const l = byId.get(id);
      return rank * (0.5 + ((l?.worked ?? 0) + 1) / ((l?.used ?? 0) + 2)); // rank is negative: lower is closer
    };
    const picked = new Set([
      ...all.filter((l) => l.kind === "rule").slice(-25).map((l) => l.id),
      ...close.sort((a, b) => weight(a) - weight(b)).slice(0, 10).map((c) => c.id),
      ...all.slice(-5).map((l) => l.id),
    ]);
    const chosen = all.filter((l) => picked.has(l.id));
    const use = this.db.prepare("INSERT OR IGNORE INTO uses (task, lesson) VALUES (?, ?)");
    for (const l of chosen) use.run(task.id, l.id);
    return { ids: chosen.map((l) => l.id), text: chosen.map((l) => `- ${l.text}`).join("\n") };
  }

  // ---- results, and getting better ----

  playbook(): { version: number; text: string; note: string } {
    const version = Number(this.meta("playbook") ?? 0);
    const row = this.db.prepare("SELECT version, text, note FROM playbooks WHERE version = ?").get(version);
    return (row as { version: number; text: string; note: string } | undefined) ?? { version: 0, text: "", note: "" };
  }

  private meta(key: string, value?: string): string | undefined {
    if (value !== undefined) this.db.prepare("INSERT INTO meta VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value").run(key, value);
    return (this.db.prepare("SELECT value FROM meta WHERE key = ?").get(key) as { value: string } | undefined)?.value;
  }

  /** Only a task's first attempt counts towards "right first time"; repairs are recorded but not scored. */
  record(task: Task, outcome: "approved" | "rejected" | "failed check", detail: string) {
    const right = outcome === "approved" && !task.parentId ? 1 : 0;
    this.db.prepare("INSERT INTO outcomes VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (task) DO NOTHING")
      .run(task.id, task.parentId ? 0 : 1, right, outcome, task.project, task.type, task.title, detail.slice(0, 1500), task.costUsd ?? 0, this.playbook().version, new Date().toISOString());
    this.rollBackIfWorse();
  }

  private scored(version: number) {
    return this.db.prepare("SELECT right FROM outcomes WHERE first = 1 AND playbook = ?").all(version) as { right: number }[];
  }

  private rollBackIfWorse() {
    const now = this.playbook();
    if (!now.version || this.meta(`kept-${now.version}`)) return;
    const mine = this.scored(now.version);
    if (mine.length < LEARN_EVERY) return;
    this.meta(`kept-${now.version}`, "1");
    const before = this.scored(Number(this.meta(`before-${now.version}`)));
    if (before.length >= LEARN_EVERY && rate(before) - rate(mine) >= WORSE_BY) this.undoPlaybook();
  }

  undoPlaybook() {
    const now = this.playbook().version;
    if (now) this.meta("playbook", this.meta(`before-${now}`) ?? "0");
  }

  /** What the next self-improvement pass should study, or null while there is too little new evidence. */
  due(): string | null {
    const since = this.meta("learned") ?? "";
    const first = this.db.prepare("SELECT count(*) AS n FROM outcomes WHERE first = 1 AND at > ?").get(since) as { n: number };
    if (first.n < LEARN_EVERY) return null;
    const results = this.db.prepare("SELECT outcome, first, project, type, title, detail FROM outcomes WHERE at > ? ORDER BY at DESC LIMIT 40").all(since);
    return JSON.stringify({ currentPlaybook: this.playbook().text, lessons: this.lessons(), results }, null, 1);
  }

  improve(change: Improvement) {
    const own = new Set(this.lessons().filter((l) => l.kind !== "rule").map((l) => l.id));
    for (const m of change.merge) {
      const ids = m.ids.filter((id) => own.has(id));
      if (ids.length < 2) continue;
      ids.forEach((id) => { own.delete(id); this.retire(id); });
      this.insert("merged", m.text);
    }
    for (const id of change.retire) if (own.has(id)) this.retire(id);
    const old = this.playbook();
    const text = change.playbook.trim().slice(0, MAX_PLAYBOOK);
    if (text && text !== old.text) {
      const { lastInsertRowid } = this.db.prepare("INSERT INTO playbooks (text, note, created) VALUES (?, ?, ?)").run(text, oneLine(change.note), new Date().toISOString());
      this.meta(`before-${lastInsertRowid}`, String(old.version));
      this.meta("playbook", String(lastInsertRowid));
    }
    this.meta("quotes", JSON.stringify([...change.quotes.map(oneLine), ...this.quotes()].slice(0, 12)));
    this.meta("learned", new Date().toISOString());
    this.publish();
  }

  quotes(): string[] { return JSON.parse(this.meta("quotes") ?? "[]"); }

  view(): MemoryView {
    const first = this.db.prepare("SELECT right FROM outcomes WHERE first = 1 ORDER BY at DESC LIMIT 20").all() as { right: number }[];
    const recent = first.slice(0, 10);
    const older = first.slice(10);
    return {
      lessons: this.lessons(),
      playbook: this.playbook(),
      right: { tasks: recent.length, now: rate(recent), before: older.length >= 5 ? rate(older) : null },
    };
  }

  // ---- readable copies ----

  publish() {
    const lessons = this.lessons();
    const { text } = this.playbook();
    const md = `# Lessons\n\nA copy of the factory's local database. Change lessons in the dashboard, or with ./factory/start.sh learn "..."\n\n${lessons.map((l) => `${l.id}. ${l.text}`).join("\n")}\n${text ? `\n## Playbook\n\n${text}\n` : ""}`;
    if (!existsSync(this.copy) || readFileSync(this.copy, "utf8") !== md) writeAtomic(this.copy, md);

    const file = join(this.home, "CLAUDE.md");
    const rules = lessons.filter((l) => l.kind === "rule");
    const rest = lessons.filter((l) => l.kind !== "rule");
    const shown = [...rules.slice(-IN_CLAUDE_MD), ...rest.slice(-Math.max(5, IN_CLAUDE_MD - rules.length))];
    const block = [START, "## Factory lessons", "", "Copied from the factory's local database. Full list: `factory/brain/lessons.md`. Do not edit this block.", "", ...shown.map((l) => `- ${l.text}`), END].join("\n");
    let old = "";
    if (existsSync(file)) old = readFileSync(file, "utf8");
    // Claude Code reads AGENTS.md only when there is no CLAUDE.md, so a new file has to import it.
    else if (existsSync(join(this.home, "AGENTS.md"))) old = "@AGENTS.md\n";
    const a = old.indexOf(START);
    const b = old.indexOf(END);
    const next = a >= 0 && b > a
      ? old.slice(0, a) + block + old.slice(b + END.length)
      : `${old.trimEnd()}${old.trim() ? "\n\n" : ""}${block}\n`;
    if (next !== old) writeAtomic(file, next);
  }
}
