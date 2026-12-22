import test from 'node:test';
import assert from 'node:assert/strict';
import {
  acceptClaudeResumeTrust,
  isClaudeFolderTrust,
} from '../../../apps/gateway/src/claude-resume-trust.ts';

const visible = '❯ No,\n exit\n Yes, I\n trust this fold\n Enter to con\nfirm · Esc to cancel';
const recent =
  'Accessing worksp\nace: /projects/\nexample\nQuick safety check: Is this a proje\nct you creat\ned or one you trust?';
test('Claude bootstrap matcher joins narrow terminal wrapping but rejects other folders and menus', () => {
  assert.ok(isClaudeFolderTrust(visible, recent, '/projects/example'));
  assert.ok(!isClaudeFolderTrust(visible, recent, '/projects/another'));
  assert.ok(!isClaudeFolderTrust('Allow Bash? Yes No', recent, '/projects/example'));
  assert.ok(!isClaudeFolderTrust(visible.replace('❯ No,', 'No,'), recent, '/projects/example'));
  assert.equal(isClaudeFolderTrust(visible, recent, '/projects/example'), 'no');
  // Claude Code 2.1.345: lowercase hint, cursor already on Yes.
  assert.equal(
    isClaudeFolderTrust(
      '  No, exit\n› Yes, I trust this folder\n\nenter to confirm · esc to cancel',
      recent,
      '/projects/example',
    ),
    'yes',
  );
});
// A live menu: Down moves the cursor, Enter on Yes closes it. `drop` keys are lost by the CLI.
function trustMenu(drop: number[] = [], changed = false) {
  const sent: string[] = [];
  let cursor = 'no',
    open = true,
    reads = 0;
  const client = {
    request: async (method: string, params: any) => {
      if (method === 'agent.get')
        return {
          agent: {
            terminal_id: 'term',
            name: 'owned',
            agent: 'claude',
            foreground_cwd: '/projects/example',
          },
        };
      if (method === 'pane.process_info')
        return {
          process_info: {
            shell_pid: 100,
            foreground_process_group_id: changed && reads ? 202 : 201,
          },
        };
      if (method === 'pane.read') {
        reads++;
        const [no, yes] = cursor === 'no' ? ['❯', ' '] : [' ', '❯'];
        const menu = open
          ? `${no} No, exit\n${yes} Yes, I trust this folder\nenter to confirm · esc to cancel`
          : '❯ ';
        return { read: { text: params.source === 'visible' ? menu : recent } };
      }
      if (method === 'agent.send_keys') {
        for (const key of params.keys) {
          sent.push(key);
          if (drop.includes(sent.length)) continue;
          if (key === 'down') cursor = cursor === 'no' ? 'yes' : 'no';
          else if (cursor === 'no') throw new Error('Exited Claude');
          else open = false;
        }
        return {};
      }
      throw new Error(method);
    },
  };
  return {
    sent,
    accept: () =>
      acceptClaudeResumeTrust(client as any, 'pane', 'term', 'owned', '/projects/example'),
  };
}
test('startup continuation requires the exact live Herdr owner and sends only fixed native keys', async () => {
  const other = trustMenu([], true);
  assert.equal(await other.accept(), false);
  assert.deepEqual(other.sent, []);
  const menu = trustMenu();
  assert.equal(await menu.accept(), true);
  assert.deepEqual(menu.sent, ['down', 'enter']);
});
test('a key Claude drops while starting is sent again, and Enter never lands on "No, exit"', async () => {
  const enterLost = trustMenu([2]);
  assert.equal(await enterLost.accept(), true);
  assert.deepEqual(enterLost.sent, ['down', 'enter', 'enter']);
  const downLost = trustMenu([1]);
  assert.equal(await downLost.accept(), true);
  assert.deepEqual(downLost.sent, ['down', 'down', 'enter']);
});
