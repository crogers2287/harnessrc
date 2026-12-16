import { useEffect, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { ModelCatalog, PermissionSettings, SessionView } from '@harnessrc/protocol';
import { api } from '@harnessrc/client-sdk';
import { X } from 'lucide-react';
import { SessionPermissions } from './SessionPermissions.tsx';
import { ProviderSwap } from './ProviderSwap.tsx';

type Usage = {
  supported: boolean;
  input?: number;
  output?: number;
  total?: number;
  contextUsed?: number;
  contextWindow?: number;
  updatedAt?: string;
  reason?: string;
  partial?: boolean;
};
const number = (n?: number) =>
  n === undefined
    ? 'Not reported'
    : Intl.NumberFormat(undefined, { notation: 'compact', maximumFractionDigits: 1 }).format(n);
/** Native session settings, split so the Workbench composer can place each control like the prototype. */
export function useComposerStatus(session: SessionView) {
  const query = useQueryClient();
  const [panel, setPanel] = useState('');
  const dialog = useRef<HTMLDialogElement>(null);
  const models = useQuery<ModelCatalog>({
    queryKey: ['session-models', session.id],
    queryFn: () => api(`/api/sessions/${session.id}/models`),
    enabled: session.connected && session.capabilities.changeModel,
    refetchInterval: 60000,
    retry: false,
  });
  const permissions = useQuery<PermissionSettings>({
    queryKey: ['permissions', session.id],
    queryFn: () => api(`/api/sessions/${session.id}/permissions`),
    enabled: session.connected,
    refetchInterval: 60000,
    retry: false,
  });
  const mode = useQuery<PermissionSettings>({
    queryKey: ['mode', session.id],
    queryFn: () => api(`/api/sessions/${session.id}/mode`),
    enabled: session.connected,
    refetchInterval: 60000,
    retry: false,
  });
  const usage = useQuery<Usage>({
    queryKey: ['usage', session.id],
    queryFn: () => api(`/api/sessions/${session.id}/usage`),
    enabled: session.connected,
    refetchInterval: 10000,
    retry: false,
  });
  useEffect(() => {
    if (!panel) {
      dialog.current?.close();
      return;
    }
    const previous = document.activeElement as HTMLElement | null;
    dialog.current?.showModal();
    return () => previous?.focus({ preventScroll: true });
  }, [panel]);
  const current = models.data?.current ?? models.data?.default;
  const selected = models.data?.groups
    .find((g) => g.id === current?.provider)
    ?.models.find((m) => m.id === current?.model);
  const fraction =
    usage.data?.supported && usage.data.contextUsed && usage.data.contextWindow
      ? Math.min(1, usage.data.contextUsed / usage.data.contextWindow)
      : 0;
  const usageButton = (
    <button
      type="button"
      className="wb-context-usage"
      onClick={() => setPanel('usage')}
      aria-label="Token usage"
    >
      <span className="wb-contextbar" aria-hidden="true">
        <i style={{ width: `${Math.round(fraction * 100)}%` }} />
      </span>
      <span>
        {usage.data?.supported
          ? `${number(usage.data.contextUsed ?? usage.data.total)}${usage.data.contextWindow ? ` / ${number(usage.data.contextWindow)}` : ''} tokens`
          : 'Tokens'}
      </span>
    </button>
  );
  const modelButton = (
    <button
      type="button"
      className="wb-composer-select"
      onClick={() => setPanel('model')}
      aria-label="Quick model settings"
      title={current?.model || session.model}
    >
      <span>{current?.model || session.model || 'Model'}</span>
    </button>
  );
  const thinkingButton = (
    <button
      type="button"
      className="wb-composer-select"
      onClick={() => setPanel('thinking')}
      aria-label="Quick thinking settings"
    >
      <span>
        {current?.reasoningEffort
          ? `Think: ${current.reasoningEffort}`
          : selected?.reasoningEfforts?.length
            ? 'Think: Default'
            : 'Think'}
      </span>
    </button>
  );
  const permissionsButton = (
    <button
      type="button"
      className="wb-context-button"
      onClick={() => setPanel('permissions')}
      aria-label="Quick permission settings"
    >
      {permissions.data?.currentName || permissions.data?.current || 'Permissions'}
    </button>
  );
  const modeButton = mode.data?.supported ? (
    <button
      type="button"
      className="wb-context-button"
      onClick={() => setPanel('mode')}
      aria-label="Quick agent mode"
    >
      Mode: {mode.data.currentName || mode.data.current}
    </button>
  ) : null;
  const dialogNode = (
    <>
      <dialog
        ref={dialog}
        className="native-settings-dialog"
        aria-label="Native session settings"
        onCancel={(e) => {
          e.preventDefault();
          setPanel('');
        }}
      >
        {panel && (
          <>
            <header className="helper-heading">
              <h2>
                {panel === 'usage'
                  ? 'Token usage'
                  : panel === 'thinking'
                    ? 'Thinking level'
                    : panel === 'model'
                      ? 'Model'
                      : panel === 'mode'
                        ? 'Agent mode'
                        : 'Permissions'}
              </h2>
              <button
                aria-label="Close session settings"
                onClick={() => {
                  setPanel('');
                  void query.invalidateQueries({ queryKey: [panel, session.id] });
                }}
              >
                <X size={22} />
              </button>
            </header>
            <div className="native-settings-body">
              {panel === 'usage' ? (
                usage.data?.supported ? (
                  <>
                    <dl>
                      <dt>Current context</dt>
                      <dd>
                        {number(usage.data.contextUsed)} tokens
                        {usage.data.contextWindow ? ` of ${number(usage.data.contextWindow)}` : ''}
                      </dd>
                      <dt>Session input</dt>
                      <dd>{number(usage.data.input)} tokens</dd>
                      <dt>Session output</dt>
                      <dd>{number(usage.data.output)} tokens</dd>
                      <dt>Session total</dt>
                      <dd>
                        {number(usage.data.total)} tokens
                        {usage.data.partial ? ' (retained history)' : ''}
                      </dd>
                    </dl>
                    <p>
                      Native reported counters. Context use and accumulated session use are
                      different measurements.
                    </p>
                  </>
                ) : (
                  <p>
                    {usage.data?.reason ||
                      usage.error?.message ||
                      'Waiting for native usage counters.'}
                  </p>
                )
              ) : panel === 'permissions' || panel === 'mode' ? (
                <SessionPermissions sessionId={session.id} kind={panel} />
              ) : models.data ? (
                <ModelControls session={session} catalog={models.data} />
              ) : models.isFetching ? (
                <p role="status">Loading native settings…</p>
              ) : (
                <>
                  <p>
                    {models.error?.message ||
                      'This harness does not expose live model or thinking changes.'}
                  </p>
                  {panel === 'model' && (
                    <ProviderSwap session={session} close={() => setPanel('')} />
                  )}
                </>
              )}
            </div>
          </>
        )}
      </dialog>
    </>
  );
  return {
    usage: usageButton,
    model: modelButton,
    thinking: thinkingButton,
    permissions: permissionsButton,
    mode: modeButton,
    dialog: dialogNode,
  };
}

export function ModelControls({
  session,
  catalog,
}: {
  session: SessionView;
  catalog: ModelCatalog;
}) {
  const query = useQueryClient();
  const current = catalog.current ?? catalog.default;
  const [value, setValue] = useState(
    JSON.stringify({ provider: current.provider, model: current.model }),
  );
  const [effort, setEffort] = useState(current.reasoningEffort ?? '');
  const choice = JSON.parse(value) as { provider: string; model: string };
  const model = catalog.groups
    .find((g) => g.id === choice.provider)
    ?.models.find((m) => m.id === choice.model);
  // A pinned model (cfrproxy) changes by resuming the conversation in a new process.
  const resume = !!catalog.restartProfile && choice.model !== current.model;
  const change = useMutation({
    mutationFn: async () => {
      if (!resume)
        return api(`/api/sessions/${session.id}/model`, {
          method: 'POST',
          headers: { 'X-RC-Generation': session.generation },
          body: JSON.stringify({ ...choice, ...(effort ? { reasoningEffort: effort } : {}) }),
        });
      let receipt = await api<{ requestId: string; status: string; diagnostic?: string }>(
        `/api/sessions/${session.id}/provider-swap`,
        {
          method: 'POST',
          body: JSON.stringify({
            requestId: crypto.randomUUID(),
            generation: session.generation,
            profileId: catalog.restartProfile,
            model: choice.model,
            confirm: true,
          }),
        },
      );
      for (let i = 0; receipt.status === 'restarting' && i < 60; i++) {
        await new Promise((r) => setTimeout(r, 2000));
        receipt = await api(`/api/sessions/${session.id}/provider-swap/${receipt.requestId}`);
      }
      if (receipt.status !== 'started')
        throw new Error(
          receipt.diagnostic ?? 'The switch is unconfirmed. Check the Agent pane before retrying.',
        );
      return receipt;
    },
    onSuccess: async () => {
      await query.invalidateQueries({ queryKey: ['session-models', session.id] });
      await query.invalidateQueries({ queryKey: ['sessions'] });
    },
  });
  return (
    <form
      className="quick-model-form"
      onSubmit={(e) => {
        e.preventDefault();
        change.mutate();
      }}
    >
      <p>
        {catalog.reason ||
          'Applies to the next model request. A running request keeps its current settings.'}
      </p>
      <label>
        Model
        <select
          aria-label="Native model"
          value={value}
          disabled={change.isPending}
          onChange={(e) => {
            setValue(e.target.value);
            const chosen = JSON.parse(e.target.value);
            const next = catalog.groups
              .find((g) => g.id === chosen.provider)
              ?.models.find((m) => m.id === chosen.model);
            setEffort(next?.defaultReasoningEffort ?? '');
            change.reset();
          }}
        >
          {!catalog.groups.some(
            (g) => g.id === current.provider && g.models.some((m) => m.id === current.model),
          ) && (
            <option value={JSON.stringify({ provider: current.provider, model: current.model })}>
              {current.model}
            </option>
          )}
          {catalog.groups.map((g) => (
            <optgroup label={g.name} key={g.id}>
              {g.models.map((m) => (
                <option key={m.id} value={JSON.stringify({ provider: g.id, model: m.id })}>
                  {m.name}
                </option>
              ))}
            </optgroup>
          ))}
        </select>
      </label>
      {model?.reasoningEfforts?.length ? (
        <label>
          Thinking level
          <select
            aria-label="Thinking level"
            value={effort}
            onChange={(e) => {
              setEffort(e.target.value);
              change.reset();
            }}
            disabled={change.isPending || resume}
          >
            <option value="">Harness default</option>
            {model.reasoningEfforts.map((e) => (
              <option key={e} value={e}>
                {e}
              </option>
            ))}
          </select>
        </label>
      ) : (
        <p>This model does not expose selectable thinking levels.</p>
      )}
      <button
        className="primary"
        disabled={change.isPending || !session.connected || !session.capabilities.changeModel}
      >
        {change.isPending
          ? resume
            ? 'Switching…'
            : 'Applying…'
          : resume
            ? 'Switch model'
            : 'Apply model settings'}
      </button>
      {resume && !change.isPending && (
        <p className="helper">
          Claude Code restarts on {choice.model} and resumes this conversation (about 10 seconds).
          Set the thinking level again afterwards.
        </p>
      )}
      {change.isSuccess && (
        <p role="status">{resume ? 'Model switched.' : 'Native model settings saved.'}</p>
      )}
      {change.error && <p role="alert">{change.error.message}</p>}
    </form>
  );
}
