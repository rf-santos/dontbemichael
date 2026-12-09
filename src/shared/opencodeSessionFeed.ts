/**
 * The session event stream for an OpenCode agent's Work tab (Phase 10,
 * docs/designs/opencode.md).
 *
 * An OpenCode agent's PTY runs `opencode serve`, so the terminal shows a
 * server log, not the agent at work. The Work tab shows this instead: the
 * session's messages from `GET /api/session/{id}/message`, mapped to one
 * line per thing the owner can follow — a prompt, a reply, a tool running,
 * a file changing.
 *
 * Shapes are from the live 2.2.7 probe (docs/opencode-phase10-evidence.md
 * §2, session `ses_da46f9075ffezhz6bWzRSncVgU`):
 *
 *   - user: `{type: 'user', text, time: {created}}`
 *   - assistant text: `{type: 'assistant', content: [{type: 'text', text}],
 *     time: {created, streamed, completed}}`
 *   - assistant tool: `{type: 'assistant', content: [{type: 'tool', id,
 *     name: 'read' | 'shell' | ..., state: {status, input: {path |
 *     command | code}, content: [{type: 'text', text}], metadata},
 *     time: {created, ran, completed}}]}`
 *   - idle: `{type: 'idle', time: {created}}` — a session marker, no text.
 *
 * The API returns messages NEWEST FIRST (timestamps descend down the
 * array); the feed is chronological, oldest first. Pure: no fs, no
 * Electron, no fetch — the caller reads the messages.
 */

/** One line of the stream view. */
export interface OpencodeFeedEntry {
  kind: 'user' | 'assistant' | 'tool';
  /** Display text, truncated (a reply snippet, a tool result line). */
  text: string;
  /** Tool calls only: the tool's name (`read`, `shell`, …). */
  tool?: string;
  /** Tool calls only: what it acted on — the file path, or the command. */
  detail?: string;
  /** Tool calls only: the tool's state (`completed`, `running`, `error`, …). */
  status?: string;
  /** Milliseconds since epoch, when the message carries one. */
  time?: number;
}

/** The `opencode:sessionFeed` IPC result: the live session's feed, or why
 *  there is none yet. `sessionId` is null before the watcher bootstraps
 *  the first session; `outcome` is the session's latest outcome
 *  (`succeeded`, `failed`, …) when the server reports one. */
export interface OpencodeSessionFeed {
  ok: boolean;
  sessionId: string | null;
  outcome: string | null;
  entries: OpencodeFeedEntry[];
  error?: string;
}

const TEXT_SNIPPET = 300;
const RESULT_SNIPPET = 200;
const FEED_LIMIT = 200;

function snippet(text: string, limit: number): string {
  const t = text.replace(/\s+/g, ' ').trim();
  return t.length > limit ? `${t.slice(0, limit)}…` : t;
}

function num(v: unknown): number | undefined {
  return typeof v === 'number' && Number.isFinite(v) ? v : undefined;
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}

/** The file path or command a tool call acted on, from its `state.input`. */
export function opencodeToolDetail(name: string, input: unknown): string | undefined {
  if (!isRecord(input)) return undefined;
  const path = input.path ?? input.filePath;
  if (typeof path === 'string' && path) return path;
  const command = input.command ?? input.code;
  if (typeof command === 'string' && command) return command;
  void name;
  return undefined;
}

/** First text line of a tool result's `state.content`, if it has one. */
function toolResultText(state: Record<string, unknown>): string {
  const content = Array.isArray(state.content) ? state.content : [];
  for (const c of content) {
    if (isRecord(c) && c.type === 'text' && typeof c.text === 'string' && c.text.trim()) {
      return snippet(c.text, RESULT_SNIPPET);
    }
  }
  return '';
}

/**
 * The feed entries for a session's messages, oldest first, capped at the
 * newest `limit` entries. `idle` markers and messages with nothing to show
 * are skipped. Unknown shapes are skipped, never thrown on: a server
 * version that adds a message kind must not blank the tab.
 */
export function opencodeSessionFeedEntries(messages: unknown[], opts: { limit?: number } = {}): OpencodeFeedEntry[] {
  const limit = opts.limit ?? FEED_LIMIT;
  const ordered = [...(Array.isArray(messages) ? messages : [])].reverse();
  const entries: OpencodeFeedEntry[] = [];
  for (const m of ordered) {
    if (!isRecord(m)) continue;
    const time = isRecord(m.time) ? num(m.time.created) : undefined;
    if (m.type === 'user' && typeof m.text === 'string' && m.text.trim()) {
      entries.push({ kind: 'user', text: snippet(m.text, TEXT_SNIPPET), time });
      continue;
    }
    if (m.type !== 'assistant') continue;
    const content = Array.isArray(m.content) ? m.content : [];
    for (const c of content) {
      if (!isRecord(c)) continue;
      if (c.type === 'text' && typeof c.text === 'string' && c.text.trim()) {
        entries.push({ kind: 'assistant', text: snippet(c.text, TEXT_SNIPPET), time });
      } else if (c.type === 'tool' && typeof c.name === 'string') {
        const state = isRecord(c.state) ? c.state : {};
        const status = typeof state.status === 'string' ? state.status : undefined;
        entries.push({
          kind: 'tool',
          text: toolResultText(state),
          tool: c.name,
          detail: opencodeToolDetail(c.name, state.input),
          status,
          time
        });
      }
    }
  }
  return entries.slice(-limit);
}
