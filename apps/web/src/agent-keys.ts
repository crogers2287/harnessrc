/** The control byte for one letter (a → Ctrl+A), or undefined when Ctrl does not apply. */
export function controlByte(data: string) {
  return /^[a-z]$/i.test(data)
    ? String.fromCharCode(data.toLowerCase().charCodeAt(0) - 96)
    : undefined;
}
