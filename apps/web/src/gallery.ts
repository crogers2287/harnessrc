import { mediaKind, nativeFiles, type SourceEvent } from '@harnessrc/protocol';

export type GalleryEntry =
  | {
      key: string;
      kind: 'native';
      sessionId: string;
      eventId: string;
      index: number;
      name: string;
      title: string;
    }
  | {
      kind: 'attachment';
      key: string;
      sessionId: string;
      attachmentId: string;
      name: string;
      title: string;
      mime: string;
    }
  /** Workbench Files-tab images. Never produced by `conversationImages`; callers open them
   * through the fallback path so the viewer stays a one-item gallery. */
  | {
      kind: 'workspace';
      key: string;
      sessionId: string;
      relative: string;
      context: string;
      name: string;
      title: string;
    };

/** Structural event shape the gallery needs. `kind` is widened to string so callers (and the
 * acceptance test) can pass loosely-typed events; real `Event`s are assignable to this. */
export type GalleryEvent = {
  id: string;
  sessionId: string;
  sequence: number;
  kind: string;
  data: Record<string, unknown>;
};

const imageMimes = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);

/** Every image a conversation can show, in transcript order, with the keys the viewer and
 * thumbnail queries already use. Native indices stay compatible with the media route. */
export function conversationImages(events: GalleryEvent[]): GalleryEntry[] {
  const seenEvents = new Set<string>();
  const seenKeys = new Set<string>();
  const images: GalleryEntry[] = [];
  const ordered = [...events].sort((a, b) => a.sequence - b.sequence);
  for (const event of ordered) {
    if (seenEvents.has(event.id)) continue;
    seenEvents.add(event.id);
    const add = (entry: GalleryEntry) => {
      if (seenKeys.has(entry.key)) return;
      seenKeys.add(entry.key);
      images.push(entry);
    };
    const attachments = Array.isArray(event.data.attachments)
      ? (event.data.attachments as { id?: unknown; name?: unknown; mime?: unknown }[])
      : [];
    for (const attachment of attachments) {
      if (
        typeof attachment.id !== 'string' ||
        typeof attachment.name !== 'string' ||
        typeof attachment.mime !== 'string' ||
        !imageMimes.has(attachment.mime)
      )
        continue;
      add({
        key: `attachment:${attachment.id}`,
        kind: 'attachment',
        sessionId: event.sessionId,
        attachmentId: attachment.id,
        name: attachment.name,
        title: attachment.name,
        mime: attachment.mime,
      });
    }
    const files = nativeFiles(event as unknown as Pick<SourceEvent, 'kind' | 'data'>);
    const seenPaths = new Set<string>();
    files.forEach((file, index) => {
      if (mediaKind(file.path) !== 'image' || seenPaths.has(file.path)) return;
      seenPaths.add(file.path);
      const name = file.path.split('/').pop() || file.path;
      add({
        key: `native:${event.id}:${index}`,
        kind: 'native',
        sessionId: event.sessionId,
        eventId: event.id,
        index,
        name,
        title: file.description || name,
      });
    });
  }
  return images;
}