import type { HerdrClient } from '../../../packages/herdr/src/index.ts';
import { answerStartupMenu } from './startup-menu.ts';

/**
 * Only the selected project's bootstrap prompt, after an authorized launch/restart. Returns the
 * option the cursor is on: Claude Code has shipped this menu with the cursor on "No, exit"
 * (older) and on "Yes, I trust this folder" (2.1.345, lowercase "enter to confirm").
 */
export function isClaudeFolderTrust(
  visible: string,
  recent: string,
  cwd: string,
): 'no' | 'yes' | undefined {
  const compact = (value: string) => value.replace(/\s/g, '').toLowerCase();
  const screen = compact(visible),
    history = compact(recent);
  if (
    !screen.includes('no,exit') ||
    !screen.includes('yes,itrustthisfold') ||
    !screen.includes('entertoconfirm') ||
    !history.includes(`accessingworkspace:${compact(cwd)}`) ||
    !history.includes('isthisaprojectyoucreatedoroneyoutrust?')
  )
    return undefined;
  const on = (option: string) => ['❯', '›'].some((glyph) => screen.includes(glyph + option));
  if (on('no,exit')) return on('yes,itrust') ? undefined : 'no';
  return on('yes,itrust') ? 'yes' : undefined;
}
export async function acceptClaudeResumeTrust(
  client: HerdrClient,
  pane: string,
  terminal: string,
  name: string,
  cwd: string,
) {
  // Herdr owns input delivery; no shell commands or arbitrary approvals are generated.
  return answerStartupMenu(
    async () => {
      const cursor = await ownedTrustMenu(client, pane, terminal, name, cwd);
      return cursor && (cursor === 'yes' ? 'wanted' : 'other');
    },
    (key) => client.request('agent.send_keys', { target: pane, keys: [key] }),
  );
}
async function ownedTrustMenu(
  client: HerdrClient,
  pane: string,
  terminal: string,
  name: string,
  cwd: string,
) {
  const { agent } = await client.request('agent.get', { target: pane });
  if (
    agent.terminal_id !== terminal ||
    agent.name !== name ||
    agent.agent !== 'claude' ||
    (agent.foreground_cwd ?? agent.cwd) !== cwd ||
    agent.agent_session
  )
    return undefined;
  const { process_info: owner } = await client.request('pane.process_info', { pane_id: pane });
  if (!owner.foreground_process_group_id || owner.foreground_process_group_id === owner.shell_pid)
    return undefined;
  const { read: visible } = await client.request('pane.read', { pane_id: pane, source: 'visible' });
  const { read: recent } = await client.request('pane.read', {
    pane_id: pane,
    source: 'recent_unwrapped',
    lines: 150,
  });
  const cursor = isClaudeFolderTrust(visible.text, recent.text, cwd);
  if (!cursor) return undefined;
  const fresh = await client.request('agent.get', { target: pane });
  if (
    fresh.agent.terminal_id !== terminal ||
    fresh.agent.name !== name ||
    fresh.agent.agent_session
  )
    return undefined;
  const { process_info: current } = await client.request('pane.process_info', { pane_id: pane });
  if (
    current.shell_pid !== owner.shell_pid ||
    current.foreground_process_group_id !== owner.foreground_process_group_id
  )
    return undefined;
  return cursor;
}
