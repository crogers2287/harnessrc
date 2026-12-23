import { readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { LaunchProfile } from './launch.ts';
import { CLAUDE_MODES } from './claude-permissions.ts';

/** What "Use host default" means for one launch. Read-only: Relay reports it, never changes it. */
export type DefaultPermission = {
  name: string;
  description: string;
  source: 'profile' | 'project' | 'host' | 'agent';
};

async function text(file: string) {
  try {
    return await readFile(file, 'utf8');
  } catch {
    return undefined;
  }
}
const flag = (args: string[], ...names: string[]) => {
  for (let i = args.length - 1; i >= 0; i--) {
    if (names.includes(args[i])) return args[i + 1];
    const joined = names.find((n) => args[i].startsWith(n + '='));
    if (joined) return args[i].slice(joined.length + 1);
  }
  return undefined;
};

async function claudeDefault(p: LaunchProfile, cwd: string | undefined, home: string) {
  const describe = (
    mode: string,
    source: DefaultPermission['source'],
  ): DefaultPermission | undefined => {
    const known = CLAUDE_MODES.find((m) => m.value === (mode === 'default' ? 'manual' : mode));
    return known && { name: known.name, description: known.description, source };
  };
  if (p.args.includes('--dangerously-skip-permissions'))
    return describe('bypassPermissions', 'profile');
  const launched = flag(p.args, '--permission-mode');
  if (launched) return describe(launched, 'profile');
  // Extra settings files can change the mode in ways Relay does not evaluate.
  if (p.args.some((a) => a.startsWith('--settings') || a.startsWith('--setting-sources')))
    return undefined;
  const files: [string, DefaultPermission['source']][] = [
    ...(cwd
      ? ([
          [path.join(cwd, '.claude/settings.local.json'), 'project'],
          [path.join(cwd, '.claude/settings.json'), 'project'],
        ] as [string, DefaultPermission['source']][])
      : []),
    [path.join(home, '.claude/settings.json'), 'host'],
  ];
  for (const [file, source] of files) {
    const body = await text(file);
    if (body === undefined) continue;
    try {
      const mode = JSON.parse(body)?.permissions?.defaultMode;
      if (typeof mode !== 'string') continue;
      // Claude Code can ignore these when a project asks for them, so do not claim they apply.
      if (source === 'project' && ['auto', 'bypassPermissions'].includes(mode)) return undefined;
      return describe(mode, source);
    } catch {
      return undefined;
    }
  }
  return describe('manual', 'agent');
}

/** Top-level keys only: values inside a [table] belong to a named profile or project. */
function codexKeys(body: string) {
  const top = body.split(/^\s*\[/m)[0];
  const read = (key: string) =>
    top.match(new RegExp(`^\\s*${key}\\s*=\\s*["']([^"']+)["']`, 'm'))?.[1];
  return {
    approval: read('approval_policy'),
    sandbox: read('sandbox_mode'),
    // A selected profile, or a structured policy, decides these somewhere this does not read.
    opaque: /^\s*(profile|default_permissions)\s*=|^\s*approval_policy\s*=\s*\{/m.test(top),
  };
}

async function codexDefault(p: LaunchProfile, cwd: string | undefined, home: string) {
  if (p.args.some((a) => ['-c', '--config', '-p', '--profile', '--full-auto'].includes(a)))
    return undefined;
  const bypass = p.args.includes('--dangerously-bypass-approvals-and-sandbox');
  const host = codexKeys((await text(path.join(home, '.codex/config.toml'))) ?? '');
  const project = cwd
    ? codexKeys((await text(path.join(cwd, '.codex/config.toml'))) ?? '')
    : undefined;
  if (host.opaque) return undefined;
  // Codex applies project settings only in trusted folders, which Relay cannot confirm here.
  if (project && (project.opaque || project.approval || project.sandbox)) return undefined;
  const argSandbox = bypass ? 'danger-full-access' : flag(p.args, '--sandbox', '-s');
  const argApproval = bypass ? 'never' : flag(p.args, '--ask-for-approval', '-a');
  const sandbox = argSandbox ?? host.sandbox;
  const approval = argApproval ?? host.approval;
  if (!sandbox || !approval) return undefined;
  const access: Record<string, string> = {
    'read-only': 'Read only',
    'workspace-write': 'Workspace write',
    'danger-full-access': 'Full access',
  };
  const asks: Record<string, string> = {
    never: 'never asks before running commands',
    'on-request': 'asks when it needs more access',
    untrusted: 'asks before commands it does not trust',
    'on-failure': 'asks when a sandboxed command fails',
  };
  if (!access[sandbox] || !asks[approval]) return undefined;
  return {
    name: access[sandbox],
    description: `${access[sandbox]}; ${asks[approval]}.`,
    source: argSandbox || argApproval ? ('profile' as const) : ('host' as const),
  };
}

/** Undefined when the effective policy cannot be read with certainty; callers must say so. */
export async function defaultPermission(
  p: LaunchProfile,
  cwd?: string,
  home = os.homedir(),
): Promise<DefaultPermission | undefined> {
  if (p.environment.CLAUDE_CONFIG_DIR || p.environment.CODEX_HOME || p.environment.HOME)
    return undefined;
  if (p.harness === 'claude') return claudeDefault(p, cwd, home);
  if (p.harness === 'codex') return codexDefault(p, cwd, home);
  return undefined;
}
