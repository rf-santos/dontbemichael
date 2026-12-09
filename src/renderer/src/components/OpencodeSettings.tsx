import { useEffect, useState, type CSSProperties } from 'react';
import { useTranslation } from 'react-i18next';
import { useResolvedGodName } from '@/hooks/useResolvedGodName';
import { useStore } from '@/store/store';
import { inferAgentProvider, modelsForProvider } from '@/store/config';
import { groupName, panelStyle } from './fieldText';
import { InfoTip } from './InfoTip';

/**
 * Settings > Agents: how the office runs on OpenCode (Phase 10) — the
 * model provider, the model, and the server each OpenCode agent runs on.
 * The Claude sign-in card (ClaudeSignInSettings) is for the team on
 * Claude; this is its OpenCode counterpart, and it shows only when a team
 * member actually runs on OpenCode.
 *
 * Provider / model are what the member is saved with. A member saved with
 * a Claude model id is migrated to an Anthropic ref at spawn (Phase 6),
 * so the provider label mirrors that migration; the model shown is the
 * saved id, not the migrated ref. The port is the deterministic serve
 * port main hands the agent (`opencode serve` on 127.0.0.1, one per
 * agent), read live so the card never restates the hash.
 */
export function OpencodeSettings() {
  const { t } = useTranslation();
  const godName = useResolvedGodName();
  const agents = useStore((s) => s.agents);
  const [godModel, setGodModel] = useState<string | undefined>(undefined);
  const [ports, setPorts] = useState<Record<string, number>>({});
  const opencodeAgents = agents.filter((a) => inferAgentProvider(a.command, a.provider) === 'opencode');

  useEffect(() => {
    void window.cth.getConfig().then((c) => setGodModel(c.godModel)).catch(() => { /* keep saved models */ });
  }, []);
  useEffect(() => {
    let alive = true;
    void Promise.all(opencodeAgents.map(async (a) => {
      const port = await window.cth.opencodeServerPort(a.id).catch(() => null);
      return [a.id, port] as const;
    })).then((rows) => {
      if (!alive) return;
      const next: Record<string, number> = {};
      for (const [id, port] of rows) if (port != null) next[id] = port;
      setPorts(next);
    });
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [opencodeAgents.map((a) => a.id).join(',')]);

  if (opencodeAgents.length === 0) return null;
  const catalog = modelsForProvider('opencode');
  return (
    <div data-opencode-settings="" style={group}>
      <h3 style={{ ...groupName, display: 'flex', gap: 6, alignItems: 'center' }}>
        {t('settings.opencode.title')}<InfoTip text={t('settings.opencode.tip')} />
      </h3>
      {opencodeAgents.map((a) => {
        const model = a.isGod ? (godModel ?? a.model) : a.model;
        const label = catalog.find((m) => m.id === model)?.label ?? model ?? 'Unknown';
        return (
          <div key={a.id} style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
            <span style={{ fontSize: 13, fontWeight: 600, color: 'var(--cth-ink-900)' }}>
              {a.name}{a.isGod ? ` · ${t('common.orchestrator')}` : ''}
            </span>
            <span style={{ fontSize: 12, color: 'var(--cth-ink-700)' }}>
              {t('settings.opencode.provider')}: {providerLabelForModel(model)}
              {' · '}{t('settings.opencode.model')}: {label}
            </span>
            <span style={{ fontFamily: 'var(--cth-font-mono)', fontSize: 12, color: 'var(--cth-ink-500)' }}>
              {t('settings.opencode.server')}: {ports[a.id] != null
                ? t('settings.opencode.serverPort', { port: ports[a.id] })
                : '…'}
            </span>
          </div>
        );
      })}
      <span style={{ fontSize: 12, color: 'var(--cth-ink-500)' }}>
        {t('settings.opencode.changeIn', { godName })}
      </span>
    </div>
  );
}

/**
 * The provider a saved model id runs under on OpenCode, mirroring the
 * spawn's migration (Phase 6, `resolveOpencodeModel`): a `provider/model`
 * ref names its provider; a bare Claude id migrates by family
 * (opus/sonnet/haiku → Anthropic, anything else → the local default);
 * the bare local id is the local default.
 */
export function providerLabelForModel(model: string | undefined): string {
  const ref = (model ?? '').replace(/\[[^\]]*\]$/, '');
  const slash = ref.indexOf('/');
  if (slash > 0) {
    switch (ref.slice(0, slash)) {
      case 'local': return 'Local (vLLM)';
      case 'anthropic': return 'Anthropic';
      case 'openai': return 'OpenAI';
      case 'google': return 'Google';
      default: return ref.slice(0, slash);
    }
  }
  if (/^claude-(opus|sonnet|haiku)-/.test(ref)) return 'Anthropic';
  return 'Local (vLLM)';
}

const group: CSSProperties = { ...panelStyle, gap: 10 };
