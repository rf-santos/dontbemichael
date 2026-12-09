/**
 * What Settings → "Reset memory" erases (app:resetMemory in index.ts), so each
 * team member starts as on its first day while the office stays: the team,
 * cards, waiting messages, schedules, settings and Company knowledge are kept
 * (docs/designs/reset-agent-memory.md).
 *
 * Per member, Michael and Research included:
 *   - its memory index and notes folder (memory.md, memory/), which hold the
 *     tidy up's inbox, procedures, handoffs and the last clear
 *   - its handled messages (inbox/.done, outbox/.sent; R6, R8)
 *   - its Claude Code conversations, by the session ids the app recorded (E3)
 *   - Claude Code's own auto memory for its working folders (R2)
 *   - its OpenCode agent folder state (Phase 7): `<agentDir>/.opencode/`
 *     — generated agent files, the hive plugin, and the bundled-skills
 *     copy. All of it is regenerated on the next spawn, so removing it
 *     whole is the OpenCode half of "starts as on its first day".
 * and once for the office: the tidy up's copies (hive/backups).
 *
 * OpenCode sessions themselves are NOT files the reset can target
 * per-member (Phase 7, probed live on 2.2.7): they live in the server's
 * SQLite database (`~/.local/share/opencode/opencode.db` on Linux,
 * `~/Library/Application Support/opencode/opencode.db` on macOS), one
 * database for every project on the machine — deleting it would wipe
 * other projects' sessions too. Freshness after a reset comes from the
 * two things the app does own: `forgetSessions()` clears every
 * recorded `sessionId` from registry.json (engine-agnostic, already
 * ran for OpenCode members), so the next spawn bootstraps a brand-new
 * session instead of resuming, and the `.opencode/` removal above drops
 * the agent-side state. The old session rows stay orphaned in the
 * database, unreachable by the app. `~/.config/opencode/` — the user's
 * global OpenCode config and skills — is NEVER a reset target.
 *
 * Where ids and folders come from (R5): never from the hive's log or registry,
 * which members' shells can write, so no member can steer a delete. Session
 * ids come from Pulse's cost records (harness.db) and the private session
 * record; working folders from the roster and Research's desk.
 *
 * No electron import, so tests drive it with temporary folders.
 */
import { existsSync, readdirSync, realpathSync, rmSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { basename, dirname, join, resolve, sep } from 'node:path';

/** The private record of each member's session ids, one JSON line each,
 *  written by hive.recordSession from authenticated hook frames and from the
 *  cost sampler (index.ts, always without a file). A line from a hook frame
 *  can also carry `transcript`, the session's file, which run comparison
 *  reads (transcriptsFromRecord). */
export const MEMBER_SESSIONS_FILE = 'member-sessions.jsonl';

/** The session id charset (transcript.ts VALID_SESSION_ID). */
const SESSION_ID = /^[A-Za-z0-9_-]+$/;
const MEMBER_ID = /^[\w-]+$/;

type Ids = Map<string, Set<string>>;

function add(map: Ids, agentId: unknown, sessionId: unknown): void {
  if (typeof agentId !== 'string' || !MEMBER_ID.test(agentId)) return;
  if (typeof sessionId !== 'string') return;
  // A cost sample keyed `transcript:<id>` took that id from the registry,
  // which members can write, so it never names a delete (R5; pre-landing review).
  const id = sessionId;
  if (!id || !SESSION_ID.test(id)) return;
  let set = map.get(agentId);
  if (!set) map.set(agentId, (set = new Set()));
  set.add(id);
}

/** Session ids by member from Pulse's cost rows of this office
 *  (`SELECT agent_id, json_extract(attrs, '$.s') AS s ...`). */
export function idsFromCostRows(rows: Array<{ agent_id: unknown; s: unknown }>, into: Ids = new Map()): Ids {
  for (const r of rows) add(into, r.agent_id, r.s);
  return into;
}

/** Session ids by member from the private record's lines; a bad line is skipped. */
export function idsFromRecord(text: string, into: Ids = new Map()): Ids {
  const owners = sessionOwners(text);
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    try {
      const row = JSON.parse(line) as { agentId?: unknown; sessionId?: unknown };
      if (typeof row.sessionId === 'string' && owners.get(row.sessionId) !== row.agentId) continue;
      add(into, row.agentId, row.sessionId);
    } catch { /* a torn line */ }
  }
  return into;
}

/** Who first recorded each session id in the private record. A session is
 *  one member's: a later line naming it for another member came from that
 *  member's own hook secret speaking for a session it never ran (a shell can
 *  send its own frames), so readers skip it. First claim wins: a member's own
 *  first hook records its id before the registry or log shows it to anyone. */
