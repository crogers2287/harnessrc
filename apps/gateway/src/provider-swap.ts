import { startHarness, harnessReady } from './start-harness.ts';
import { z } from 'zod';
import { setTimeout as sleep } from 'node:timers/promises';
import type { Runtime } from './runtime.ts';
import type { Session } from '@harnessrc/protocol';
import type { Launcher } from './launch.ts';
import { failureDetail, SafeError } from './failure-detail.ts';
import { idleDescendants, resumeCodexProvider } from './codex-provider-resume.ts';
import { CodexDaemon } from '../../../packages/adapters/src/codex-daemon.ts';
import { acceptClaudeResumeTrust } from './claude-resume-trust.ts';
import { holdReadablePane } from './readable-pane.ts';
import { acceptClaudeAccountSwitch, reportClaudeCopy } from './claude-account-switch.ts';

export const swapInput = z
  .object({
    requestId: z.uuid(),
    generation: z.string().min(1),
    profileId: z.string().min(1),
    model: z.string().min(1).max(160),
    permission: z.string().optional(),
    confirm: z.literal(true),
  })
  .strict();
export type SwapReceipt = {
  requestId: string;
  sessionId: string;
  generation: string;
  /** superseded: not confirmed, and the conversation has since been open and healthy in another pane. */
  status: 'restarting' | 'started' | 'uncertain' | 'superseded';
  phase?: string;
  nativeArchive?: { threadId: string; descendants: string[] };
  profileId: string;
  model: string;
  paneId?: string;
  terminalId?: string;
  /** Claude copied the conversation to another account: the Relay session for the copy. */
  successorSessionId?: string;
  diagnostic?: string;
};
/**
 * The launch profile that started this exact native owner: the latest started provider swap
 * bound to its terminal, else the launch receipt for its terminal and native session.
 */
