'use strict';

/**
 * OpenCode connectors/MCP (Phase 9, docs/designs/opencode.md).
 *
 * Claude connectors are lost on OpenCode: the app holds no credential for
 * them, so they are never emitted. What reaches an OpenCode agent is the
 * app's own MCP servers plus granted owner-added MCP integrations, as the
 * `mcp` block of its `opencode.json` — an allowlist built only from the
 * agent's capabilities and integration grants. Research stays the only
 * agent with webfetch/websearch allowed, and the trust layer has no engine
 * branch at all (its judge always runs on Claude, whatever engine the
 * office runs on). The live 2.2.7 probe is in
 * docs/opencode-phase9-evidence.md, not in this file.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');

const MCP = loadTs('src/main/opencodeMcp.ts');
const CFG = loadTs('src/main/opencodeConfig.ts');
const P = loadTs('src/shared/agentProvider.ts');

const read = (p) => fs.readFileSync(path.resolve(__dirname, '..', p), 'utf8');

function inputs(over = {}) {
  return {
    brokerUrl: 'http://127.0.0.1:41001',
    brokerToken: 'probe-token-1',
    nodeCommand: '/usr/local/bin/node',
    scripts: {
      mail: '/app/resources/md-mail-mcp.cjs',
      integrations: '/app/resources/md-integrations-mcp.cjs',
      git: '/app/resources/md-git-mcp.cjs',
      whatsapp: '/app/resources/md-whatsapp-mcp.cjs'
    },
    wantsMail: false,
    wantsIntegrations: false,
    wantsGit: false,
    wantsWhatsApp: false,
    mcpIntegrationIds: [],
    ...over
  };
}

test('an agent given nothing gets no MCP servers at all', () => {
  // Value: protects=the allowlist defaults to nothing; fails_when=an empty grant still emits a server; why_new=Phase 9; seam=pure
  assert.deepEqual(MCP.opencodeMcpBlock(inputs()), {});
});

test('md-mail is a local server with the same command and broker env Claude gets', () => {
  // Value: protects=mail reaches an OpenCode agent through md-mail, not a Claude connector; fails_when=the command, env or token changes; why_new=Phase 9; seam=pure
  const block = MCP.opencodeMcpBlock(inputs({ wantsMail: true }));
  assert.deepEqual(block, {
    'md-mail': {
      type: 'local',
      command: ['/usr/local/bin/node', '/app/resources/md-mail-mcp.cjs'],
      environment: { MD_BROKER_URL: 'http://127.0.0.1:41001', MD_BROKER_TOKEN: 'probe-token-1' },
      enabled: true
    }
  });
});

test('all four app servers, each only when wanted', () => {
  // Value: protects=each server rides only on its own capability; fails_when=a server leaks to an agent without the grant; why_new=Phase 9; seam=pure
  const block = MCP.opencodeMcpBlock(inputs({ wantsMail: true, wantsIntegrations: true, wantsGit: true, wantsWhatsApp: true }));
  assert.deepEqual(Object.keys(block).sort(), ['md-git', 'md-integrations', 'md-mail', 'md-whatsapp']);
  assert.equal(block['md-integrations'].command[1], '/app/resources/md-integrations-mcp.cjs');
  assert.equal(block['md-git'].command[1], '/app/resources/md-git-mcp.cjs');
  assert.equal(block['md-whatsapp'].command[1], '/app/resources/md-whatsapp-mcp.cjs');
  for (const s of Object.values(block)) {
    assert.equal(s.type, 'local');
    assert.equal(s.environment.MD_BROKER_TOKEN, 'probe-token-1');
  }
  const mailOnly = MCP.opencodeMcpBlock(inputs({ wantsMail: true, wantsWhatsApp: true }));
  assert.deepEqual(Object.keys(mailOnly).sort(), ['md-mail', 'md-whatsapp']);
});

test('owner-added MCP integrations are remote entries at the broker, with the spawn token', () => {
  // Value: protects=the Phase 9 plan shape {"type":"remote","url":...,"headers":{...}} for granted MCP integrations; fails_when=the URL or header changes; why_new=Phase 9; seam=pure
  const block = MCP.opencodeMcpBlock(inputs({ mcpIntegrationIds: ['notion', 'linear'] }));
  assert.deepEqual(block, {
    'md-mcp-linear': {
      type: 'remote',
      url: 'http://127.0.0.1:41001/mcp/linear',
      headers: { Authorization: 'Bearer probe-token-1' },
      enabled: true
    },
    'md-mcp-notion': {
      type: 'remote',
      url: 'http://127.0.0.1:41001/mcp/notion',
      headers: { Authorization: 'Bearer probe-token-1' },
      enabled: true
    }
  });
});

test('the builder fails closed: no token, no node, no script, no server', () => {
  // Value: protects=a half-built MCP entry never reaches the server; fails_when=a missing credential still emits a server; why_new=Phase 9; seam=pure
  assert.deepEqual(MCP.opencodeMcpBlock(inputs({ brokerToken: '' })), {});
  assert.deepEqual(MCP.opencodeMcpBlock(inputs({ brokerUrl: '' })), {});
  assert.deepEqual(MCP.opencodeMcpBlock(inputs({ nodeCommand: '' })), {});
  const missingScript = MCP.opencodeMcpBlock(inputs({ wantsMail: true, wantsGit: true, scripts: { mail: '', integrations: '/app/resources/md-integrations-mcp.cjs', git: '/app/resources/md-git-mcp.cjs', whatsapp: '' } }));
  assert.deepEqual(Object.keys(missingScript), ['md-git']);
  const emptyId = MCP.opencodeMcpBlock(inputs({ mcpIntegrationIds: ['', 'notion'] }));
  assert.deepEqual(Object.keys(emptyId), ['md-mcp-notion']);
});

test('opencode.json carries the mcp block only when the agent has servers', () => {
  // Value: protects=the generated config names exactly the allowlisted servers, and no `mcp` key when there are none; fails_when=the block is dropped or an empty key appears; why_new=Phase 9; seam=pure
  const mcp = MCP.opencodeMcpBlock(inputs({ wantsMail: true, mcpIntegrationIds: ['notion'] }));
  const withMcp = CFG.buildOpencodeConfig({ agentId: 'kelly', role: 'sales', prompt: 'P', mcp });
  assert.deepEqual(withMcp.mcp, mcp);
  assert.equal(withMcp.model, 'local/qwen4-opencode');
  const without = CFG.buildOpencodeConfig({ agentId: 'kelly', role: 'sales', prompt: 'P' });
  assert.equal('mcp' in without, false, 'no mcp key for an agent with no servers');
  const empty = CFG.buildOpencodeConfig({ agentId: 'kelly', role: 'sales', prompt: 'P', mcp: {} });
  assert.equal('mcp' in empty, false, 'an empty block is omitted too');
});

test('mergeOpencodeMcp rewrites only the mcp key of a generated config', () => {
  // Value: protects=the spawn-time merge (after the broker grant) keeps the rest of opencode.json; fails_when=another key is lost or the merge writes over a missing/corrupt file; why_new=Phase 9; seam=fs temp dir
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'oc9-mcp-'));
  try {
    CFG.generateOpencodeAgentFiles(dir, { agentId: 'pam', role: 'support', prompt: 'P' });
    const before = JSON.parse(fs.readFileSync(path.join(dir, 'opencode.json'), 'utf8'));
    assert.equal('mcp' in before, false);
    const block = MCP.opencodeMcpBlock(inputs({ wantsMail: true }));
    assert.equal(CFG.mergeOpencodeMcp(dir, block), true);
    const after = JSON.parse(fs.readFileSync(path.join(dir, 'opencode.json'), 'utf8'));
    assert.deepEqual(after.mcp, block);
    assert.equal(after.model, before.model);
    assert.deepEqual(after._hive, before._hive);
    assert.deepEqual(after.agent, before.agent);
    assert.equal(CFG.mergeOpencodeMcp(dir, {}), true, 'an empty block removes the key');
    assert.equal('mcp' in JSON.parse(fs.readFileSync(path.join(dir, 'opencode.json'), 'utf8')), false);
    assert.equal(CFG.mergeOpencodeMcp(path.join(dir, 'no-such-agent'), block), false);
    fs.writeFileSync(path.join(dir, 'opencode.json'), '{not json');
    assert.equal(CFG.mergeOpencodeMcp(dir, block), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Research is the only OpenCode agent with webfetch/websearch allowed', () => {
  // Value: protects=the Phase 4 permission map still gates the web on OpenCode; fails_when=a non-Research member gains web tools, or Research loses them; why_new=Phase 9 (Research gating); seam=pure
  const research = CFG.buildOpencodeConfig({ agentId: 'research', role: 'research', prompt: 'P', isResearch: true });
  assert.deepEqual(research.agent.research.permission, {
    edit: 'allow', bash: 'allow', read: 'allow', glob: 'allow', grep: 'allow',
    webfetch: 'allow', websearch: 'allow'
  });
  const member = CFG.buildOpencodeConfig({ agentId: 'kelly', role: 'sales', prompt: 'P' });
  assert.equal(member.agent.sales.permission.webfetch, 'deny');
  assert.equal(member.agent.sales.permission.websearch, 'deny');
});

test('the Claude connector list is not an input to the OpenCode MCP block', () => {
  // Value: protects=Claude-account connectors (HubSpot, Drive, Gmail, QuickBooks) can never be re-hosted as OpenCode MCP entries — the app holds no credential for them; fails_when=the builder starts reading the connector list; why_new=Phase 9 allowlist decision; seam=source
  const src = read('src/main/opencodeMcp.ts');
  // From claudeConnectors it takes only the four server NAME constants —
  // never the list, the switches or the grants.
  assert.match(src, /import \{\n  APP_MCP_SERVER,\n  GIT_MCP_SERVER,\n  INTEGRATIONS_MCP_SERVER,\n  WHATSAPP_MCP_SERVER\n\} from '\.\.\/shared\/claudeConnectors';/);
  assert.doesNotMatch(src, /usableConnectors|spawnConnectorPlan|ConnectorConfig|connectorGranted|connectorOn|claudeConnectors\?\.list/);
  assert.match(src, /never|NEVER/, 'the decision is written in the module, not just in evidence');
  assert.doesNotMatch(read('src/shared/claudeConnectors.ts'), /opencode/i, 'the Claude connector path is untouched by Phase 9');
  assert.doesNotMatch(read('src/renderer/src/components/ClaudeConnectorsSettings.tsx'), /opencode/i, 'the Claude connector settings are untouched by Phase 9');
});

test('the spawn flow grants the token and merges the block for OpenCode only', () => {
  // Value: protects=the OpenCode spawn writes its MCP servers into opencode.json after ensureAgent, with the same capability predicates as Claude's --mcp-config; fails_when=the merge moves, the grant is skipped, or the Claude branch changes shape; why_new=Phase 9; seam=source
  const main = read('src/main/index.ts');
  assert.match(main, /if \(provider === 'opencode' && opts\.hive\?\.\id && opts\.hive\.role !== 'worker' && integrationBroker\.running\(\)\) \{/);
  assert.match(main, /const token = integrationBroker\.grant\(opts\.id, \[\], agentId\);[\s\S]*?opencodeMcpBlock\(\{[\s\S]*?brokerUrl: integrationBroker\.url\(\),[\s\S]*?brokerToken: token,/);
  assert.match(main, /mergeOpencodeMcp\(join\(root, 'agents', agentId\), block\)/);
  assert.match(main, /if \(claudeProvider && opts\.hive\?\.\id && opts\.hive\.role !== 'worker' && integrationBroker\.running\(\)\) \{/, 'the Claude branch is unchanged');
  assert.match(read('src/main/opencodeConfig.ts'), /export function mergeOpencodeMcp\(dir: string, block: OpencodeMcpBlock\): boolean/);
});

test('OpenCode members count as fenced in on the Research & privacy screen', () => {
  // Value: protects=an OpenCode member is not listed as keeping its own web tools, because opencode.json denies them; fails_when=the screen still names OpenCode members as uncovered; why_new=Phase 9 (Research gating); seam=source
  assert.equal(P.isOpenCodeProvider('opencode'), true);
  assert.equal(P.isOpenCodeProvider('claude'), false);
  assert.equal(P.isOpenCodeProvider(undefined), false);
  const ui = read('src/renderer/src/components/ResearchPrivacySettings.tsx');
  assert.match(ui, /import \{ isClaudeProvider, isOpenCodeProvider \} from '@shared\/agentProvider';/);
  assert.match(ui, /!isClaudeProvider\(a\.provider \?\? 'claude'\) && !isOpenCodeProvider\(a\.provider \?\? 'claude'\)/);
  const en = JSON.parse(read('src/renderer/src/i18n/locales/en.json'));
  assert.match(en.research.otherEnginesTip, /Claude and OpenCode agents only/);
});

test('the trust layer has no engine branch: it filters Research on any engine', () => {
  // Value: protects=Research on OpenCode still passes the trust layer before anything reaches the team; fails_when=the layer starts branching on the engine; why_new=Phase 9 (Research gating); seam=source
  assert.doesNotMatch(read('src/main/trustLayer.ts'), /provider|isClaude|isOpenCode|opencode/i);
  assert.match(read('src/main/index.ts'), /Always Claude, whatever engine the office runs on/, 'the layer’s judge runs on Claude even for an OpenCode office');
});
