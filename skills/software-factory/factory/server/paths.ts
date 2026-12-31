import { existsSync, readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { userInfo } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { Memory } from "./memory.ts";
import type { Config } from "./types.ts";

export const ROOT = resolve(import.meta.dirname, "..");
export const HOME = process.env.FACTORY_HOME ?? dirname(ROOT);
export const STATE = process.env.FACTORY_STATE ?? join(ROOT, "state");
export const PORT = Number(process.env.FACTORY_PORT ?? 4173);
const BRAIN = process.env.FACTORY_BRAIN ?? join(ROOT, "brain");

export const openMemory = () => new Memory(join(BRAIN, "memory.db"), join(BRAIN, "lessons.md"), HOME);

function firstName(): string {
  let name = "";
  try { name = execFileSync("git", ["config", "user.name"], { cwd: HOME, encoding: "utf8" }); } catch { /* not set */ }
  return (name.trim() || userInfo().username).split(" ")[0];
}

export function loadConfig(): Config {
  const file = process.env.FACTORY_CONFIG ?? join(ROOT, "config.json");
  const config: Config = {
    owner: "", style: "Plain, simple English. Short sentences. The most important thing first.",
    planFirst: "auto", notify: true, quotes: [], model: null, maxUsdPerStep: null, stepTimeoutMinutes: 30, projects: [],
    ...(existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : {}),
  };
  if (!config.projects.length) config.projects = [{ name: basename(HOME), path: "." }];
  config.owner ||= firstName();
  return config;
}
