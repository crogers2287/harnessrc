import { CodexRefusal, CodexTimeout } from '../../../packages/adapters/src/codex-daemon.ts';
import { HerdrError } from '../../../packages/herdr/src/index.ts';

/** An error whose message Relay wrote itself, so it can be shown to the user. */
export class SafeError extends Error {}

/** Why a launch or restart stopped, without echoing native errors that can contain command environments. */
export function failureDetail(error: unknown): string {
  if (error instanceof SafeError || error instanceof CodexTimeout) return error.message;
  // Codex explains refusals ("Cannot change this thread's model provider…"); mask anything key-shaped.
  if (error instanceof CodexRefusal)
    return error.message
      .replace(/\b(?:Bearer\s+\S+|sk-\S+|[A-Za-z0-9_+/=]{32,})/g, '[hidden]')
      .slice(0, 240);
  if (error instanceof HerdrError) return `Herdr ${error.code}`;
  return error instanceof Error ? error.name : 'error';
}
