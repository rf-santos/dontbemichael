import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { useResolvedGodName } from '@/hooks/useResolvedGodName';
import type { AgentProvider } from '@shared/agentProvider';
import { providerPreset } from '@shared/agentProvider';
import { ENGINE_INSTALL_PTY, ENGINE_SIGNIN_PTY, engineSetupPhase, engineSetupPhaseOpensOffice, type EngineSetupStatus } from '@shared/engineSetup';
import { Icon, type IconName } from './Icon';
import { InfoTip } from './InfoTip';
import { PixelButton } from './PixelButton';
import { PtyTerminalView } from './PtyTerminalView';

/** How often the step looks again while the owner signs in in the browser. */
const SIGNIN_POLL_MS = 2000;

/**
 * Get Michael ready (docs/designs/get-michael-ready.md): Claude Code on this
 * computer, and the owner's Claude account, as two rows. A missing Claude
 * installs on its own with Claude's standalone installer; sign in opens the
 * browser and the step notices when it is done. The terminals stay behind
 * Show details. Used as setup's last step, in the Ask me card's dialog, in
 * Settings and from a stop card.
 *
 * OpenCode (docs/designs/opencode.md, Phase 5) generalises the two rows: the
 * first names the engine CLI ("OpenCode"), the second names the model
 * provider ("Provider" — local vLLM, Anthropic, OpenAI, …) instead of a
 * Claude account. There is NO account sign-in for OpenCode, so the sign in
 * and API key rows never show for it, and a missing OpenCode is never
 * installed from here — it installs itself through the missing-CLI ladder
 * when the team first starts (cliInstall.ts), which is the path that also
 * handles a machine with no Node. The Claude rows are unchanged.
 */
