import { useEffect, useState } from 'react';
import { api } from '@harnessrc/client-sdk';
import { z } from 'zod';
import { SentAttachment } from './attachments.tsx';
import type { Event } from '@harnessrc/protocol';
import { hasNativeEcho, type Outgoing } from './delivery.ts';
export function useOutgoing(sessionId: string, events: Event[]) {
  const [items, setItems] = useState<Outgoing[]>(() => {
    try {
      return z
        .array(
          z.object({
            key: z.string(),
            nativeRequestId: z.string().optional(),
            delivery: z.literal('next-step').optional(),
            prompt: z.string(),
            attachments: z
              .array(z.object({ id: z.string(), name: z.string(), mime: z.string() }))
              .optional(),
            started: z.iso.datetime(),
            state: z.enum(['sending', 'confirmed', 'uncertain']),
          }),
        )
        .parse(
          JSON.parse(
            localStorage.getItem(`relay-outgoing:${sessionId}`) ??
              sessionStorage.getItem(`relay-outgoing:${sessionId}`) ??
              '[]',
          ),
        )
        .map((x: Outgoing) => ({ ...x, state: x.state === 'sending' ? 'uncertain' : x.state }));
    } catch {
      return [];
    }
  });
  useEffect(() => {
    // Reconcile durable receipts even when no transcript echo arrives. GET only:
    // a lost response must never trigger another native message.
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const pending = items.filter(
      (item) => item.state !== 'sending' && z.uuid().safeParse(item.key).success,
    );
    if (!pending.length) return;
    async function reconcile() {
      await Promise.all(
        pending.map(async (item) => {
          try {
            const result = await api(`/api/sessions/${sessionId}/message-receipts/${item.key}`);
            // Gateway acceptance only means DSH accepted the prompt. Keep the
            // optimistic chat bubble until the native transcript contains it.
            if (!cancelled && result.nativeSeen === true) {
              setItems((old) => old.filter((x) => x.key !== item.key));
            } else if (!cancelled && result.lost === true && item.state !== 'uncertain') {
              // The hook took the steer but never confirmed it reached the agent.
              setItems((old) =>
                old.map((x) => (x.key === item.key ? { ...x, state: 'uncertain' } : x)),
              );
            } else if (!cancelled && result.confirmed === true && item.state === 'uncertain') {
              // A recovered acknowledgement settles delivery, while the single bubble
              // remains visible until its native conversation echo arrives.
              setItems((old) =>
                old.map((x) => (x.key === item.key ? { ...x, state: 'confirmed' } : x)),
              );
            }
          } catch {
            // Keep uncertain content and retry only the read after reconnect.
          }
        }),
      );
      if (!cancelled) timer = setTimeout(() => void reconcile(), 5000);
    }
    void reconcile();
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [items, sessionId]);
  useEffect(() => {
    try {
      localStorage.setItem(`relay-outgoing:${sessionId}`, JSON.stringify(items));
      sessionStorage.removeItem(`relay-outgoing:${sessionId}`);
    } catch {
      /* optional browser storage */
    }
  }, [items, sessionId]);
  useEffect(() => {
    setItems((old) => {
      const remaining = old.filter((item) => !hasNativeEcho(item, events));
      return remaining.length === old.length ? old : remaining;
    });
  }, [events, items]);
  return {
    items: items.filter((item) => !hasNativeEcho(item, events)),
    begin: (key: string, prompt: string, attachments: Outgoing['attachments'] = []) => {
      const next: Outgoing[] = [
        ...items.filter((x) => x.key !== key),
        { key, prompt, attachments, started: new Date().toISOString(), state: 'sending' },
      ];
      try {
        localStorage.setItem(`relay-outgoing:${sessionId}`, JSON.stringify(next));
      } catch {
        return false;
      }
      setItems(next);
      return true;
    },
    finish: (
      key: string,
      state: Outgoing['state'],
      nativeRequestId?: string,
      delivery?: Outgoing['delivery'],
    ) =>
      setItems((old) =>
        old.map((x) => (x.key === key ? { ...x, state, nativeRequestId, delivery } : x)),
      ),
    retry: async (item: Outgoing) => {
      setItems((old) => old.map((x) => (x.key === item.key ? { ...x, state: 'sending' } : x)));
      try {
        const result = await api(`/api/sessions/${sessionId}/messages`, {
          method: 'POST',
          body: JSON.stringify({
            idempotencyKey: item.key,
            prompt: item.prompt,
            attachments: (item.attachments ?? []).map((f) => f.id),
          }),
        });
        setItems((old) =>
          old.map((x) =>
            x.key === item.key ? { ...x, state: 'confirmed', nativeRequestId: result.task?.id } : x,
          ),
        );
      } catch {
        setItems((old) => old.map((x) => (x.key === item.key ? { ...x, state: 'uncertain' } : x)));
      }
    },
    dismiss: (key: string) => setItems((old) => old.filter((x) => x.key !== key)),
  };
}
export function OutgoingMessages({
  items,
  sessionId,
  restore,
  dismiss,
  retry,
}: {
  items: Outgoing[];
  sessionId: string;
  restore: (text: string) => void;
  dismiss: (key: string) => void;
  retry: (item: Outgoing) => Promise<void>;
}) {
  return (
    <>
      {items.map((item) => (
        <article className="message user-message outgoing-message" key={item.key}>
          <div className="message-author">You</div>
          <div className="message-content">
            <p style={{ whiteSpace: 'pre-wrap' }}>{item.prompt}</p>
          </div>
          {!!item.attachments?.length && (
            <div className="sent-attachments">
              {item.attachments.map((file) => (
                <SentAttachment key={file.id} sessionId={sessionId} file={file} />
              ))}
            </div>
          )}
          <div className="message-actions" role="status">
            {item.state === 'sending'
              ? 'Sending…'
              : item.state === 'confirmed'
                ? item.delivery === 'next-step'
                  ? 'Delivered · applies at the next supported step'
                  : 'Delivered · waiting for agent response'
                : item.delivery === 'next-step'
                  ? 'This steer may not have reached the agent. Restore it to send again, or dismiss it.'
                  : 'Delivery not confirmed. Check the conversation before sending again.'}
            {item.state === 'uncertain' && (
              <>
                {item.delivery !== 'next-step' && (
                  <button type="button" onClick={() => void retry(item)}>
                    Retry safely
                  </button>
                )}
                <button type="button" onClick={() => restore(item.prompt)}>
                  Restore draft
                </button>
                <button type="button" onClick={() => dismiss(item.key)}>
                  Dismiss
                </button>
              </>
            )}
          </div>
          {item.state === 'confirmed' && (
            <div className="message-actions">
              <button type="button" onClick={() => dismiss(item.key)}>
                Dismiss
              </button>
            </div>
          )}
        </article>
      ))}
    </>
  );
}
