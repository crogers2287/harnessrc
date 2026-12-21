/**
 * What each harness lets Relay change while a session runs, written out by hand so the app can
 * say exactly what is possible and why, instead of only "not exposed".
 *
 * live    — changed in the running session (still subject to the session's own state).
 * restart — needs Restart with new settings (the conversation resumes where the harness allows).
 * none    — the harness has no such setting.
 */
export type ControlSupport = 'live' | 'restart' | 'none';
export type HarnessControl = { support: ControlSupport; how: string };
export type HarnessControls = {
  name: string;
  model: HarnessControl;
  thinking: HarnessControl;
  permissions: HarnessControl;
  mode: HarnessControl;
};

const restart = (what: string): HarnessControl => ({
  support: 'restart',
  how: `This harness cannot change ${what} while it runs. Use Restart with new settings.`,
});

export const HARNESS_CONTROLS: Record<string, HarnessControls> = {
  claude: {
    name: 'Claude Code',
    model: {
      support: 'live',
      how: 'Types /model into the idle CLI. A CFRproxy launch pins its model, so a model change there resumes the conversation in a new process.',
    },
    thinking: {
      support: 'live',
      how: 'Types /effort (low, medium, high, xhigh, max) into the idle CLI.',
    },
    permissions: {
      support: 'live',
      how: 'Cycles Shift+Tab to the chosen mode: Manual, Accept edits, Plan, Auto, or Bypass permissions when the launch allows it. Plan mode is one of these modes.',
    },
    mode: { support: 'none', how: 'Plan mode is in Permissions for Claude Code.' },
  },
  codex: {
    name: 'Codex',
    model: { support: 'live', how: 'Sets the thread model through the Codex app server.' },
    thinking: { support: 'live', how: 'Sets the reasoning effort the model lists.' },
    permissions: {
      support: 'live',
      how: 'Switches the Codex permission profile through the app server.',
    },
    mode: { support: 'live', how: 'Switches between Default and Plan collaboration modes.' },
  },
  pi: {
    name: 'Pi / Agampo',
    model: { support: 'live', how: 'Types /model <provider>/<id> into the idle CLI.' },
    thinking: { support: 'live', how: 'Types /thinking <level> for models that reason.' },
    permissions: {
      support: 'none',
      how: 'Pi has no permission or approval system: tools run without asking.',
    },
    mode: { support: 'none', how: 'Pi has no agent modes.' },
  },
  dsh: {
    name: 'DSH',
    model: { support: 'live', how: 'Sets the agent model through the DSH server.' },
    thinking: { support: 'live', how: 'Sets the reasoning effort the model lists.' },
    permissions: { support: 'live', how: 'Applies a DSH permission preset (/permission).' },
    mode: { support: 'none', how: 'DSH has no separate agent mode.' },
  },
  zcode: {
    name: 'Zcode',
    model: { support: 'live', how: 'Sets the session model through the Zcode server.' },
    thinking: { support: 'live', how: 'Sets the thought level the model lists.' },
    permissions: {
      support: 'none',
      how: 'Zcode asks before each action; answer those prompts in Relay. It has no switchable permission mode.',
    },
    mode: { support: 'none', how: 'Zcode has no agent modes.' },
  },
  omp: {
    name: 'OMP',
    model: restart('the model'),
    thinking: restart('thinking'),
    permissions: restart('permissions'),
    mode: { support: 'none', how: 'OMP has no agent modes.' },
  },
  opencode: {
    name: 'opencode',
    model: restart('the model'),
    thinking: restart('thinking'),
    permissions: restart('permissions'),
    mode: { support: 'none', how: 'Not mapped for opencode.' },
  },
  hermes: {
    name: 'Hermes',
    model: restart('the model'),
    thinking: restart('thinking'),
    permissions: restart('permissions'),
    mode: { support: 'none', how: 'Not mapped for Hermes.' },
  },
};

/** Why a control is unavailable for this harness, phrased for the person tapping it. */
export function controlReason(
  harness: string,
  control: 'model' | 'thinking' | 'permissions' | 'mode',
) {
  const entry = HARNESS_CONTROLS[harness]?.[control];
  if (!entry) return undefined;
  if (entry.support === 'live')
    return `${HARNESS_CONTROLS[harness].name} supports this live, but this session is not connected for it yet (it may still be starting, or was not launched by Relay).`;
  return entry.how;
}