export function GetMichaelReady({ provider, onReadyChange, fix, manage }: {
  provider?: AgentProvider;
  onReadyChange?: (ready: boolean) => void;
  /** Opened from a stop card (office-stopped-account.md): `key` starts on the
   *  key form, `signin` offers a fresh sign in even when Claude still reads
   *  as signed in. */
  fix?: 'signin' | 'key';
  /** Settings and a stop card: a ready sign in offers the other way in (a new
   *  key or a Claude account in place of a key, an API key in place of an
   *  account), so the owner can always see and change how the team signs in. */
  manage?: boolean;
}) {
  const { t } = useTranslation();
  const godName = useResolvedGodName();
  // OpenCode has no Claude account: the second row is the model provider,
  // and the install is the spawn ladder's, never the Claude installer's.
  const isOpencode = provider === 'opencode';
  const cliLabel = isOpencode ? providerPreset('opencode').label : t('engineSetup.claude');
  const [status, setStatus] = useState<EngineSetupStatus | undefined>();
  const [statusFailed, setStatusFailed] = useState(false);
  const [installing, setInstalling] = useState(false);
  const [installFailed, setInstallFailed] = useState(false);
  const [browser, setBrowser] = useState(false);
  const [signInStuck, setSignInStuck] = useState(false);
  const [details, setDetails] = useState(false);
  const reads = useRef(0);
  const inFlight = useRef(false);
  const autoInstalled = useRef(false);
  // Use an API key instead of a Claude account: the key never comes back.
  const [keyForm, setKeyForm] = useState(fix === 'key');
  // A stop card's sign in finished in the browser (fix 'signin').
  const [signedInAgain, setSignedInAgain] = useState(false);
  // The team uses a key and the owner chose a Claude account instead (manage).
  const [switching, setSwitching] = useState(false);
  const [keyDraft, setKeyDraft] = useState('');
  const [keyBusy, setKeyBusy] = useState(false);
  const [keyError, setKeyError] = useState<string | undefined>();

  const read = useCallback(async (): Promise<EngineSetupStatus | undefined> => {
    const mine = ++reads.current;
    try {
      const s = await window.cth.engineSetupStatus(provider);
      if (mine === reads.current) {
        setStatus(s);
        setStatusFailed(false);
      }
      return s;
    } catch {
      if (mine === reads.current) setStatusFailed(true);
      return undefined;
    }
  }, [provider]);

  const install = useCallback(async () => {
    setInstallFailed(false);
    setInstalling(true);
    const res = await window.cth.engineSetupInstall(provider).catch(() => ({ ok: false }));
    if (!res.ok) { setInstalling(false); setInstallFailed(true); }
  }, [provider]);

  const signIn = useCallback(async () => {
    setSignInStuck(false);
    const res = await window.cth.engineSetupSignIn().catch(() => ({ ok: false }));
    setBrowser(res.ok);
    if (!res.ok) setSignInStuck(true);
  }, []);

  const saveKey = useCallback(async () => {
    if (!keyDraft.trim() || keyBusy) return;
    setKeyBusy(true);
    setKeyError(undefined);
    const res = await window.cth.engineSetupUseApiKey(keyDraft).catch(() => ({ ok: false as const, error: 'unreachable' as const }));
    setKeyBusy(false);
    if (!res.ok) {
      // A refusal shows Anthropic's own reason (a workspace key has its own message).
      // A key the computer cannot store shows what to do about it (keychain or keyring).
      setKeyError(res.error === 'refused' && 'reason' in res && res.reason
        ? t('engineSetup.keyError.refused', { reason: res.reason })
        : res.error === 'store' && 'reason' in res && res.reason
          ? res.reason
          : t(`engineSetup.keyError.${res.error ?? 'unreachable'}`));
      return;
    }
    setKeyDraft('');
    setKeyForm(false);
    setBrowser(false);
    setSignInStuck(false);
    void read();
  }, [keyDraft, keyBusy, read, t]);

  // First look, then install at once when Claude is missing: the owner already
  // pressed Next, or a stop card's fix, to get here, so there is nothing to
  // ask. Settings alone (manage, no fix) never installs on its own. OpenCode
  // never auto-installs here: it installs through the spawn ladder when the
  // team starts (cliInstall.ts), which is the path that also handles a
  // machine with no Node — the installer here is only ever started by hand.
  useEffect(() => {
    void read().then((s) => {
      if (s && s.applies && !s.installed && !autoInstalled.current && (!manage || fix) && !isOpencode) {
        autoInstalled.current = true;
        void install();
      }
    });
  }, [read, install, manage, fix, isOpencode]);

  // A setup terminal ended: read again. An install that ended without Claude
  // found failed; a sign in that ended still signed out did not finish.
  useEffect(() => window.cth.onEngineSetupChanged((e) => {
    void read().then((s) => {
      if (!s) return;
      if (e.id === ENGINE_INSTALL_PTY) {
        setInstalling(false);
        setInstallFailed(!s.installed);
      }
      // The sign in ended: stop waiting on the browser whatever it says, and
      // say it did not finish only when Claude still reads signed out.
      // A sign in from a key office that ended still on the key did not
      // finish either: main moves the team only once it is signed in.
      if (e.id === ENGINE_SIGNIN_PTY) {
        setBrowser(false);
        const stuck = s.signedIn === false || (switching && s.method === 'apiKey');
        setSignInStuck(stuck);
        if (!stuck) { setSignedInAgain(true); setSwitching(false); }
      }
    });
  }), [read, switching]);

  // While the owner signs in in the browser, look every 2 s, one look at a
  // time: each starts `claude auth status`, which can be slow to answer.
  useEffect(() => {
    if (!browser) return;
    const iv = setInterval(() => {
      if (inFlight.current) return;
      inFlight.current = true;
      void read().finally(() => { inFlight.current = false; });
    }, SIGNIN_POLL_MS);
    return () => clearInterval(iv);
  }, [browser, read]);

  const phase = engineSetupPhase(status, { installing, installFailed, browser, statusFailed });
  // From a stop card, ready means the fix is done too: a new key saved, or a
  // fresh sign in finished. OpenCode has no fix: nothing to wait for.
  const signInPending = !signedInAgain && ((fix === 'signin' && status?.method !== 'apiKey') || switching);
  const fixPending = !isOpencode && ((fix === 'key' && keyForm) || signInPending);
  const ready = engineSetupPhaseOpensOffice(phase) && !fixPending;
  useEffect(() => { onReadyChange?.(ready); }, [ready, onReadyChange]);
  // A finished step has nothing to show behind Show details.
  useEffect(() => { if (ready) setDetails(false); }, [ready]);

  // A fresh sign in over a ready row (fix or switch) is in the browser too.
  const inBrowser = phase === 'browser' || (browser && signInPending);
  const detailsPty = phase === 'installing' || phase === 'installFailed' ? ENGINE_INSTALL_PTY
    : inBrowser ? ENGINE_SIGNIN_PTY : null;
  const detailsToggle = detailsPty && (
    <button type="button" onClick={() => setDetails((d) => !d)} style={linkBtn}>
      {details ? t('engineSetup.hideDetails') : (inBrowser ? t('engineSetup.showClaude') : t('engineSetup.showDetails'))}
    </button>
  );
  const terminal = details && detailsPty && (
    <div style={{ marginTop: 10, height: 168, borderRadius: 'var(--cth-r-md)', overflow: 'hidden', boxShadow: 'inset 0 0 0 1px var(--cth-line)' }}>
      <PtyTerminalView key={detailsPty} ptyId={detailsPty} embedded />
    </div>
  );

  const claudeRow = (() => {
    // OpenCode is there but its version could not be read: the CLI row says
    // so instead of a green Installed over a setup that cannot start.
    if (isOpencode && status?.detail === 'version-unreadable') return (
      <Row icon="x" tone="bad" label={cliLabel} status={t('engineSetup.versionUnreadable')} bad>
        <div style={actions}>
          <PixelButton variant="primary" size="sm" onClick={() => void read()}>{t('engineSetup.tryAgain')}</PixelButton>
        </div>
      </Row>
    );
    switch (phase) {
      case 'checking': return <Row glyph={<Spinner />} tone="wait" label={cliLabel} status={t('engineSetup.checking')} />;
      case 'checkFailed': return (
        <Row icon="x" tone="bad" label={cliLabel} status={t('engineSetup.checkFailed')} bad>
          <div style={actions}>
            <PixelButton variant="primary" size="sm" onClick={() => { setStatusFailed(false); void read(); }}>{t('engineSetup.tryAgain')}</PixelButton>
          </div>
        </Row>
      );
      case 'missing': return isOpencode ? (
        <Row icon="arrow-right" tone="idle" label={cliLabel} status={t('engineSetup.notFoundOpencode')} />
      ) : (
        <Row icon="arrow-right" tone="idle" label={cliLabel} status={t('engineSetup.notFound')}>
          <div style={actions}>
            <PixelButton variant="primary" size="sm" onClick={() => { setDetails(false); void install(); }}>{t('engineSetup.install')}</PixelButton>
          </div>
        </Row>
      );
      case 'installing': return (
        <Row glyph={<Spinner />} tone="wait" label={cliLabel} status={t('engineSetup.installing')}>
          <div className="cth-engine-bar" aria-hidden><i /></div>
          <div style={actions}>{detailsToggle}</div>
          {terminal}
        </Row>
      );
      case 'installFailed': return (
        <Row icon="x" tone="bad" label={cliLabel} status={t('engineSetup.installFailed')} bad>
          <div style={actions}>
            <PixelButton variant="primary" size="sm" onClick={() => { setDetails(false); void install(); }}>{t('engineSetup.tryAgain')}</PixelButton>
            {detailsToggle}
          </div>
          {terminal}
        </Row>
      );
      default: return <Row icon="check" tone="ok" label={cliLabel} status={t('engineSetup.installed')} />;
    }
  })();

  // OpenCode's second row: the model provider, not a Claude account. There is
  // no sign-in for OpenCode — the provider is the local vLLM server, or a
  // cloud key — so no phase asks the owner to sign in. The row reports the
  // live probe main runs (readOpencodeSetupStatus, surfaced by
  // engineSetup:status): a provider that does not answer, or a cloud key
  // that was never saved, blocks here, with a retry that reads again. A CLI
  // whose version could not be read leaves the provider unreported until
  // the CLI row is retried.
  const providerRow = (() => {
    if (isOpencode && status?.detail === 'provider-unreachable') return (
      <Row icon="x" tone="bad" label={t('engineSetup.provider')} status={t('engineSetup.providerUnreachable')} bad>
        <div style={actions}>
          <PixelButton variant="primary" size="sm" onClick={() => void read()}>{t('engineSetup.tryAgain')}</PixelButton>
        </div>
      </Row>
    );
    if (isOpencode && status?.detail === 'provider-unconfigured') return (
      <Row icon="arrow-right" tone="idle" label={t('engineSetup.provider')} status={t('engineSetup.providerUnconfigured')}>
        <div style={actions}>
          <PixelButton variant="primary" size="sm" onClick={() => void read()}>{t('engineSetup.tryAgain')}</PixelButton>
        </div>
      </Row>
    );
    if (isOpencode && status?.detail === 'version-unreadable') {
      return <Row icon="clock" tone="idle" label={t('engineSetup.provider')} status={t('engineSetup.providerWaiting')} dim />;
    }
    switch (phase) {
      case 'checking':
      case 'checkFailed':
      case 'missing':
      case 'installing':
      case 'installFailed':
        return <Row icon="clock" tone="idle" label={t('engineSetup.provider')} status={t('engineSetup.providerWaiting')} dim />;
      default: return <Row icon="check" tone="ok" label={t('engineSetup.provider')} status={t('engineSetup.providerOpencode')} />;
    }
  })();

  // The API key form, from Sign in or from a sign in that could not be read.
  const keyFormRow = (
    <Row icon="arrow-right" tone="idle" label={t('engineSetup.apiKey')} info={<InfoTip text={t('engineSetup.keyInfo')} label={t('engineSetup.apiKey')} />}>
      <form onSubmit={(e) => { e.preventDefault(); void saveKey(); }} style={{ marginTop: 10, display: 'flex', flexDirection: 'column', gap: 6 }}>
        <label htmlFor="cth-engine-key" style={visuallyHidden}>{t('engineSetup.apiKey')}</label>
        <input id="cth-engine-key" className="cth-input" type="password" autoComplete="off" spellCheck={false} dir="ltr"
          value={keyDraft} onChange={(e) => { setKeyDraft(e.target.value); setKeyError(undefined); }}
          placeholder="sk-ant-…" aria-invalid={!!keyError} aria-describedby={keyError ? 'cth-engine-key-error' : undefined}
          style={keyInput} />
        {keyError && <div id="cth-engine-key-error" role="alert" style={{ fontSize: 12, lineHeight: '18px', color: 'var(--cth-coral-text)', overflowWrap: 'anywhere' }}>{keyError}</div>}
        <div style={{ ...actions, marginTop: 4 }}>
          <PixelButton variant="primary" size="sm" disabled={keyBusy || !keyDraft.trim()} onClick={() => void saveKey()}>
            {keyBusy ? t('engineSetup.keyChecking') : t('engineSetup.keySave')}
          </PixelButton>
          <PixelButton variant="ghost" size="sm" disabled={keyBusy} onClick={() => { setKeyForm(false); setKeyDraft(''); setKeyError(undefined); }}>{t('common.cancel')}</PixelButton>
        </div>
      </form>
    </Row>
  );

  const browserRow = (
    <Row glyph={<Spinner />} tone="wait" label={t('engineSetup.account')} status={t('engineSetup.inBrowser')}>
      <div style={actions}>
        <PixelButton variant="secondary" size="sm" onClick={() => void signIn()}>{t('engineSetup.openBrowserAgain')}</PixelButton>
        {detailsToggle}
      </div>
      {terminal}
    </Row>
  );

  const accountRow = (() => {
    switch (phase) {
      case 'checking':
      case 'checkFailed':
      case 'missing':
      case 'installing':
      case 'installFailed':
        return <Row icon="clock" tone="idle" label={t('engineSetup.account')} status={t('engineSetup.waitingInstall')} dim />;
      case 'signin': return keyForm ? keyFormRow : (
        <Row icon="arrow-right" tone="idle" label={t('engineSetup.account')} status={signInStuck ? t('engineSetup.signInStuck') : t('engineSetup.signInWhy', { godName })} bad={signInStuck}>
          <div style={actions}>
            <PixelButton variant="primary" size="sm" onClick={() => void signIn()}>{t('engineSetup.signIn')}</PixelButton>
            <PixelButton variant="secondary" size="sm" onClick={() => setKeyForm(true)}>{t('engineSetup.useApiKey')}</PixelButton>
          </div>
        </Row>
      );
      case 'browser': return browserRow;
      // Sign in could not be read: Michael may still start, but no green check.
      case 'unknown': return keyForm ? keyFormRow : (
        <Row icon="help" tone="idle" label={t('engineSetup.account')} status={t('engineSetup.signInUnknown')}>
          <div style={actions}>
            <PixelButton variant="secondary" size="sm" onClick={() => void signIn()}>{t('engineSetup.signIn')}</PixelButton>
            <PixelButton variant="secondary" size="sm" onClick={() => setKeyForm(true)}>{t('engineSetup.useApiKey')}</PixelButton>
          </div>
        </Row>
      );
      // A stop card's fix or a change from Settings: the key form, or a fresh
      // sign in, over the ready row.
      default: if (keyForm) return keyFormRow;
        if (signInPending) return browser ? browserRow : (
          <Row icon="arrow-right" tone="idle" label={t('engineSetup.account')} status={signInStuck ? t('engineSetup.signInStuck') : t('engineSetup.signInWhy', { godName })} bad={signInStuck}>
            <div style={actions}>
              <PixelButton variant="primary" size="sm" onClick={() => void signIn()}>{t('engineSetup.signIn')}</PixelButton>
              {switching && <PixelButton variant="ghost" size="sm" onClick={() => { setSwitching(false); setSignInStuck(false); }}>{t('common.cancel')}</PixelButton>}
            </div>
          </Row>
        );
        return status?.method === 'apiKey' ? (
        <Row icon="check" tone="ok" label={t('engineSetup.apiKey')} status={t('engineSetup.usingApiKey')}>
          {manage && (
            <div style={actions}>
              <PixelButton variant="secondary" size="sm" onClick={() => setKeyForm(true)}>{t('engineSetup.changeKey')}</PixelButton>
              <PixelButton variant="secondary" size="sm" onClick={() => { setSignedInAgain(false); setSwitching(true); void signIn(); }}>{t('engineSetup.useAccount')}</PixelButton>
            </div>
          )}
        </Row>
      ) : (
        <Row icon="check" tone="ok" label={t('engineSetup.account')}
          status={status?.email ? t('engineSetup.signedInAs', { email: status.email }) : t('engineSetup.signedIn')}>
          {manage && (
            <div style={actions}>
              <PixelButton variant="secondary" size="sm" onClick={() => setKeyForm(true)}>{t('engineSetup.useApiKey')}</PixelButton>
            </div>
          )}
        </Row>
      );
    }
  })();

  return (
    <div role="group" aria-label={t('engineSetup.title', { godName })} aria-busy={phase === 'checking' || phase === 'installing'}
      style={{ display: 'flex', flexDirection: 'column', borderRadius: 'var(--cth-r-lg)', boxShadow: 'inset 0 0 0 1px var(--cth-line)' }}>
      {claudeRow}
      <div style={{ borderTop: '1px solid var(--cth-line)' }} />
      {isOpencode ? providerRow : accountRow}
    </div>
  );
}