export function launchProfileId(store: Runtime['store'], s: Session): string | undefined {
  const swapRow = store.db
    .prepare(
      "SELECT receipt FROM provider_swaps WHERE (session_id=? OR json_extract(receipt,'$.successorSessionId')=?) AND json_extract(receipt,'$.terminalId')=? AND json_extract(receipt,'$.status')='started' ORDER BY created_at DESC LIMIT 1",
    )
    .get(s.id, s.id, s.terminalId);
  if (swapRow) return JSON.parse(String(swapRow.receipt)).profileId;
  const launchRow = store.db
    .prepare(
      "SELECT body FROM launches WHERE json_extract(receipt,'$.terminalId')=? AND json_extract(receipt,'$.nativeSessionId')=? AND json_extract(receipt,'$.status')='started' ORDER BY created_at DESC LIMIT 1",
    )
    .get(s.terminalId, s.nativeSessionId);
  return launchRow ? JSON.parse(String(launchRow.body)).profileId : undefined;
}
/** Profile, model and permissions this exact native owner was last started with, if Relay started it. */
export function launchSettings(
  store: Runtime['store'],
  s: Session,
): { profileId?: string; model?: string; permission?: string } {
  const swapRow = store.db
    .prepare(
      "SELECT fingerprint,receipt FROM provider_swaps WHERE (session_id=? OR json_extract(receipt,'$.successorSessionId')=?) AND json_extract(receipt,'$.terminalId')=? AND json_extract(receipt,'$.status')='started' ORDER BY created_at DESC LIMIT 1",
    )
    .get(s.id, s.id, s.terminalId);
  if (swapRow) {
    const { profileId, model } = JSON.parse(String(swapRow.receipt));
    return { profileId, model, permission: JSON.parse(String(swapRow.fingerprint)).permission };
  }
  const launchRow = store.db
    .prepare(
      "SELECT body FROM launches WHERE json_extract(receipt,'$.terminalId')=? AND json_extract(receipt,'$.status')='started' ORDER BY created_at DESC LIMIT 1",
    )
    .get(s.terminalId);
  if (!launchRow) return {};
  const { profileId, model, permission } = JSON.parse(String(launchRow.body));
  return { profileId, model: model || undefined, permission };
}
/** Phases that end before any replacement CLI is told to start. */
const CLOSED_BEFORE_START = new Set([
  'prepare',
  'close',
  'wait-exit',
  'verify-owner-exit',
  'resume',
]);
/** Herdr is the only lifecycle owner. A replacement never starts before the old owner exits. */
export class ProviderSwaps {
  constructor(
    private runtime: Runtime,
    private launcher: Launcher,
  ) {
    runtime.store.db
      .prepare(
        "UPDATE provider_swaps SET receipt=json_set(receipt,'$.status','uncertain','$.diagnostic','Gateway restarted during provider swap. Inspect the session before any recovery.') WHERE json_extract(receipt,'$.status')='restarting'",
      )
      .run();
  }
  receipt(id: string) {
    const row = this.runtime.store.db
      .prepare('SELECT receipt FROM provider_swaps WHERE id=?')
      .get(id);
    return row ? (JSON.parse(String(row.receipt)) as SwapReceipt) : undefined;
  }
  private inflight(id: string): SwapReceipt | undefined {
    const row = this.runtime.store.db
      .prepare(
        "SELECT receipt FROM provider_swaps WHERE session_id=? AND json_extract(receipt,'$.status') IN ('restarting','uncertain')",
      )
      .get(id);
    return row ? JSON.parse(String(row.receipt)) : undefined;
  }
  private conflict(receipt: SwapReceipt) {
    return Object.assign(
      new Error(
        `A previous provider restart is still unconfirmed. Check restart ${receipt.requestId} before starting another. No additional session was started.`,
      ),
      { statusCode: 409 },
    );
  }
  /**
   * An unconfirmed restart stops blocking new ones once it provably left nothing behind: the
   * conversation is open in exactly one pane, Relay is bound to it, and it is not the replacement.
   */
  private async release(id: string, receipt: SwapReceipt): Promise<boolean> {
    if (receipt.status !== 'uncertain') return false;
    const s = this.runtime.store.session(receipt.sessionId);
    const client = this.runtime.clients.get(s.hostId);
    if (!client || !s.connected || s.terminalId === receipt.terminalId) return false;
    const row = this.runtime.store.db
      .prepare('SELECT created_at FROM provider_swaps WHERE id=?')
      .get(id);
    // A CLI that was told to start could still appear late.
    if (
      !CLOSED_BEFORE_START.has(receipt.phase ?? '') &&
      Date.now() - Date.parse(String(row?.created_at)) < 120_000
    )
      return false;
    const { agents } = await client.snapshot();
    if (receipt.terminalId && agents.some((a) => a.terminal_id === receipt.terminalId))
      return false;
    const owners = agents.filter((a) => a.agent_session?.value === s.nativeSessionId);
    if (owners.length !== 1 || owners[0].terminal_id !== s.terminalId) return false;
    receipt.status = 'superseded';
    receipt.diagnostic =
      'This restart did not finish, but the conversation is open and connected. You can restart it again.';
    this.runtime.store.db
      .prepare(
        "UPDATE provider_swaps SET receipt=? WHERE id=? AND json_extract(receipt,'$.status')='uncertain'",
      )
      .run(JSON.stringify(receipt), id);
    return true;
  }
  async inspect(id: string) {
    const receipt = this.receipt(id);
    if (receipt && (await this.release(id, receipt).catch(() => false))) return receipt;
    if (
      !receipt ||
      receipt.status !== 'uncertain' ||
      !['confirm', 'bind'].includes(receipt.phase ?? '') ||
      !receipt.paneId ||
      !receipt.terminalId
    )
      return receipt;
    const s = this.runtime.store.session(receipt.sessionId);
    const client = this.runtime.clients.get(s.hostId)!;
    const name = `relay-swap-${id.replaceAll('-', '').slice(0, 20)}`;
    const { agent } = await client.request('agent.get', { target: receipt.paneId });
    if (
      agent.terminal_id !== receipt.terminalId ||
      agent.agent !== s.harness ||
      agent.agent_session?.value !== s.nativeSessionId
    )
      return receipt;
    let ready = agent.name === name && (await harnessReady(client, agent));
    // Herdr can lose its temporary managed name/readiness after reconnecting.
    // A replacement already bound by Relay can instead prove its exact live
    // process identity and native idle state. This never sends input or starts it.
    if (!ready && s.terminalId === receipt.terminalId && s.paneId === receipt.paneId) {
      try {
        await this.runtime.assertBinding(s);
        const state = await this.runtime.adapters.get(s.id)?.turnState?.(s);
        ready = ['idle', 'done'].includes(state ?? '');
      } catch {
        return receipt;
      }
    }
    if (!ready) return receipt;
    await this.runtime.refresh(s.hostId);
    if (this.runtime.store.session(s.id).terminalId !== receipt.terminalId) return receipt;
    const current = this.runtime.store.session(s.id);
    current.model = receipt.model;
    current.modelUpdatedAt = new Date().toISOString();
    this.runtime.store.saveSession(current);
    receipt.status = 'started';
    receipt.phase = 'bind';
    receipt.diagnostic = 'Conversation resumed. Queued work remains paused for review.';
    this.runtime.store.db
      .prepare(
        "UPDATE provider_swaps SET receipt=? WHERE id=? AND json_extract(receipt,'$.status')='uncertain'",
      )
      .run(JSON.stringify(receipt), id);
    return receipt;
  }
  async catalog(id: string) {
    const s = this.runtime.store.session(id);
    const supported =
      ['claude', 'codex'].includes(s.harness) &&
      s.nativeSessionKind === 'id' &&
      z.uuid().safeParse(s.nativeSessionId).success &&
      this.runtime.config.hosts.some((h) => h.id === s.hostId && h.localFiles);
    let profiles = supported
      ? (await this.launcher.catalog({ hostId: s.hostId, harness: s.harness })).filter(
          (p) => p.hostId === s.hostId && p.harness === s.harness,
        )
      : [];
    // Attribute only a receipt bound to this exact native owner. Never infer a
    // provider from a model name, project directory, or another session.
    const profileId = launchProfileId(this.runtime.store, s);
    let currentProvider: string | undefined;
    try {
      if (profileId) currentProvider = this.launcher.profile(profileId).provider;
    } catch {
      /* Removed launch profile */
    }
    // Codex refuses to reopen a conversation on another model provider, so only offer profiles that can.
    let codexOwner: string | undefined;
    if (supported && s.harness === 'codex') {
      codexOwner = await this.launcher.codexThreadProvider(s.hostId, s.nativeSessionId);
      if (codexOwner)
        profiles = profiles.filter(
          (p) => (this.launcher.profile(p.id).codexProvider ?? 'openai') === codexOwner,
        );
    }
    // Clients preselect the first profile and its default model: make that what the session runs now.
    const currentId = profileId ?? (codexOwner ? profiles[0]?.id : undefined);
    profiles = profiles
      .map((p) =>
        p.id === currentId &&
        s.model &&
        (p.allowCustomModel || p.models.some((m) => m.id === s.model))
          ? { ...p, defaultModel: s.model }
          : p,
      )
      .sort((a, b) => Number(b.id === currentId) - Number(a.id === currentId));
    return {
      currentProvider,
      supported: supported && profiles.length > 0,
      reason: !supported
        ? 'Exact Herdr-owned resume is currently available for local Claude Code and Codex sessions. Other harnesses can use supported live model controls.'
        : profiles.length
          ? undefined
          : codexOwner
            ? `Codex can only reopen this conversation on provider "${codexOwner}", and no launch profile uses it. Use "Continue in another harness" to move it.`
            : 'Configure a matching provider launch profile on this host.',
      generation: s.generation,
      cwd: s.cwd,
      nativeSessionId: s.nativeSessionId,
      profiles,
    };
  }
  async restart(id: string, input: unknown, deviceId: string): Promise<SwapReceipt> {
    const value = swapInput.parse(input),
      store = this.runtime.store;
    const fingerprint = JSON.stringify({ sessionId: id, ...value });
    const priorReceipt = () => {
      const prior = store.db
        .prepare('SELECT fingerprint,receipt FROM provider_swaps WHERE id=?')
        .get(value.requestId);
      if (!prior) return undefined;
      if (prior.fingerprint !== fingerprint)
        throw new Error('Restart request ID was used for different settings');
      return JSON.parse(String(prior.receipt)) as SwapReceipt;
    };
    const prior = priorReceipt();
    if (prior) return prior;
    const active = this.inflight(id);
    if (active) {
      // Reconcile late confirmation before claiming a distinct restart. An
      // unresolved operation still owns its lock; never delete it to retry.
      try {
        await this.inspect(active.requestId);
      } catch {
        /* Keep the lock. */
      }
      const unresolved = this.inflight(id);
      if (unresolved) throw this.conflict(unresolved);
    }
    const s = store.session(id);
    if (s.generation !== value.generation || !s.connected)
      throw new Error('Session owner changed or disconnected; refresh before restarting');
    // Refuse before anything closes: Codex cannot move a conversation to another model provider.
    if (s.harness === 'codex') {
      const owner = await this.launcher.codexThreadProvider(s.hostId, s.nativeSessionId);
      const wanted = this.launcher.profile(value.profileId);
      if (owner && owner !== (wanted.codexProvider ?? 'openai')) {
        const match = this.launcher.codexProfile(s.hostId, owner);
        throw Object.assign(
          new Error(
            `Codex cannot move this conversation to "${wanted.label}". ` +
              (match
                ? `Choose "${match.label}", or use "Continue in another harness".`
                : `It belongs to provider "${owner}". Use "Continue in another harness".`) +
              ' Nothing was closed.',
          ),
          { statusCode: 409 },
        );
      }
    }
    const catalog = await this.catalog(id);
    if (!catalog.supported || !catalog.profiles.some((p) => p.id === value.profileId))
      throw new Error(catalog.reason ?? 'Choose a provider for this harness and host');
    const profile = this.launcher.profile(value.profileId);
    const { resolved } = await this.launcher.directory(profile.id, s.cwd);
    if (resolved !== s.cwd)
      throw new Error('Session CWD is not canonical; refresh before restarting');
    if (
      !/^[a-zA-Z0-9][a-zA-Z0-9._:/@+-]*$/.test(value.model) ||
      (!profile.allowCustomModel &&
        !(await this.launcher.models(profile)).some((m) => m.id === value.model))
    )
      throw new Error('Choose an available model');
    const permissions = await this.launcher.permissionOptions(profile);
    if (permissions.length && !permissions.some((p) => p.id === value.permission))
      throw new Error('Choose permissions for the restarted session');
    if (value.permission && !permissions.some((p) => p.id === value.permission))
      throw new Error('Permission preset unavailable');
    const permission = profile.permissionPresets.find((p) => p.id === value.permission);
    const env = await this.launcher.launchEnvironment(profile, value.model);
    await this.runtime.assertBinding(s);
    const state = await this.runtime.adapters.get(id)?.turnState?.(s);
    if (
      !['idle', 'done'].includes(state ?? '') ||
      store
        .interactions(id)
        .some((i) => ['pending', 'responding', 'answered', 'uncertain'].includes(i.status))
    )
      throw new Error(
        'Finish or stop the current turn and resolve pending questions before swapping providers',
      );
    const daemonSocket = this.runtime.config.codexDaemons.find(
      (d) => d.hostId === s.hostId,
    )?.socket;
    if (s.harness === 'codex' && daemonSocket) {
      const native = new CodexDaemon(daemonSocket);
      try {
        const { thread } = await native.request('thread/read', {
          threadId: s.nativeSessionId,
          includeTurns: false,
        });
        if (thread.id !== s.nativeSessionId || !['idle', 'notLoaded'].includes(thread.status?.type))
          throw new Error('Native Codex is still working; finish or stop it first');
        const children = await idleDescendants(native, s.nativeSessionId);
        const observed = await this.runtime.clients.get(s.hostId)!.snapshot();
        if (
          observed.agents.some((a) => a.agent_session && children.includes(a.agent_session.value))
        )
          throw new Error(
            'A child conversation has another Herdr owner; close it before provider restart',
          );
      } finally {
        native.close();
      }
    }
    const processId = Number(s.processIdentity?.split(':')[1]);
    if (!Number.isSafeInteger(processId) || processId < 2)
      throw new Error('Exact old process identity is unavailable');
    const receipt: SwapReceipt = {
      requestId: value.requestId,
      sessionId: id,
      generation: s.generation,
      status: 'restarting',
      profileId: profile.id,
      model: value.model,
    };
    const save = () =>
      store.db
        .prepare('UPDATE provider_swaps SET receipt=? WHERE id=?')
        .run(JSON.stringify(receipt), value.requestId);
    // Re-check generation and claim atomically before the first lifecycle mutation.
    const raced = store.transaction(() => {
      // Validation above awaits native calls. Another HTTP request can claim
      // during those awaits, including a replay of this exact request UUID.
      const duplicate = priorReceipt();
      if (duplicate) return duplicate;
      const other = this.inflight(id);
      if (other) throw this.conflict(other);
      if (store.session(id).generation !== value.generation)
        throw new Error('Session owner changed');
      store.db
        .prepare('INSERT INTO provider_swaps VALUES(?,?,?,?,?)')
        .run(value.requestId, id, fingerprint, JSON.stringify(receipt), new Date().toISOString());
      this.runtime.queue.pause(id, true);
      store.db
        .prepare('INSERT OR IGNORE INTO session_preferences(session_id,name) VALUES(?,?)')
        .run(id, s.sessionName || s.project);
      store.audit(deviceId, 'session.provider-swap.requested', id, {
        requestId: value.requestId,
        profileId: profile.id,
        model: value.model,
        permission: value.permission,
      });
    });
    if (raced) return raced;
    let releasePane = () => {};
    try {
      const client = this.runtime.clients.get(s.hostId)!;
      receipt.phase = 'prepare';
      save();
      const tab = await client.request(
        'tab.create',
        {
          workspace_id: s.workspaceId,
          cwd: resolved,
          label: s.sessionName || s.project,
          focus: false,
          env,
        },
        15000,
      );
      receipt.paneId = z.string().parse(tab.root_pane?.pane_id);
      receipt.terminalId = z.string().parse(tab.root_pane?.terminal_id);
      save();
      await this.runtime.assertBinding(s);
      // Do not close an owner that started work while the replacement tab was prepared.
      const latest = await this.runtime.adapters.get(id)?.turnState?.(s);
      if (!['idle', 'done'].includes(latest ?? ''))
        throw new SafeError('Agent started another turn; restart was not performed');
      receipt.phase = 'close';
      save();
      await client.request('pane.close', { pane_id: s.paneId }, 15000);
      receipt.phase = 'wait-exit';
      save();
      for (let n = 0; ; n++) {
        let alive = true;
        try {
          process.kill(processId, 0);
        } catch (e) {
          if ((e as NodeJS.ErrnoException).code === 'ESRCH') alive = false;
          else throw e;
        }
        if (!alive) break;
        if (n >= 100)
          throw new SafeError('Old process exit was not confirmed; replacement was not started');
        await sleep(100);
      }
      receipt.phase = 'verify-owner-exit';
      save();
      const snapshot = await client.snapshot();
      if (
        snapshot.agents.some(
          (a) => a.terminal_id === s.terminalId || a.agent_session?.value === s.nativeSessionId,
        )
      )
        throw new SafeError(
          'An existing native session owner remains; replacement was not started',
        );
      const socket = this.runtime.config.codexDaemons.find((d) => d.hostId === s.hostId)?.socket;
      receipt.phase = 'resume';
      save();
      if (s.harness === 'codex' && socket) {
        const native = new CodexDaemon(socket);
        try {
          const result = await resumeCodexProvider(
            native,
            s.nativeSessionId,
            {
              cwd: resolved,
              model: value.model,
              modelProvider: profile.codexProvider ?? 'openai',
              config: await this.launcher.codexConfiguration(profile, value.model),
              excludeTurns: true,
              ...(permission?.sandbox ? { sandbox: permission.sandbox } : {}),
              ...(permission?.approvalPolicy ? { approvalPolicy: permission.approvalPolicy } : {}),
            },
            (descendants) => {
              receipt.nativeArchive = { threadId: s.nativeSessionId, descendants };
              save();
            },
          );
          if (
            result.thread?.id !== s.nativeSessionId ||
            result.model !== value.model ||
            result.modelProvider !== (profile.codexProvider ?? 'openai')
          )
            throw new SafeError('Native provider/model resume was not confirmed');
          const sandboxTypes = {
            'read-only': 'readOnly',
            'workspace-write': 'workspaceWrite',
            'danger-full-access': 'dangerFullAccess',
          };
          if (
            (permission?.sandbox && result.sandbox?.type !== sandboxTypes[permission.sandbox]) ||
            (permission?.approvalPolicy && result.approvalPolicy !== permission.approvalPolicy)
          )
            throw new SafeError('Native resume permissions were not confirmed');
        } finally {
          native.close();
        }
      }
      receipt.phase = 'start';
      save();
      const name = `relay-swap-${value.requestId.replaceAll('-', '').slice(0, 20)}`;
      const args = [
        ...(s.harness === 'claude'
          ? ['--resume', s.nativeSessionId]
          : ['resume', s.nativeSessionId, ...(socket ? ['--remote', `unix://${socket}`] : [])]),
        ...(s.harness === 'codex' && socket ? [] : profile.args),
        ...(s.harness === 'codex' && socket ? [] : (permission?.args ?? [])),
        ...(s.harness === 'codex' && socket ? [] : [profile.modelFlag, value.model]),
      ];
      // Exact busy rejection guarantees no CLI was started. No retry on ambiguous transport errors.
      for (let n = 0; ; n++) {
        const { pane } = await client.request('pane.get', { pane_id: receipt.paneId });
        if (pane?.terminal_id !== receipt.terminalId)
          throw new SafeError('Replacement pane owner changed');
        try {
          await startHarness(client, profile.provider, {
            name,
            kind: s.harness,
            pane_id: receipt.paneId,
            args,
            timeout_ms: 30000,
          });
          break;
        } catch (e) {
          if ((e as any).code !== 'agent_pane_busy' || n >= 20) throw e;
          await sleep(500);
        }
      }
      receipt.phase = 'confirm';
      save();
      if (s.harness === 'claude')
        releasePane = await holdReadablePane(client, receipt.paneId, receipt.terminalId);
      let acceptedTrust = false;
      let acceptedCopy = false;
      let copiedTo: string | undefined;
      for (let n = 0; ; n++) {
        const { agent } = await client.request('agent.get', { target: receipt.paneId });
        if (agent.terminal_id !== receipt.terminalId || agent.name !== name)
          throw new SafeError('Replacement owner changed');
        // The person chose this restart: answer Claude's account question with "copy and
        // continue", then follow the copy's new conversation ID.
        if (s.harness === 'claude' && agent.agent === 'claude') {
          if (!copiedTo) {
            if (await acceptClaudeAccountSwitch(client, receipt.paneId, receipt.terminalId, name))
              acceptedCopy = true;
            else if (acceptedCopy)
              copiedTo = await reportClaudeCopy(
                client,
                receipt.paneId,
                receipt.terminalId,
                s.nativeSessionId,
                resolved,
              );
          }
        }
        if (s.harness === 'claude')
          acceptedTrust =
            (await acceptClaudeResumeTrust(
              client,
              receipt.paneId,
              receipt.terminalId,
              name,
              resolved,
            )) || acceptedTrust;
        if (
          (!acceptedCopy || copiedTo) &&
          agent.agent_session?.value === (copiedTo ?? s.nativeSessionId) &&
          agent.agent === s.harness &&
          (await harnessReady(client, agent))
        )
          break;
        if (n >= 100) throw new SafeError('Exact resumed conversation was not confirmed');
        await sleep(250);
      }
      receipt.phase = 'bind';
      save();
      // A copy is a new native conversation, so Relay lists it as a new session in this pane.
      const bound = () =>
        copiedTo
          ? store
              .sessions()
              .find(
                (x) =>
                  x.hostId === s.hostId &&
                  x.harness === s.harness &&
                  x.nativeSessionId === copiedTo &&
                  x.terminalId === receipt.terminalId,
              )
          : store.session(id);
      for (let n = 0; n < 40; n++) {
        await this.runtime.refresh(s.hostId);
        if (bound()?.terminalId === receipt.terminalId) break;
        await sleep(250);
      }
      const current = bound();
      if (
        !current ||
        current.terminalId !== receipt.terminalId ||
        current.nativeSessionId !== (copiedTo ?? s.nativeSessionId)
      )
        throw new SafeError('Relay resume binding was not confirmed');
      if (copiedTo) receipt.successorSessionId = current.id;
      receipt.status = 'started';
      current.model = value.model;
      current.modelUpdatedAt = new Date().toISOString();
      store.saveSession(current);
      receipt.diagnostic = copiedTo
        ? 'Claude copied this conversation to the signed-in account; Relay now follows the copy. Queued work remains paused for review.'
        : 'Conversation resumed. Queued work remains paused for review.';
      save();
      store.audit(deviceId, 'session.provider-swap.completed', id, {
        requestId: value.requestId,
        profileId: profile.id,
        model: value.model,
      });
    } catch (error) {
      receipt.status = 'uncertain';
      const detail = failureDetail(error);
      const phase = receipt.phase ?? '';
      console.error(`provider restart ${value.requestId} stopped at ${phase}: ${detail}`);
      receipt.diagnostic =
        `Restart stopped at "${phase}": ${detail.replace(/\.?$/, '.')} ` +
        (phase === 'prepare'
          ? 'The session was not closed.'
          : ['verify-owner-exit', 'resume'].includes(phase)
            ? 'The conversation is saved. Tap Quick restart to reopen it.'
            : 'Check the session list before starting another.') +
        ' Queued work remains paused.';
      // Nothing was started in the replacement pane, so do not leave an empty shell behind.
      if (CLOSED_BEFORE_START.has(phase) && receipt.paneId)
        await this.runtime.clients
          .get(s.hostId)
          ?.request('pane.close', { pane_id: receipt.paneId }, 15000)
          .catch(() => undefined);
      save();
      store.audit(deviceId, 'session.provider-swap.uncertain', id, {
        requestId: value.requestId,
        phase: receipt.phase,
        detail,
      });
    } finally {
      releasePane();
    }
    return receipt;
  }
}
