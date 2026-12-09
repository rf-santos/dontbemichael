import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { OpencodeFeedEntry, OpencodeSessionFeed } from '@shared/opencodeSessionFeed';

/** How often the stream asks main for the session's latest messages. */
const POLL_MS = 2000;

/**
 * An OpenCode agent's Work tab (Phase 10): the session event stream, not a
 * PTY terminal. The agent's PTY runs `opencode serve`, so its terminal
 * shows a server log, not the agent at work; the stream shows what the
 * session is doing instead — prompts in, replies out, tools running and
 * files changing — read from the serve API through `opencode:sessionFeed`.
 * Claude/Codex/Gemini agents keep the PTY view; this is only for
 * OpenCode. Polls while mounted, like a terminal tail.
 */
export function OpencodeSessionStream({ agentId }: { agentId: string }) {
  const { t } = useTranslation();
  const [feed, setFeed] = useState<OpencodeSessionFeed | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let alive = true;
    let timer: ReturnType<typeof setInterval> | null = null;
    const read = () => {
      void window.cth.opencodeSessionFeed(agentId)
        .then((f) => { if (alive) setFeed(f); })
        .catch(() => { /* a failed poll leaves the last feed up */ });
    };
    read();
    timer = setInterval(read, POLL_MS);
    return () => {
      alive = false;
      if (timer) clearInterval(timer);
    };
  }, [agentId]);

  // A live tail: follow the newest entry, like the terminal does.
  const count = feed?.entries.length ?? 0;
  useEffect(() => {
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [count]);

  if (!feed) return <StreamNote>{t('opencodeStream.checking')}</StreamNote>;
  if (!feed.ok) return <StreamNote>{t('opencodeStream.unavailable')}</StreamNote>;
  if (!feed.sessionId) return <StreamNote>{t('opencodeStream.noSession')}</StreamNote>;

  const status = feed.outcome
    ? feed.outcome === 'succeeded'
      ? t('opencodeStream.done')
      : feed.outcome
    : t('opencodeStream.working');
  return (
    <div style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' }}>
      <div style={{
        display: 'flex', alignItems: 'center', gap: 8, padding: '6px 12px',
        fontSize: 11, color: 'var(--cth-ink-500)',
        borderBottom: '1px solid var(--cth-line-2)'
      }}>
        <span style={{ fontFamily: 'var(--cth-font-mono)' }}>
          {t('opencodeStream.session', { id: feed.sessionId.slice(0, 18) })}
        </span>
        <span style={{ marginLeft: 'auto' }}>{status}</span>
      </div>
      <div ref={scrollRef} style={{ flex: 1, minHeight: 0, overflowY: 'auto', padding: '8px 12px', display: 'flex', flexDirection: 'column', gap: 6 }}>
        {feed.entries.length === 0 && (
          <div style={{ fontSize: 12, color: 'var(--cth-ink-500)' }}>{t('opencodeStream.empty')}</div>
        )}
        {feed.entries.map((entry, i) => <StreamEntry key={`${entry.time ?? 0}-${i}`} entry={entry} />)}
      </div>
    </div>
  );
}

function StreamNote({ children }: { children: React.ReactNode }) {
  return (
    <div style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16 }}>
      <p style={{ margin: 0, fontSize: 13, textAlign: 'center', color: 'var(--cth-ink-700)', maxWidth: 280 }}>{children}</p>
    </div>
  );
}

function StreamEntry({ entry }: { entry: OpencodeFeedEntry }) {
  const { t } = useTranslation();
  if (entry.kind === 'user') {
    return (
      <div style={{ fontSize: 12, lineHeight: '18px', color: 'var(--cth-ink-700)' }}>
        <span style={{ fontWeight: 600, color: 'var(--cth-ink-900)' }}>{t('opencodeStream.prompt')} </span>
        {entry.text}
      </div>
    );
  }
  if (entry.kind === 'assistant') {
    return (
      <div style={{ fontSize: 12, lineHeight: '18px', color: 'var(--cth-ink-900)' }}>
        {entry.text}
      </div>
    );
  }
  // A tool call: its name and what it acted on, with the first line of
  // what it returned underneath when there is one.
  return (
    <div style={{
      borderRadius: 'var(--cth-r-md)', padding: '4px 8px',
      background: 'var(--cth-paper-100)', boxShadow: 'inset 0 0 0 1px var(--cth-line-2)'
    }}>
      <div style={{ display: 'flex', alignItems: 'baseline', gap: 6, fontSize: 12, lineHeight: '18px' }}>
        <span style={{ fontFamily: 'var(--cth-font-mono)', fontWeight: 600, color: 'var(--cth-ink-900)', flexShrink: 0 }}>
          {entry.tool}
        </span>
        {entry.detail && (
          <span style={{ fontFamily: 'var(--cth-font-mono)', fontSize: 11, color: 'var(--cth-ink-700)', wordBreak: 'break-all' }}>
            {entry.detail}
          </span>
        )}
        {entry.status && (
          <span style={{ marginLeft: 'auto', fontSize: 11, color: 'var(--cth-ink-500)', flexShrink: 0 }}>{entry.status}</span>
        )}
      </div>
      {entry.text && (
        <div style={{ fontFamily: 'var(--cth-font-mono)', fontSize: 11, lineHeight: '16px', color: 'var(--cth-ink-500)', wordBreak: 'break-word', marginTop: 2 }}>
          {entry.text}
        </div>
      )}
    </div>
  );
}
