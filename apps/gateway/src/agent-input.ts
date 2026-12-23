/**
 * Raw keyboard input for the agent's own pane.
 *
 * Arrows, Enter, Esc and Ctrl chords always pass: they are what a person needs to read and answer
 * a prompt. Typed text is held back while a permission request is open, because agents bind single
 * letters and digits to "allow" and stray typing must never approve something.
 */
export const ENTER_HOLD_MS = 2000;

/** Named keys Herdr does not know, as the bytes a terminal would send. */
// eslint-disable-next-line no-control-regex -- terminal input is made of control bytes
const SEQUENCE = /\u001b(?:\[[0-?]*[ -/]*[@-~]|O[ -~])/g;
const NAMES: Record<string, string> = {
  '\r': 'enter',
  '\n': 'ctrl+j',
  '\t': 'tab',
  '\u001b': 'esc',
  '\u007f': 'backspace',
  '\u001b[A': 'up',
  '\u001b[B': 'down',
  '\u001b[C': 'right',
  '\u001b[D': 'left',
  '\u001bOA': 'up',
  '\u001bOB': 'down',
  '\u001bOC': 'right',
  '\u001bOD': 'left',
  '\u001b[5~': 'pageup',
  '\u001b[6~': 'pagedown',
  '\u001b[Z': 'shift+tab',
};

/** The key's name when the input is exactly one control key; undefined for text. Safe to audit. */
export function keyName(data: string) {
  if (NAMES[data]) return NAMES[data];
  const code = data.length === 1 ? data.charCodeAt(0) : -1;
  return code > 0 && code < 27 ? `ctrl+${String.fromCharCode(code + 96)}` : undefined;
}

/** Text, a paste, or an Alt chord: anything that is not purely navigation or control keys. */
export function hasTypedText(data: string) {
  if (data.includes('\u001b[200~')) return true;
  // eslint-disable-next-line no-control-regex -- what is left after control keys is typed text
  return /[^\u0000-\u001f\u007f]/.test(data.replace(SEQUENCE, ''));
}

/** Decides, per message, whether input may reach the agent while a permission request is open. */
export class ApprovalGuard {
  private refusedAt = 0;
  allow(data: string, approvalOpen: boolean, now = Date.now()) {
    if (!approvalOpen) return true;
    // `q` closes the full-prompt pager that Ctrl+A opens; it is not an approval shortcut.
    if (hasTypedText(data) && data !== 'q') {
      this.refusedAt = now;
      return false;
    }
    // Someone typing a sentence blind ends it with Enter, which would accept the highlighted choice.
    if (/[\r\n]/.test(data) && now - this.refusedAt < ENTER_HOLD_MS) return false;
    return true;
  }
}
