import { lstat, open, readFile } from 'node:fs/promises';
import path from 'node:path';

/**
 * Claude Code agent teams that run each teammate as its own `claude` process (tmux / Herdr panes)
 * write every teammate line with `teamName` and `agentName`. The team's config maps the team to
 * its lead's native session id; the default team name is `session-<first 8 chars of that id>`.
 */
export type TeamMarker = { team: string; agent: string };

const TEAM = /^[\w.-]{1,120}$/;
const AGENT = /^[\w.-]{1,80}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const HEAD = 65536;
// A transcript's team marker never changes once written, so positive results are kept for good.
const markers = new Map<string, TeamMarker | null>();

/** The team marker near the top of a teammate transcript. Regular files only, first 64 KiB. */
export async function teamMarker(file: string): Promise<TeamMarker | undefined> {
  const cached = markers.get(file);
  if (cached !== undefined) return cached ?? undefined;
  const info = await lstat(file).catch(() => undefined);
  if (!info?.isFile()) return undefined;
  const h = await open(file, 'r');
  let text: string;
  let bytesRead: number;
  try {
    const buffer = Buffer.alloc(HEAD);
    ({ bytesRead } = await h.read(buffer, 0, HEAD, 0));
    text = buffer.subarray(0, bytesRead).toString('utf8');
  } finally {
    await h.close();
  }
  const lines = text.split('\n');
  let found: TeamMarker | null = null;
  for (const line of lines.slice(0, 200)) {
    if (!line.includes('"teamName"')) continue;
    try {
      const r = JSON.parse(line);
      if (
        typeof r.teamName === 'string' &&
        typeof r.agentName === 'string' &&
        TEAM.test(r.teamName) &&
        AGENT.test(r.agentName) &&
        r.agentName !== 'team-lead'
      ) {
        found = { team: r.teamName, agent: r.agentName };
        break;
      }
    } catch {
      /* a partial last line */
    }
  }
  // A brand-new transcript may not have reached its marker yet: only remember a miss once the
  // head of the file is complete enough that the marker would have been in it.
  if (found || bytesRead === HEAD || lines.length > 40) {
    if (markers.size >= 20000) markers.clear();
    markers.set(file, found);
  }
  return found ?? undefined;
}

/** The lead's native session id recorded in `~/.claude/teams/<team>/config.json`, if it still exists. */
export async function teamLeadFromConfig(
  projectsRoot: string,
  team: string,
): Promise<string | undefined> {
  if (!TEAM.test(team) || team.startsWith('.')) return undefined;
  const file = path.join(path.dirname(projectsRoot), 'teams', team, 'config.json');
  const info = await lstat(file).catch(() => undefined);
  if (!info?.isFile() || info.size > 1024 * 1024) return undefined;
  try {
    const id = JSON.parse(await readFile(file, 'utf8')).leadSessionId;
    return typeof id === 'string' && UUID.test(id) ? id : undefined;
  } catch {
    return undefined;
  }
}

/** Whether `team` is led by the Claude session `leadId`. The team config wins when present. */
export async function teamLedBy(projectsRoot: string, team: string, leadId: string) {
  const configured = await teamLeadFromConfig(projectsRoot, team);
  if (configured) return configured === leadId;
  return /^[0-9a-f]{8}/.test(leadId) && team === `session-${leadId.slice(0, 8)}`;
}

/** Claude Code's project folder name for a working directory. */
export function claudeProjectDir(projectsRoot: string, cwd: string) {
  return path.join(projectsRoot, cwd.replace(/[^a-zA-Z0-9]/g, '-'));
}
