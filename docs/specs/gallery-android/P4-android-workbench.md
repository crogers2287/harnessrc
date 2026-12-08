# P4 — Android workbench sheet

Reference (web): `apps/web/src/WorkbenchInspector.tsx`, `WorkbenchFiles.tsx`, and the gateway routes
in `apps/gateway/src/workbench-files.ts` / `workbench*.ts`. Read the gateway code for exact request
and response shapes; do not change the gateway.

## Deliverables

1. A **Workbench** action in the chat top bar (`contentDescription = "Workbench"`) and the palette
   entry from P3 open a `ModalBottomSheet` (phones; expands to full height) or a right-side pane at
   ≥ 840dp width (`WindowSizeClass`-style check on screen width). Header "Workbench", close button
   `"Close workbench"`, and a `ScrollableTabRow` with tabs in web order:
   **Artifacts, Files, Plan, Queue, Agents, Preview**.
2. **Artifacts**: `GET /api/sessions/{id}/workbench-artifacts?before=<seq>` (first page with
   `Long.MAX_VALUE`-equivalent the web uses, then "Earlier artifacts" paging), refreshed every 5 s
   while visible. Render each event with the existing message/media composables so images open the
   P2 gallery (the gallery list for this tab is the artifact events).
3. **Files**: mirror `WorkbenchFiles.tsx`: list `GET /api/sessions/{id}/workbench-files?relative=&context=`
   (the `context` key is computed exactly like `terminalContextKey(terminalContext(session))` in
   `packages/protocol/src/terminal-context.ts` — port it and unit-test it against the TypeScript
   output for the same session JSON), parent-directory and refresh buttons, folders navigate, files
   offer Open (images → gallery, text ≤ 256 KB → monospace preview, else Save), Save
   (`GET workbench-file`), and "Upload new file" (Android document picker → `POST workbench-file`,
   ≤ 20 MB, never overwrites; show the server's error). Show `host · cwd` at the top. If the host is
   not enabled for files, show the server's message, not a crash.
4. **Plan / Queue / Agents**: reuse the existing Android screens/composables for tasks/plan, queue and
   subagents (`AgentTasksScreen`, `QueueScreen`, `SubagentsScreen`) inside the tabs, without
   duplicating their logic. Their existing standalone entry points keep working.
5. **Preview**: `GET /api/workbench/preview-origins`. If empty, show the same explanation as web
   ("No approved preview origins…"). If present, a URL field + Open that only accepts `https:` URLs
   whose origin is in the list, then opens it with a Custom Tab / external browser intent (no embedded
   WebView for previews).
6. Unit tests for the context-key port and any request builders in
   `app/src/test/java/pro/skinnyc/relay/WorkbenchSheetTest.kt`.

## Acceptance

- `scripts/validate-phase.sh P4` passes.
- Reviewer emulator check against the fixture gateway: each tab loads or shows a clear error; files
  navigate/download/upload-new; artifacts page; preview validation; sheet does not cover the composer
  when collapsed; tablet width shows a side pane.
