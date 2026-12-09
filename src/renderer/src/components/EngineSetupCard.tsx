import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useResolvedGodName } from '@/hooks/useResolvedGodName';
import type { EngineSetupStatus } from '@shared/engineSetup';
import { Dialog } from '@/shell/Dialog';
import { refreshNeedsYou } from '@/shell/useNeedsYou';
import { PixelButton } from './PixelButton';
import { GetMichaelReady } from './GetMichaelReady';

/**
 * Michael can't start yet (docs/designs/get-michael-ready.md): on Ask me while
 * the engine is missing or signed out, so an owner who chose Set up later, or
 * whose engine went away, is never left with an office that silently does
 * nothing. It opens the same Get Michael ready rows as setup's last step. The
 * team restarts when the engine turns ready, however that happens (useHive), not
 * from this card.
 */
export function EngineSetupCard({ status }: { status: EngineSetupStatus | null }) {
  const { t } = useTranslation();
  const godName = useResolvedGodName();
  const [open, setOpen] = useState(false);
  const [ready, setReady] = useState(false);
  if (!status?.applies || (!status.needed && !open)) return null;

  const done = () => {
    setOpen(false);
    refreshNeedsYou();
  };
  // Michael on another engine: the card speaks for the team members on Claude.
  const title = status.forTeam ? t('engineSetup.cardTitleTeam') : t('engineSetup.cardTitle', { godName });
  // The subtitle names what is actually missing: for OpenCode that is the
  // CLI, the model provider, or its version — never a Claude account.
  const subtitle = status.provider === 'opencode'
    ? (!status.installed
      ? t('engineSetup.cardNotInstalledOpencode')
      : status.detail === 'provider-unreachable' ? t('engineSetup.providerUnreachable')
      : status.detail === 'provider-unconfigured' ? t('engineSetup.providerUnconfigured')
      : status.detail === 'version-unreadable' ? t('engineSetup.versionUnreadable')
      : t('engineSetup.providerOpencode'))
    : (status.installed ? t('engineSetup.cardSignedOut') : t('engineSetup.cardNotInstalled'));

  return (
    <>
      <section aria-label={title} style={{
        position: 'relative', flexShrink: 0, padding: '13px 14px', borderRadius: 'var(--cth-r-xl)', background: 'var(--cth-card)',
        boxShadow: 'inset 0 0 0 1px var(--cth-line-2), var(--cth-shadow-md)'
      }}>
        <div style={{ fontSize: 13, fontWeight: 600, lineHeight: '18px', color: 'var(--cth-ink)' }}>{title}</div>
        <div style={{ marginTop: 2, fontSize: 12.5, lineHeight: '18px', color: 'var(--cth-ink-2)' }}>
          {subtitle}
        </div>
        <div style={{ marginTop: 10 }}>
          <PixelButton variant="primary" size="sm" onClick={() => setOpen(true)}>{t('engineSetup.cardAction', { godName })}</PixelButton>
        </div>
      </section>
      {open && (
        <Dialog
          title={t('engineSetup.title', { godName })}
          onClose={done}
          footer={<PixelButton variant="primary" size="md" onClick={done}>{ready ? t('engineSetup.done') : t('common.close')}</PixelButton>}
        >
          <GetMichaelReady provider={status.provider} onReadyChange={setReady} />
        </Dialog>
      )}
    </>
  );
}
