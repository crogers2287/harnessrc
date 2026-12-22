import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { HerdrClient } from '../../../packages/herdr/src/index.ts';
import { answerStartupMenu } from './startup-menu.ts';

/**
 * Claude Code asks before a claude.ai login continues a conversation that another login (often an
 * API key) started. The cursor starts on "Exit Claude Code"; "Copy to <account> and continue"
 * forks the conversation under a new ID. Returns the option the cursor is on.
 */
export function isClaudeAccountSwitch(visible: string): 'exit' | 'copy' | undefined {
  const screen = visible.replace(/\s/g, '').toLowerCase();
  if (
    !screen.includes('thissessionbelongstoanotheraccount') ||
    !screen.includes('exitclaudecode') ||
    !screen.includes('copyto') ||
    !screen.includes('andcontinue') ||
    !screen.includes('entertoconfirm')
  )
    return undefined;
  const on = (option: string) => ['❯', '›'].some((glyph) => screen.includes(glyph + option));
  const exit = on('exitclaudecode'),
    copy = on('copyto');
  if (exit === copy) return undefined;
  return exit ? 'exit' : 'copy';
}

/** Only for a resume the person asked for under a chosen profile; never for other prompts. */
export async function acceptClaudeAccountSwitch(
  client: HerdrClient,
  pane: string,
  terminal: string,
  name: string,
) {
  const owned = (a: any) =>
    a?.terminal_id === terminal && a?.name === name && a?.agent === 'claude';
  return answerStartupMenu(
    async () => {
      const { agent } = await client.request('agent.get', { target: pane });
      if (!owned(agent)) return undefined;
      const { read } = await client.request('pane.read', { pane_id: pane, source: 'visible' });
      const cursor = isClaudeAccountSwitch(read?.text ?? '');
      if (!cursor) return undefined;
      const fresh = await client.request('agent.get', { target: pane });
      if (!owned(fresh.agent)) return undefined;
      return cursor === 'exit' ? 'other' : 'wanted';
    },
    (key) => client.request('agent.send_keys', { target: pane, keys: [key] }),
  );
}

/**
 * The copy gets a new conversation ID without a SessionStart hook, so Herdr keeps the old one.
 * Claude records the live ID in ~/.claude/sessions/<pid>.json with the old ID in formerNames;
 * report it to Herdr exactly as the Herdr Claude hook does. Returns the new ID once reported.
 */
export async function reportClaudeCopy(
  client: HerdrClient,
  pane: string,
  terminal: string,
  from: string,
  cwd: string,
  home = os.homedir(),
) {
  const { process_info: p } = await client.request('pane.process_info', { pane_id: pane });
  const pid = p?.foreground_process_group_id;
  if (!pid || pid === p.shell_pid) return undefined;
  let live: any;
  try {
    live = JSON.parse(
      await fs.readFile(path.join(home, '.claude/sessions', `${pid}.json`), 'utf8'),
    );
  } catch {
    return undefined;
  }
  const id = live?.sessionId;
  if (
    live?.pid !== pid ||
    live?.cwd !== cwd ||
    typeof id !== 'string' ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id) ||
    id === from ||
    !Array.isArray(live.formerNames) ||
    !live.formerNames.some((n: any) => n?.sessionId === from)
  )
    return undefined;
  const { agent } = await client.request('agent.get', { target: pane });
  if (agent?.terminal_id !== terminal || agent?.agent !== 'claude') return undefined;
  if (agent.agent_session?.value === id) return id;
  await client.request('pane.report_agent_session', {
    pane_id: pane,
    source: 'herdr:claude',
    agent: 'claude',
    seq: Date.now() * 1_000_000,
    agent_session_id: id,
    agent_session_path: path.join(
      home,
      '.claude/projects',
      cwd.replace(/[^a-zA-Z0-9]/g, '-'),
      `${id}.jsonl`,
    ),
  });
  return id;
}
