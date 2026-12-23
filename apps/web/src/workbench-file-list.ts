export type FileEntry = {
  name: string;
  kind: 'directory' | 'file' | 'unsupported';
  size?: number | null;
  mtime?: string | null;
};
export type FileSort = { by: 'name' | 'type' | 'modified' | 'size'; descending: boolean };
export const defaultFileSort: FileSort = { by: 'name', descending: false };
const names = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
const extension = (e: FileEntry) => /[^.]\.([^.]+)$/.exec(e.name)?.[1].toLowerCase() ?? '';

/** Folders always come first; direction applies within folders and within files. */
export function arrangeFiles(entries: FileEntry[], sort: FileSort, filter = '') {
  const words = filter.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const compare = (a: FileEntry, b: FileEntry) => {
    if (sort.by === 'type') return names.compare(extension(a), extension(b));
    if (sort.by === 'modified')
      return (Date.parse(a.mtime ?? '') || 0) - (Date.parse(b.mtime ?? '') || 0);
    if (sort.by === 'size') return (a.size ?? -1) - (b.size ?? -1);
    return names.compare(a.name, b.name);
  };
  return entries
    .filter((e) => words.every((word) => e.name.toLowerCase().includes(word)))
    .sort(
      (a, b) =>
        Number(b.kind === 'directory') - Number(a.kind === 'directory') ||
        (sort.descending ? -compare(a, b) : compare(a, b)) ||
        names.compare(a.name, b.name),
    );
}
export function fileSize(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit++;
  }
  return `${value < 10 ? value.toFixed(1) : Math.round(value)} ${units[unit]}`;
}
