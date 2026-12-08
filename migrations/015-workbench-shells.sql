CREATE TABLE IF NOT EXISTS workbench_shells (
  key TEXT PRIMARY KEY,
  label TEXT NOT NULL,
  pane TEXT,
  terminal TEXT,
  state TEXT NOT NULL
);
