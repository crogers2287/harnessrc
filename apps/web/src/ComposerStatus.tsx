import { useEffect, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { ModelCatalog, PermissionSettings, SessionView } from '@harnessrc/protocol';
import { api } from '@harnessrc/client-sdk';
import { Check, X } from 'lucide-react';
import { anchoredStyle, pointerMenu, useBackToClose } from './Popover.tsx';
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
  const [panel, setPanelState] = useState('');
  // Desktop: a small menu next to the clicked control. Phones keep the bottom sheet.
  const [at, setAt] = useState<DOMRect | null>(null);
  const setPanel = (next: string, anchor?: HTMLElement) => {
    setAt(next && anchor && pointerMenu() ? anchor.getBoundingClientRect() : null);
    setPanelState(next);
  };
  useBackToClose(() => setPanelState(''), !!panel);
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
      onClick={(e) => setPanel('usage', e.currentTarget)}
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
      onClick={(e) => setPanel('model', e.currentTarget)}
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
      onClick={(e) => setPanel('thinking', e.currentTarget)}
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
      onClick={(e) => setPanel('permissions', e.currentTarget)}
      aria-label="Quick permission settings"
    >
      {permissions.data?.currentName || permissions.data?.current || 'Permissions'}
    </button>
  );
  const modeButton = mode.data?.supported ? (
    <button
      type="button"
      className="wb-context-button"
      onClick={(e) => setPanel('mode', e.currentTarget)}
      aria-label="Quick agent mode"
    >
      Mode: {mode.data.currentName || mode.data.current}
    </button>
  ) : null;
  const dialogNode = (
    <>
      <dialog
        ref={dialog}
        className={`native-settings-dialog${at ? ' as-popover' : ''}${panel === 'model' || panel === 'thinking' ? ' is-list' : ''}`}
        aria-label="Native session settings"
        style={at ? anchoredStyle(at, 300) : undefined}
        onCancel={(e) => {
          e.preventDefault();
          setPanel('');
        }}
        onClick={(e) => {
          if (e.target === dialog.current) setPanel('');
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
                <ModelMenu
                  session={session}
                  catalog={models.data}
                  kind={panel === 'thinking' ? 'thinking' : 'model'}
                  close={() => setPanel('')}
                />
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

/** One click picks a model or a thinking level and applies it. */
export function ModelMenu({
  session,
  catalog,
  kind,
  close,
}: {
  session: SessionView;
  catalog: ModelCatalog;
  kind: 'model' | 'thinking';
  close: () => void;
}) {
  const query = useQueryClient();
  const current = catalog.current ?? catalog.default;
  const currentModel = catalog.groups
    .find((g) => g.id === current.provider)
    ?.models.find((m) => m.id === current.model);
  const [picked, setPicked] = useState('');
  const change = useMutation({
    mutationFn: async (choice: { provider: string; model: string; reasoningEffort?: string }) => {
      // A pinned model (cfrproxy) changes by resuming the conversation in a new process.
      if (!catalog.restartProfile || choice.model === current.model)
        return api(`/api/sessions/${session.id}/model`, {
          method: 'POST',
          headers: { 'X-RC-Generation': session.generation },
          body: JSON.stringify(choice),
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
      close();
    },
  });
  const disabled = change.isPending || !session.connected || !session.capabilities.changeModel;
  const item = (key: string, label: string, checked: boolean, pick: () => void) => (
    <button
      key={key}
      type="button"
      role="menuitemradio"
      aria-checked={checked}
      className="menu-item"
      disabled={disabled}
      onClick={() => {
        if (checked) return close();
        setPicked(key);
        pick();
      }}
    >
      <span>{change.isPending && picked === key ? `${label}…` : label}</span>
      {checked && <Check size={15} aria-hidden="true" />}
    </button>
  );
  const efforts = currentModel?.reasoningEfforts ?? [];
  return (
    <div
      className="menu-list"
      role="menu"
      aria-label={kind === 'thinking' ? 'Thinking level' : 'Model'}
    >
      {kind === 'thinking' ? (
        efforts.length ? (
          efforts.map((e) =>
            item(e, e, e === current.reasoningEffort, () =>
              change.mutate({
                provider: current.provider,
                model: current.model,
                reasoningEffort: e,
              }),
            ),
          )
        ) : (
          <p className="menu-note">This model does not expose thinking levels.</p>
        )
      ) : (
        <>
          {catalog.groups.map((g) => (
            <div key={g.id} role="group" aria-label={g.name}>
              {catalog.groups.length > 1 && <p className="menu-heading">{g.name}</p>}
              {g.models.map((m) =>
                item(
                  `${g.id}/${m.id}`,
                  m.name,
                  g.id === current.provider && m.id === current.model,
                  () => change.mutate({ provider: g.id, model: m.id }),
                ),
              )}
            </div>
          ))}
          {catalog.restartProfile && (
            <p className="menu-note">
              {change.isPending
                ? 'Restarting on the new model and resuming this conversation…'
                : 'Switching restarts Claude Code and resumes this conversation (about 10 s).'}
            </p>
          )}
        </>
      )}
      {change.error && (
        <p className="menu-note" role="alert">
          {change.error.message}
        </p>
      )}
    </div>
  );
}
