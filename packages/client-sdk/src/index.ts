import type { SessionView, Event } from '@harnessrc/protocol';
export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}
let transportOrigin = '';
export function websocketUrl(path: string) {
  const url = new URL(path, transportOrigin || location.origin);
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
  return url.href;
}
export async function selectTransport() {
  try {
    const config = await fetch('/api/connection', { signal: AbortSignal.timeout(3000) }).then((r) =>
      r.json(),
    );
    if (!config.tailnetEndpoint) return;
    const origin = new URL(config.tailnetEndpoint).origin;
    const response = await fetch(origin + '/api/auth/me', {
      credentials: 'omit',
      signal: AbortSignal.timeout(4000),
    });
    if (response.ok) transportOrigin = origin;
  } catch {
    /* Outside the tailnet, the ordinary paired transport remains available. */
  }
}
export async function api<T = any>(url: string, init: RequestInit = {}): Promise<T> {
  const send = () =>
    fetch(transportOrigin + url, {
      ...init,
      signal: init.signal ?? AbortSignal.timeout(20000),
      credentials: transportOrigin ? 'omit' : 'same-origin',
      headers: {
        ...(init.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        'X-RC-Request': '1',
        ...init.headers,
      },
    });
  let response = await send();
  if (response.status === 401 && !['/api/auth/pair', '/api/auth/refresh'].includes(url)) {
    const refresh = await fetch(transportOrigin + '/api/auth/refresh', {
      method: 'POST',
      signal: AbortSignal.timeout(10000),
      credentials: transportOrigin ? 'omit' : 'same-origin',
      headers: { 'X-RC-Request': '1' },
    });
    if (refresh.ok) response = await send();
  }
  const body = await response.json();
  if (!response.ok) throw new ApiError(response.status, body.error ?? 'Request failed');
  return body as T;
}
export class Connection {
  socket?: WebSocket;
  stopped = false;
  private timer?: ReturnType<typeof setTimeout>;
  private watchdog?: ReturnType<typeof setInterval>;
  private attempt = 0;
  private lastMessage = 0;
  constructor(
    private update: (sessions: SessionView[]) => void,
    private state: (state: 'connected' | 'reconnecting') => void,
    private event?: (event: Event) => void,
  ) {}
  private offline = () => {
    this.state('reconnecting');
    this.socket?.close();
  };
  private online = () => this.restart();
  // Mobile sleep and idle proxies leave half-open sockets that never fire onclose.
  // The gateway pushes at least every 10s, so prolonged silence means a dead socket.
  private stale = () => Date.now() - this.lastMessage > 25000;
  private check = () => {
    if (this.socket && this.stale()) this.restart();
  };
  private visible = () => {
    if (document.visibilityState !== 'visible') return;
    if (this.socket?.readyState !== WebSocket.OPEN || Date.now() - this.lastMessage > 12000)
      this.restart();
  };
  /** Drop the current socket without waiting for a close handshake a dead link never completes. */
  private restart() {
    if (this.stopped) return;
    clearTimeout(this.timer);
    const old = this.socket;
    this.socket = undefined;
    if (old) {
      old.onopen = old.onmessage = old.onclose = null;
      old.close();
    }
    this.attempt = 0;
    this.connect();
  }
  start() {
    this.stopped = false;
    window.addEventListener('offline', this.offline);
    window.addEventListener('online', this.online);
    document.addEventListener('visibilitychange', this.visible);
    this.watchdog = setInterval(this.check, 5000);
    this.connect();
  }
  private connect() {
    if (this.stopped) return;
    this.state('reconnecting');
    if (!navigator.onLine) return;
    this.lastMessage = Date.now();
    this.socket = new WebSocket(
      transportOrigin
        ? transportOrigin.replace('https:', 'wss:') + '/ws'
        : `${location.protocol === 'https:' ? 'wss:' : 'ws:'}//${location.host}/ws`,
    );
    this.socket.onopen = () => {
      this.attempt = 0;
      this.lastMessage = Date.now();
      this.state('connected');
    };
    this.socket.onmessage = (e) => {
      this.lastMessage = Date.now();
      try {
        const message = JSON.parse(e.data);
        if (message.type === 'invalidate') this.update(message.sessions);
        if (message.type === 'event') this.event?.(message.event);
      } catch {
        this.socket?.close();
      }
    };
    this.socket.onclose = () => {
      if (this.stopped) return;
      this.state('reconnecting');
      this.timer = setTimeout(
        async () => {
          try {
            await api('/api/auth/refresh', { method: 'POST' });
          } catch {
            /* Query state reports expired authentication. */
          }
          this.connect();
        },
        Math.min(15000, 1000 * 2 ** this.attempt++) + Math.random() * 300,
      );
    };
  }
  stop() {
    this.stopped = true;
    window.removeEventListener('offline', this.offline);
    window.removeEventListener('online', this.online);
    document.removeEventListener('visibilitychange', this.visible);
    clearInterval(this.watchdog);
    clearTimeout(this.timer);
    this.socket?.close();
  }
}

/** Binary uploads with visible progress; the same authenticated transport as chat. */
export function uploadFile(
  sessionId: string,
  file: File,
  progress: (percent: number) => void,
): Promise<{
  attachment: { id: string; name: string; mime: string; size: number; createdAt: string };
}> {
  return new Promise((resolve, reject) => {
    const request = new XMLHttpRequest();
    request.open(
      'POST',
      `${transportOrigin}/api/sessions/${sessionId}/attachments?${new URLSearchParams({ name: file.name, mime: file.type || 'application/octet-stream' })}`,
    );
    request.withCredentials = !transportOrigin;
    request.setRequestHeader('Content-Type', 'application/octet-stream');
    request.setRequestHeader('X-RC-Request', '1');
    request.upload.onprogress = (event) => {
      if (event.lengthComputable) progress(Math.round((event.loaded / event.total) * 100));
    };
    request.timeout = 120000;
    request.onerror = request.ontimeout = () =>
      reject(new Error('Upload interrupted. Retry this file.'));
    request.onload = () => {
      try {
        const body = JSON.parse(request.responseText);
        if (request.status < 200 || request.status >= 300)
          reject(new ApiError(request.status, body.error ?? 'Upload failed'));
        else resolve(body);
      } catch {
        reject(new Error('Upload failed. Retry this file.'));
      }
    };
    request.send(file);
  });
}

export async function downloadAttachment(sessionId: string, fileId: string): Promise<Blob> {
  const url = `${transportOrigin}/api/sessions/${sessionId}/attachments/${fileId}`;
  const send = () => fetch(url, { credentials: transportOrigin ? 'omit' : 'same-origin' });
  let response = await send();
  if (response.status === 401) {
    await api('/api/auth/refresh', { method: 'POST' });
    response = await send();
  }
  if (!response.ok) throw new Error('Attachment download failed');
  return response.blob();
}

export async function downloadNativeFile(
  sessionId: string,
  eventId: string,
  index: number,
): Promise<Blob> {
  const url = `${transportOrigin}/api/sessions/${sessionId}/media/${eventId}/${index}`;
  const send = () =>
    fetch(url, {
      credentials: transportOrigin ? 'omit' : 'same-origin',
      signal: AbortSignal.timeout(35000),
    });
  let response = await send();
  if (response.status === 401) {
    await api('/api/auth/refresh', { method: 'POST' });
    response = await send();
  }
  if (!response.ok)
    throw new Error('File unavailable. Retry or ask the agent to publish it again.');
  return response.blob();
}

/** Read-only media URLs use the same authenticated ingress as the API. */
export function nativeMediaUrl(sessionId: string, eventId: string, index: number): string {
  return (
    transportOrigin +
    `/api/sessions/${encodeURIComponent(sessionId)}/media/${encodeURIComponent(eventId)}/${index}`
  );
}
export function attachmentUrl(sessionId: string, attachmentId: string): string {
  return (
    transportOrigin +
    `/api/sessions/${encodeURIComponent(sessionId)}/attachments/${encodeURIComponent(attachmentId)}`
  );
}
/** Read-only resource URL; callers validate the session-scoped media route. */
export function mediaResourceUrl(path: string): string {
  return transportOrigin + path;
}
export async function downloadResource(path: string): Promise<{ blob: Blob; name: string }> {
  if (
    !/^\/api\/(?:android\/apk|sessions\/[^/]+\/(?:attachments\/[a-fA-F0-9-]{36}|media\/[a-fA-F0-9-]{36}\/\d{1,2}))$/.test(
      path,
    )
  )
    throw new Error('Unsupported download route');
  const send = () =>
    fetch(transportOrigin + path, {
      credentials: transportOrigin ? 'omit' : 'same-origin',
      signal: AbortSignal.timeout(35000),
    });
  let response = await send();
  if (response.status === 401) {
    await api('/api/auth/refresh', { method: 'POST' });
    response = await send();
  }
  if (!response.ok) throw new Error('Download unavailable. Check your connection and retry.');
  const disposition = response.headers.get('content-disposition') || '';
  const encoded = /filename\*=UTF-8''([^;]+)/i.exec(disposition)?.[1];
  let name = path.endsWith('/apk') ? 'Relay.apk' : 'download';
  try {
    name = encoded
      ? decodeURIComponent(encoded)
      : /filename="([^"]+)"/i.exec(disposition)?.[1] || name;
  } catch {
    /* Use a safe default for malformed metadata. */
  }
  return {
    blob: await response.blob(),
    name: [...name]
      .map((c) => (c === '/' || c === '\\' || c.charCodeAt(0) < 32 ? '_' : c))
      .join(''),
  };
}

