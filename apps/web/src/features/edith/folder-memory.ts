// Where the folder browser was last, so the next browse starts there.

/** The last folder looked at, so the next browse starts there. */
const LAST_KEY = 'stark.folderBrowser.last';

export function lastBrowsedFolder(): string | null {
  try {
    return localStorage.getItem(LAST_KEY);
  } catch {
    return null;
  }
}

export function rememberBrowsedFolder(path: string) {
  try {
    localStorage.setItem(LAST_KEY, path);
  } catch {
    /* Storage off: start at home next time. */
  }
}