/** The step's heading line: the title with its explanation behind an info icon. */
export function GetMichaelReadyInfo({ provider }: { provider?: AgentProvider }) {
  const { t } = useTranslation();
  const godName = useResolvedGodName();
  const info = provider === 'opencode' ? t('engineSetup.infoOpencode', { godName }) : t('engineSetup.info', { godName });
  return <InfoTip text={info} label={t('engineSetup.title', { godName })} />;
}

const TONES = {
  ok: { background: 'var(--cth-green-soft)', color: 'var(--cth-green-text)' },
  bad: { background: 'var(--cth-coral-soft)', color: 'var(--cth-coral-text)' },
  wait: { background: 'var(--cth-indigo-soft)', color: 'var(--cth-indigo-text)' },
  idle: { background: 'var(--cth-neutral-soft)', color: 'var(--cth-ink-2)' }
} as const;

/** One row: an outline icon from the set, or a custom glyph (the spinner). */
function Row({ icon, glyph, tone, label, status, info, bad, dim, children }: {
  icon?: IconName; glyph?: ReactNode; tone: keyof typeof TONES; label: string; status?: string; info?: ReactNode; bad?: boolean; dim?: boolean; children?: ReactNode;
}) {
  const shown = icon
    ? <Icon name={icon} size={0.875} />
    : glyph;
  return (
    <div style={{ display: 'flex', gap: 12, alignItems: 'flex-start', padding: 14 }}>
      {/* A waiting row dims its icon only, so its text keeps full contrast. */}
      <span aria-hidden style={{ width: 26, height: 26, flexShrink: 0, display: 'grid', placeItems: 'center', borderRadius: 'var(--cth-r-md)', opacity: dim ? 0.55 : 1, ...TONES[tone] }}>{shown}</span>
      <div style={{ flex: 1, minWidth: 0 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 13, fontWeight: 600, color: dim ? 'var(--cth-ink-3)' : 'var(--cth-ink)' }}>{label}{info}</div>
        {status && <div role={bad ? 'alert' : undefined} style={{ fontSize: 12, lineHeight: '18px', marginTop: 2, color: bad ? 'var(--cth-coral-text)' : 'var(--cth-ink-3)' }}>{status}</div>}
        {children}
      </div>
    </div>
  );
}

const visuallyHidden: React.CSSProperties = {
  position: 'absolute', width: 1, height: 1, padding: 0, margin: -1, overflow: 'hidden', clip: 'rect(0 0 0 0)', whiteSpace: 'nowrap', border: 0
};

export function Spinner() {
  return <span className="cth-engine-spin" />;
}

const keyInput: React.CSSProperties = {
  width: '100%', height: 32, padding: '0 10px', borderRadius: 'var(--cth-r-md)', boxSizing: 'border-box',
  fontFamily: 'var(--cth-font-mono)', fontSize: 12.5, color: 'var(--cth-ink)', background: 'var(--cth-card)'
};
const actions: React.CSSProperties = { display: 'flex', gap: 8, marginTop: 10, flexWrap: 'wrap', alignItems: 'center' };
const linkBtn: React.CSSProperties = {
  minHeight: 28, padding: 0, border: 'none', background: 'transparent', cursor: 'pointer',
  fontFamily: 'var(--cth-font-ui)', fontSize: 12, color: 'var(--cth-ink-2)', textDecoration: 'underline'
};
