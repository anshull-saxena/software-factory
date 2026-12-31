import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import { stripTypeScriptTypes } from "node:module";
import { join } from "node:path";
import { Factory, UserError } from "./factory.ts";
import { LiveRunner } from "./live.ts";
import { HOME, loadConfig, openMemory, PORT, ROOT, STATE } from "./paths.ts";

const config = loadConfig();
const clients = new Set<ServerResponse>();
const send = (event: string, data: unknown) => {
  const message = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const c of clients) c.write(message);
};

let queued = false;
const factory = new Factory(STATE, openMemory(), new LiveRunner(HOME, config), config, (event, data) => {
  if (event === "attention") return notify(String(data));
  if (event === "log") return send("log", data);
  if (queued) return;
  queued = true;
  setTimeout(() => { queued = false; send("state", factory.snapshot()); }, 40);
});

function notify(text: string) {
  if (!config.notify || process.platform !== "darwin") return;
  const script = ["on run argv", 'display notification (item 1 of argv) with title "Software Factory"', "end run"];
  spawn("osascript", [...script.flatMap((l) => ["-e", l]), text], { stdio: "ignore" }).on("error", () => {});
}

const json = (res: ServerResponse, code: number, body: unknown) => {
  res.writeHead(code, { "content-type": "application/json", "cache-control": "no-store" });
  res.end(JSON.stringify(body));
};

async function body(req: IncomingMessage): Promise<any> {
  // A JSON content type forces browsers to ask first, which blocks form posts from other sites.
  if (!req.headers["content-type"]?.startsWith("application/json")) throw new UserError("Send JSON.");
  let text = "";
  for await (const chunk of req) {
    text += chunk;
    if (text.length > 1_000_000) throw new UserError("Too large.");
  }
  try { return JSON.parse(text || "{}") ?? {}; } catch { throw new UserError("That is not valid JSON."); }
}

const FILES: Record<string, [string, string]> = {
  "/": ["index.html", "text/html; charset=utf-8"],
  "/style.css": ["style.css", "text/css; charset=utf-8"],
  "/app.js": ["app.ts", "text/javascript; charset=utf-8"],
  "/dots.ts": ["dots.ts", "text/javascript; charset=utf-8"],
  "/sheet.ts": ["sheet.ts", "text/javascript; charset=utf-8"],
  "/mark.svg": ["mark.svg", "image/svg+xml"],
  "/fonts/manrope.woff2": ["fonts/manrope.woff2", "font/woff2"],
  "/fonts/dm-mono.woff2": ["fonts/dm-mono.woff2", "font/woff2"],
  "/fonts/dm-mono-medium.woff2": ["fonts/dm-mono-medium.woff2", "font/woff2"],
};

const actions: Record<string, (input: any) => unknown> = {
  "POST /api/start": () => factory.start(),
  "POST /api/resume": () => factory.resume(),
  "POST /api/stop": () => { setTimeout(shutdown, 50); },
  "POST /api/tasks": ({ title, description, type, project, planFirst }) => factory.add({ title, description, type, project, planFirst }),
  "POST /api/lessons": ({ text }) => factory.memory.add("rule", String(text ?? "")),
  "POST /api/playbook/undo": () => factory.memory.undoPlaybook(),
};

async function handle(req: IncomingMessage, res: ServerResponse) {
  // Tasks run code on this machine, so only pages served from here may talk to this server.
  const hosts = [`localhost:${PORT}`, `127.0.0.1:${PORT}`];
  const origin = req.headers.origin;
  if (!hosts.includes(req.headers.host ?? "") || (origin && !hosts.some((h) => origin === `http://${h}`))) return json(res, 403, { error: "Only this computer may use the factory." });

  const path = new URL(req.url ?? "/", `http://localhost:${PORT}`).pathname;
  const route = `${req.method} ${path}`;
  if (req.method === "GET" && FILES[path]) {
    const [file, type] = FILES[path];
    const data = readFileSync(join(ROOT, "dashboard", file));
    res.writeHead(200, { "content-type": type, "cache-control": "no-store", "content-security-policy": "default-src 'self'; frame-ancestors 'none'" });
    return res.end(file.endsWith(".ts") ? stripTypeScriptTypes(data.toString()) : data);
  }
  if (route === "GET /api/events") {
    res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-store", connection: "keep-alive" });
    res.write(`event: state\ndata: ${JSON.stringify(factory.snapshot())}\n\n`);
    clients.add(res);
    return res.on("close", () => clients.delete(res));
  }
  if (route === "GET /api/state") return json(res, 200, factory.snapshot());
  if (actions[route]) {
    const result = actions[route](await body(req));
    factory.emit("state", null);
    return json(res, 200, result ?? {});
  }
  const lesson = path.match(/^\/api\/lessons\/(\d+)$/);
  if (lesson && req.method === "PUT") {
    factory.memory.edit(Number(lesson[1]), String((await body(req)).text ?? ""));
    factory.emit("state", null);
    return json(res, 200, {});
  }
  const m = path.match(/^\/api\/tasks\/([\w-]+)(?:\/(approve|reject|cancel))?$/);
  if (m) {
    const task = factory.get(m[1]);
    if (req.method === "GET" && !m[2]) return json(res, 200, { task, diff: factory.readRun(task, "diff.patch"), log: factory.readRun(task, "log.txt") });
    if (req.method === "POST" && m[2]) {
      const input = await body(req);
      if (m[2] === "approve") factory.approve(task.id);
      if (m[2] === "reject") await factory.reject(task.id, input.reason, input.followUp !== false);
      if (m[2] === "cancel") await factory.cancel(task.id);
      return json(res, 200, {});
    }
  }
  json(res, 404, { error: "Not found" });
}

const server = createServer((req, res) => {
  handle(req, res).catch((error) => {
    if (!(error instanceof UserError)) console.error(error);
    if (!res.headersSent) json(res, error instanceof UserError ? 400 : 500, { error: error.message });
    else res.end();
  });
});

let stopping = false;
async function shutdown() {
  if (stopping) return;
  stopping = true;
  console.log("\nStopping workers…");
  await factory.stop();
  process.exit(0);
}
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);

server.on("error", (e: NodeJS.ErrnoException) => {
  console.error(e.code === "EADDRINUSE" ? `Port ${PORT} is already in use. Try FACTORY_PORT=4174 ./factory/start.sh` : e.message);
  process.exit(1);
});
server.listen(PORT, "127.0.0.1", () => {
  factory.save();
  console.log(`Software Factory is ready\n\n  http://localhost:${PORT}\n\nWork begins when you press Start there. Ctrl+C stops everything.`);
});
