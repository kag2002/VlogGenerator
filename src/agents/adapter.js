import { execFileSync, spawnSync } from 'node:child_process';
import { VLOG_DIR } from '../utils/paths.js';

function findBinary(name) {
  try {
    const out = execFileSync('which', [name], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    return out || null;
  } catch {
    return null;
  }
}

export const AGENT_PROVIDER_ORDER = ['claude', 'codex', 'gemini', 'agy'];

export function detectAgentProvider(preferred = process.env.VLOG_AGENT_PROVIDER) {
  const pref = String(preferred || '').trim();
  const order = !pref || pref === 'auto' ? AGENT_PROVIDER_ORDER : [pref];
  for (const name of order) {
    const bin = findBinary(name);
    if (bin) return { name, bin };
  }
  return null;
}

export function listAgentProviders() {
  return AGENT_PROVIDER_ORDER.map((name) => {
    const bin = findBinary(name);
    return { name, installed: Boolean(bin), bin };
  });
}

/**
 * Provider-specific invocation layer. Each CLI retains its own flags,
 * read-only sandbox rules, session resume semantics, and JSON event parser.
 */
export function buildProviderCommand(provider, { prompt, readOnly = false, cwd = VLOG_DIR, sessionId = null } = {}) {
  if (provider.name === 'claude') {
    const args = ['-p', prompt, '--output-format', 'json'];
    if (readOnly) {
      args.push('--permission-mode', 'plan', '--allowedTools', 'Read,Glob,Grep');
    }
    if (sessionId) args.push('--resume', sessionId);
    return { bin: provider.bin, args, cwd };
  }

  if (provider.name === 'codex') {
    const args = ['exec', '--json', '--cd', cwd];
    if (readOnly) {
      args.push('--sandbox', 'read-only');
    } else {
      args.push('--sandbox', 'workspace-write');
    }
    args.push(prompt);
    return { bin: provider.bin, args, cwd };
  }

  if (provider.name === 'gemini') {
    const args = ['-p', prompt];
    return { bin: provider.bin, args, cwd };
  }

  if (provider.name === 'agy') {
    const args = ['run', '--format', 'json'];
    if (readOnly) args.push('--read-only');
    if (sessionId) args.push('--session', sessionId);
    args.push(prompt);
    return { bin: provider.bin, args, cwd };
  }

  throw new Error(`Provider agent không được hỗ trợ: ${provider.name}`);
}

export function parseProviderOutput(providerName, stdout) {
  const lines = String(stdout || '').split('\n').filter(Boolean);
  let text = '';
  let model = null;
  let tokens = null;

  if (providerName === 'claude') {
    try {
      const obj = JSON.parse(stdout);
      text = obj.result || obj.text || '';
      model = obj.model || null;
      if (obj.usage) {
        tokens = {
          input: obj.usage.input_tokens || 0,
          output: obj.usage.output_tokens || 0,
          total: (obj.usage.input_tokens || 0) + (obj.usage.output_tokens || 0),
        };
      }
      return { text, model, tokens };
    } catch {
      return { text: stdout, model: null, tokens: null };
    }
  }

  if (providerName === 'codex') {
    const chunks = [];
    for (const line of lines) {
      try {
        const ev = JSON.parse(line);
        if (ev.model && !model) model = ev.model;
        if (ev.type === 'item.completed' && ev.item?.type === 'agent_message' && ev.item?.text) {
          chunks.push(ev.item.text);
        } else if (ev.type === 'message' && typeof ev.text === 'string') {
          chunks.push(ev.text);
        }
        if (ev.usage) {
          tokens = {
            input: ev.usage.input_tokens || 0,
            output: ev.usage.output_tokens || 0,
            total: (ev.usage.input_tokens || 0) + (ev.usage.output_tokens || 0),
          };
        }
      } catch {
        // non-JSON line
      }
    }
    return { text: chunks.join('\n') || stdout, model, tokens };
  }

  return { text: stdout, model: null, tokens: null };
}

export async function invokeAgentStage({ projectId, stage, prompt, readOnly = false, cwd = VLOG_DIR, autoInvoke = false }) {
  const provider = autoInvoke ? detectAgentProvider() : null;
  if (!provider) {
    console.log(`\n=== Prompt cho stage "${stage}" (project: ${projectId}${readOnly ? ', READ-ONLY' : ''}) ===`);
    console.log(prompt);
    console.log('=== Hết prompt ===\n');
    return { mode: 'manual', provider: null, text: '', model: null, tokens: null };
  }

  const cmd = buildProviderCommand(provider, { prompt, readOnly, cwd });
  const res = spawnSync(cmd.bin, cmd.args, { cwd: cmd.cwd, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 });
  if (res.status !== 0) {
    throw new Error(`Agent CLI (${provider.name}) lỗi exit=${res.status}: ${res.stderr || res.stdout}`);
  }
  const parsed = parseProviderOutput(provider.name, res.stdout);
  return { mode: 'cli', provider: provider.name, ...parsed };
}