/** Dedicated project filesystem transfer. The gateway derives the root from session identity. */
export async function downloadWorkbenchFile(sessionId: string, relative: string, context: string): Promise<Blob> {
  const route = '/api/sessions/' + encodeURIComponent(sessionId) + '/workbench-file?' + new URLSearchParams({relative, context});
  const send = () => fetch(transportOrigin + route, { credentials: transportOrigin ? 'omit' : 'same-origin', signal: AbortSignal.timeout(30 * 60_000) });
  let response = await send();
  if (response.status === 401) { await api('/api/auth/refresh',{method:'POST'}); response = await send(); }
  if (!response.ok) {
    const body = await response.json().catch(() => ({})) as { error?: string };
    throw new Error(body.error || 'Project file unavailable or outside the permitted directory');
  }
  return response.blob();
}
export async function uploadWorkbenchFile(sessionId: string, relative: string, context: string, file: File) {
  const route = '/api/sessions/' + encodeURIComponent(sessionId) + '/workbench-file?' + new URLSearchParams({relative, context});
  const response = await fetch(transportOrigin+route, {
    method:'POST',credentials:transportOrigin?'omit':'same-origin',signal:AbortSignal.timeout(120000),
    headers:{'Content-Type':'application/octet-stream','X-RC-Request':'1'},body:file,
  });
  const body=await response.json();
  if(!response.ok)throw new ApiError(response.status,body.error??'Upload failed');
  return body as {uploaded:boolean;relative:string};
}
export function artifactPreviewUrl(sessionId: string, fileId: string) {
  return transportOrigin+'/api/sessions/'+encodeURIComponent(sessionId)+'/workbench-html/'+encodeURIComponent(fileId);
}