export function sessionOwners(text: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    try {
      const { agentId, sessionId } = JSON.parse(line) as { agentId?: unknown; sessionId?: unknown };
      if (typeof agentId !== 'string' || !MEMBER_ID.test(agentId)) continue;
      if (typeof sessionId !== 'string' || !SESSION_ID.test(sessionId) || out.has(sessionId)) continue;
      out.set(sessionId, agentId);
    } catch { /* a torn line */ }
  }
  return out;
}

/** Each member's session on its last valid line of the private record, not
 *  its last new id: a record can read A, B, then A again. A line naming a
 *  session another member recorded first is skipped (sessionOwners). */
export function lastIdsFromRecord(text: string): Map<string, string> {
  const owners = sessionOwners(text);
  const out = new Map<string, string>();
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    try {
      const { agentId, sessionId } = JSON.parse(line) as { agentId?: unknown; sessionId?: unknown };
      if (typeof agentId !== 'string' || !MEMBER_ID.test(agentId)) continue;
      if (typeof sessionId !== 'string' || !SESSION_ID.test(sessionId)) continue;
      if (owners.get(sessionId) !== agentId) continue;
      out.set(agentId, sessionId);
    } catch { /* a torn line */ }
  }
  return out;
}

/** Each member's recorded transcript files, by session id, from the private
 *  record's lines. Only a file named for its own session is kept. */
export function transcriptsFromRecord(text: string): Map<string, Map<string, string>> {
  const out = new Map<string, Map<string, string>>();
  const owners = sessionOwners(text);
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    try {
      const row = JSON.parse(line) as { agentId?: unknown; sessionId?: unknown; transcript?: unknown };
      const { agentId, sessionId, transcript } = row;
      if (typeof agentId !== 'string' || !MEMBER_ID.test(agentId)) continue;
      if (typeof sessionId !== 'string' || !SESSION_ID.test(sessionId)) continue;
      // Only the member that first recorded the session (sessionOwners).
      if (owners.get(sessionId) !== agentId) continue;
      if (typeof transcript !== 'string' || basename(transcript) !== `${sessionId}.jsonl`) continue;
      let files = out.get(agentId);
      if (!files) out.set(agentId, (files = new Map()));
      files.set(sessionId, transcript);
    } catch { /* a torn line */ }
  }
  return out;
}

/** Each member's working folders from the roster (its own file in the office
 *  folder, outside every member's writable folders): cwd and worktreePath of
 *  current and archived members. */
export function foldersFromRoster(snapshot: unknown): Map<string, string[]> {
  const out = new Map<string, string[]>();
  const snap = snapshot as { agents?: unknown; archived?: unknown; restorable?: unknown } | null;
  // Restorable too: every member waits there from launch until it respawns.
  const entries = [
    ...(Array.isArray(snap?.agents) ? snap!.agents as unknown[] : []),
    ...(Array.isArray(snap?.archived) ? snap!.archived as unknown[] : []),
    ...(Array.isArray(snap?.restorable) ? snap!.restorable as unknown[] : [])
  ];
  for (const e of entries) {
    const a = e as { id?: unknown; cwd?: unknown; worktreePath?: unknown } | null;
    if (!a || typeof a.id !== 'string' || !MEMBER_ID.test(a.id)) continue;
    const list = out.get(a.id) ?? [];
    for (const f of [a.cwd, a.worktreePath]) {
      if (typeof f === 'string' && f.trim() && !list.includes(f)) list.push(f);
    }
    out.set(a.id, list);
  }
  return out;
}

export interface MemoryResetInput {
  hiveRoot: string;
  /** Members to reset: every folder under hive/agents but the owner's. */
  memberIds: string[];
  /** Working folders by member (foldersFromRoster). */
  folders: Map<string, string[]>;
  /** Session ids by member (idsFromCostRows + idsFromRecord). */
  sessions: Ids;
  /** Claude Code's project folders for a working folder (transcript.ts projectDirs). */
  projectDirsOf: (folder: string) => string[];
  /** The git repository root of a folder, or null when it is not in one. */
  gitTop: (folder: string) => string | null;
  /** Research's desk: its project folders are its alone and go whole, as in
   *  Reset & start over (factoryReset.ts). */
  research?: { id: string; desk: string | null };
}

