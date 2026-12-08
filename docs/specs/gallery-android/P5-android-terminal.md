# P5 — Android session-following terminal

Reference: web `apps/web/src/WorkbenchTerminal.tsx` (client) and gateway
`apps/gateway/src/workbench-terminal.ts` (server; read it fully — it is the security boundary).
Docs: `docs/WORKBENCH.md`, `docs/DSH_TERMINAL.md`. Do not change the gateway.

## Behaviour (must match web)

- The terminal belongs to the **selected session's host + cwd context**, never to the agent's pane.
  Context key = the P4 port of `terminalContextKey(terminalContext(session))`.
- Opening: `GET /api/sessions/{id}/workbench-terminal` (availability), then
  `POST /api/sessions/{id}/workbench-terminal` with `{"key": <contextKey>}` (creates or reuses the
  dedicated Herdr shell; one in-flight provision per key, never retried automatically on an
  uncertain error — show the server message and a manual "Retry" button), then open the WebSocket
  `GET /api/sessions/{id}/workbench-terminal/stream?key=&cols=&rows=` using the app's existing
  authenticated OkHttp websocket helper (`RelayApi.websocket`). Wait for `{"type":"ready"}`, then
  render `{"type":"terminal.frame","encoding":"ansi","bytes":...,"full"?}` frames. Send
  `{"type":"terminal.input","bytes":<base64, ≤ 8192 raw bytes per message>}` and
  `{"type":"terminal.resize","cols":2..300,"rows":2..120}` exactly as web does. Close codes/reasons
  from the server are shown verbatim with a "Reconnect" button (as in the user's screenshot:
  "Herdr controller unavailable · Reconnect").
- Switching session/tab switches to that context's shell (disconnect the old socket; the old shell
  keeps running on the host). Hide/reopen reconnects to the same shell. Only one socket per context.
- Never send input when not `ready`. Never send anything to agent panes (the server enforces this;
  the client must not add any alternative input path).

## Rendering

- `TerminalView` composable hosting a `WebView` that loads `https://appassets.androidplatform.net/assets/terminal/index.html`
  through `androidx.webkit.WebViewAssetLoader` (add `androidx.webkit:webkit`). Bundle
  `@xterm/xterm` (`lib/xterm.js`, `css/xterm.css`, `LICENSE`) and `@xterm/addon-fit` from the repo's
  `node_modules` into `app/src/main/assets/terminal/` (check them in, with versions noted in a README
  in that folder). WebView settings: JavaScript on; `allowFileAccess=false`,
  `allowContentAccess=false`, no remote navigation (`shouldOverrideUrlLoading` blocks everything not
  served by the asset loader), no `addJavascriptInterface` except one bridge object exposing only
  `input(base64)` and `resize(cols, rows)`. Kotlin → JS frames via `evaluateJavascript` with
  JSON-encoded strings (never string-concatenated raw bytes). Disable OSC 52 clipboard writes like web.
- Theme matches the app (dark: `#16181c` bg / `#d7dce3` fg; light variant), monospace 13sp scaled
  with system font scale.
- Placement: phones — a bottom panel (default 40% of height, drag handle to resize 25–80%) above the
  composer, with header "Terminal · <session label>", `host · cwd`, and `"Hide terminal"` button.
  Tablets ≥ 840dp — same panel under the chat column. IME: tapping the terminal focuses it and shows
  the keyboard; a small extra-keys row (Esc, Tab, Ctrl, ↑ ↓ ← →) appears above the IME.
- Entry points: top-bar action `contentDescription = "Terminal"`, palette entry from P3, and a
  Terminal tab is **not** added to the workbench sheet (web keeps it separate too).

## Tests

- `app/src/test/java/pro/skinnyc/relay/TerminalProtocolTest.kt`: frame parsing, input chunking
  (base64 of ≤ 8192-byte slices), resize clamping, context-key port vectors.

## Acceptance

- `scripts/validate-phase.sh P5` passes.
- Reviewer runs the APK on the emulator against a **staging** gateway (never production): open the
  terminal for session A, run `echo A; sleep 900 &`, switch to session B (different cwd) — different
  shell; back to A — same shell with A's output, `sleep` still running; hide/reopen keeps it; agent
  panes receive no input.
