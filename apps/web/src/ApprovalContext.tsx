import { useId, useLayoutEffect, useRef, useState } from 'react';

/**
 * Everything the agent sent with a permission request. Long requests start collapsed, and say how
 * much is hidden so nothing is approved unseen by accident.
 */
export function ApprovalContext({ metadata }: { metadata: Record<string, unknown> }) {
  const id = useId();
  const block = useRef<HTMLPreElement>(null);
  const [expanded, setExpanded] = useState(false);
  const [overflows, setOverflows] = useState(false);
  const input = metadata.input as Record<string, unknown> | undefined;
  const command =
    typeof metadata.command === 'string'
      ? metadata.command
      : typeof input?.command === 'string'
        ? input.command
        : undefined;
  // Everything besides the command (description, timeout, sandbox flags) still has to be visible.
  const rest = input && command && !metadata.command ? { ...input, command: undefined } : undefined;
  const extra = rest && Object.values(rest).some((v) => v !== undefined);
  const text = command ?? (input ? JSON.stringify(input, null, 2) : '');
  const body = extra ? `${text}\n\n${JSON.stringify(rest, null, 2)}` : text;
  useLayoutEffect(() => {
    const node = block.current;
    if (!node || expanded) return;
    const measure = () => setOverflows(node.scrollHeight > node.clientHeight + 1);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, [body, expanded]);
  if (!body) return null;
  const lines = body.split('\n').length;
  return (
    <div className="approval-context">
      {typeof metadata.cwd === 'string' && (
        <p className="approval-cwd">
          Runs in <code>{metadata.cwd}</code>
        </p>
      )}
      <pre
        ref={block}
        id={id}
        className={`approval-preview${expanded ? ' expanded' : ''}`}
        tabIndex={0}
        aria-label="Full request"
      >
        {body}
      </pre>
      {(overflows || expanded) && (
        <button
          type="button"
          className="secondary approval-expand"
          aria-expanded={expanded}
          aria-controls={id}
          onClick={() => setExpanded((open) => !open)}
        >
          {expanded ? 'Show less' : `Show the full request${lines > 1 ? ` (${lines} lines)` : ''}`}
        </button>
      )}
    </div>
  );
}