/** Every path the reset removes. Pure: it only builds paths and reads nothing. */
export function memoryResetTargets(p: MemoryResetInput): string[] {
  const out = new Set<string>();
  const ids = p.memberIds.filter((id) => MEMBER_ID.test(id) && id !== 'human');
  for (const id of ids) {
    const dir = join(p.hiveRoot, 'agents', id);
    out.add(join(dir, 'memory.md'));
    out.add(join(dir, 'memory'));
    out.add(join(dir, 'inbox', '.done'));
    out.add(join(dir, 'outbox', '.sent'));
    // Phase 7: the OpenCode agent folder state — generated opencode.json,
    // agent file, hive plugin, bundled-skills copy. Regenerated on the
    // next spawn, so the whole dir goes. (Claude members have no such
    // dir; the erase step skips missing targets.)
    out.add(join(dir, '.opencode'));
    const sessions = [...(p.sessions.get(id) ?? [])];
    for (const folder of p.folders.get(id) ?? []) {
      for (const proj of p.projectDirsOf(folder)) {
        for (const sid of sessions) {
          out.add(join(proj, `${sid}.jsonl`));
          out.add(join(proj, sid));
        }
      }
      // Claude Code keys auto memory by the repository root (subfolders and
      // worktrees share it); a folder outside a repository is its own key.
      const roots = new Set([folder, p.gitTop(folder) ?? folder]);
      for (const root of roots) for (const proj of p.projectDirsOf(root)) out.add(join(proj, 'memory'));
    }
  }
  if (p.research?.desk && ids.includes(p.research.id)) {
    for (const proj of p.projectDirsOf(p.research.desk)) out.add(proj);
  }
  out.add(join(p.hiveRoot, 'backups'));
  return [...out];
}

/** The folders a reset names to the owner: where Claude Code's own notes go
 *  (R2), one per repository or folder. */
/** The folder Claude Code keys a working folder's auto memory by: its
 *  repository's root, and for a linked worktree the main repository's, since
 *  a repository's worktrees share one auto memory (pre-landing review). Null
 *  outside a repository or when git can't answer within 2 s. */
export function gitTopOf(folder: string): string | null {
  try {
    if (!existsSync(folder)) return null;
    const ask = (...flags: string[]): string[] => {
      const r = spawnSync('git', ['-C', folder, 'rev-parse', ...flags, '--show-toplevel', '--git-common-dir'], { encoding: 'utf8', timeout: 2000, windowsHide: true });
      return r.status === 0 ? r.stdout.split(/\r?\n/).map((l) => l.trim()) : [];
    };
    // git before 2.31 has no --path-format; its common dir is then relative
    // to the folder.
    let [top, common] = ask('--path-format=absolute');
    if (!top) [top, common] = ask();
    if (!top) return null;
    // The main repository's .git folder names its root; a submodule's or a
    // bare one's doesn't, so those keep their own top.
    return common && basename(common) === '.git' ? resolve(folder, dirname(common)) : resolve(top);
  } catch { return null; }
}

export function autoMemoryFolders(folders: Map<string, string[]>, gitTop: (folder: string) => string | null): string[] {
  const out = new Set<string>();
  for (const list of folders.values()) for (const f of list) out.add(gitTop(f) ?? f);
  return [...out].sort();
}

function real(path: string): string | null {
  try { return realpathSync(path); } catch { return null; }
}

function inside(child: string, root: string): boolean {
  return child === root || child.startsWith(root.endsWith(sep) ? root : root + sep);
}

/** Remove each target that sits, link free, under one of `roots`. A target
 *  whose folder resolves anywhere else (a member's folder swapped for a link)
 *  is refused, never followed. Returns what went, what failed and what was
 *  refused. */
export function eraseMemoryTargets(targets: string[], roots: string[]): { removed: number; failed: string[]; refused: string[] } {
  const realRoots = roots.map(real).filter((r): r is string => !!r);
  let removed = 0;
  const failed: string[] = [];
  const refused: string[] = [];
  for (const t of targets) {
    const abs = resolve(t);
    if (!existsSync(abs)) continue;
    const parent = real(dirname(abs));
    const expected = parent ? join(parent, abs.slice(dirname(abs).length + 1)) : null;
    if (!parent || !expected || !realRoots.some((r) => inside(expected, r))) { refused.push(t); continue; }
    // Retried briefly, as Reset & start over does, for a file a stopping
    // process still holds (Windows).
    try { rmSync(expected, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }); removed++; } catch { failed.push(t); }
  }
  return { removed, failed, refused };
}

/** Members to reset: every folder under hive/agents except the owner's. */
export function memberIdsIn(hiveRoot: string): string[] {
  try {
    return readdirSync(join(hiveRoot, 'agents'), { withFileTypes: true })
      .filter((d) => d.isDirectory() && d.name !== 'human' && MEMBER_ID.test(d.name))
      .map((d) => d.name);
  } catch { return []; }
}
