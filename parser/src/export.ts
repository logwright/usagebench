// `usagebench export --md`: per-session (and per-model) deduplicated token totals as a Markdown table.
// Read-only, offline. Output has session ids, timestamps, model names and numbers only; no prompt or tool content.
import { basename } from "node:path";
import { logFiles, parseLenient, readText, type LogAgent } from "./logs.ts";
import { usage, type Totals, type UsageRecord } from "./index.ts";

const COLS = ["input", "output", "cache_write", "cache_read", "reasoning"] as const;
const cell = (s: string) => s.replace(/[|\r\n]/g, " ");

interface Session { agent: LogAgent; id: string; records: UsageRecord[]; mtimeMs: number }

// Claude: one session can span several files (a continued session repeats earlier rows), so rows are grouped by
// sessionId across files and deduplicated together. Codex dedups per rollout file, so one file is one session.
export function collectSessions(env: NodeJS.ProcessEnv = process.env, agents: LogAgent[] = ["claude", "codex"]): Session[] {
  const out = new Map<string, Session>();
  for (const agent of agents) {
    for (const f of logFiles(agent, env)) {
      const text = readText(f);
      if (text === null) continue;
      const { records } = parseLenient(agent, text);
      if (!records.length) continue;
      const fileId = basename(f.path).replace(/\.jsonl$/, "");
      const byKey = new Map<string, UsageRecord[]>();
      for (const r of records) {
        const id = agent === "claude" ? (r.session_id ?? fileId) : (records.find((x) => x.session_id)?.session_id ?? fileId);
        const key = agent === "claude" ? `${agent}\n${id}` : `${agent}\n${f.path}`;
        if (!byKey.has(key)) byKey.set(key, []);
        byKey.get(key)!.push(r);
        if (!out.has(key)) out.set(key, { agent, id, records: [], mtimeMs: 0 });
      }
      for (const [key, rs] of byKey) { const s = out.get(key)!; s.records.push(...rs); s.mtimeMs = Math.max(s.mtimeMs, f.mtimeMs); }
    }
  }
  return [...out.values()];
}

const row = (cells: (string | number)[]) => `| ${cells.join(" | ")} |`;
const head = (cols: string[]) => [row(cols), row(cols.map(() => "---"))];

export function renderMarkdown(sessions: Session[]): string {
  const lines = ["# usagebench export", "",
    "Deduplicated token totals per session, computed with the same rules as the usagebench fixtures. Ids, timestamps and numbers only.", "",
    ...head(["agent", "session", "first", "last", ...COLS])];
  const perModel: string[] = [];
  for (const s of sessions) {
    const ts = s.records.map((r) => r.timestamp).filter((t): t is string => !!t).sort();
    const t = usage(s.agent, s.records);
    lines.push(row([s.agent, cell(s.id), ts[0] ?? "", ts.at(-1) ?? "", ...COLS.map((k) => t[k])]));
    const models = [...new Set(s.records.map((r) => r.model ?? "unknown"))].sort();
    if (models.length > 1) for (const m of models) {
      const mt: Totals = usage(s.agent, s.records.filter((r) => (r.model ?? "unknown") === m));
      perModel.push(row([s.agent, cell(s.id), cell(m), ...COLS.map((k) => mt[k])]));
    }
  }
  if (!sessions.length) lines.push(row(["(no sessions found)", "", "", "", "", "", "", "", ""]));
  if (perModel.length) lines.push("", "## Per model (sessions that used more than one model)", "", ...head(["agent", "session", "model", ...COLS]), ...perModel);
  return lines.join("\n") + "\n";
}

// export --md [--latest | --session <id-prefix>] [--agent claude|codex]
export function exportCmd(args: string[]): number {
  const val = (flag: string) => { const i = args.indexOf(flag); return i >= 0 ? args[i + 1] : undefined; };
  if (!args.includes("--md")) { console.error("usagebench export needs --md (the only format so far)"); return 2; }
  const agent = val("--agent");
  if (agent !== undefined && agent !== "claude" && agent !== "codex") { console.error(`--agent must be claude or codex, got "${agent}"`); return 2; }
  const wanted = val("--session");
  if (args.includes("--session") && !wanted) { console.error("--session needs an id"); return 2; }
  let sessions = collectSessions(process.env, agent ? [agent] : undefined);
  if (wanted) sessions = sessions.filter((s) => s.id.startsWith(wanted));
  sessions.sort((a, b) => b.mtimeMs - a.mtimeMs);
  if (args.includes("--latest")) sessions = sessions.slice(0, 1);
  process.stdout.write(renderMarkdown(sessions));
  return 0;
}
