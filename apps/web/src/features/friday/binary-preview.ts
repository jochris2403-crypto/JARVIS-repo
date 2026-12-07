/** What the IDE shows for files that are not plain text. */

export type PreviewKind = 'image' | 'pdf' | 'audio' | 'video' | 'font' | 'hex';

const KINDS: Record<string, PreviewKind> = {
  png: 'image',
  jpg: 'image',
  jpeg: 'image',
  gif: 'image',
  webp: 'image',
  avif: 'image',
  bmp: 'image',
  ico: 'image',
  cur: 'image',
  svg: 'image',
  pdf: 'pdf',
  mp3: 'audio',
  wav: 'audio',
  ogg: 'audio',
  oga: 'audio',
  m4a: 'audio',
  flac: 'audio',
  aac: 'audio',
  mp4: 'video',
  m4v: 'video',
  webm: 'video',
  ogv: 'video',
  mov: 'video',
  woff: 'font',
  woff2: 'font',
  ttf: 'font',
  otf: 'font',
};

/** How a binary file is shown: by its extension, falling back to a hex dump. */
export function previewKind(path: string): PreviewKind {
  const ext = /\.([^./]+)$/.exec(path)?.[1]?.toLowerCase() ?? '';
  return KINDS[ext] ?? 'hex';
}

/** Text files that also have a rendered preview (shown on request). */
export function hasTextPreview(path: string): boolean {
  return /\.svg$/i.test(path);
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const units = ['KB', 'MB', 'GB'];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit++;
  }
  return `${value.toFixed(value < 10 ? 1 : 0)} ${units[unit]}`;
}

export const HEX_CHUNK = 64 * 1024;

/** Offset, 16 bytes in hex, and the printable ASCII of each row. */
export function hexRows(bytes: Uint8Array, start = 0): string {
  const lines: string[] = [];
  for (let i = 0; i < bytes.length; i += 16) {
    const row = bytes.subarray(i, i + 16);
    let hex = '';
    let ascii = '';
    for (let j = 0; j < 16; j++) {
      if (j === 8) hex += ' ';
      if (j < row.length) {
        const b = row[j]!;
        hex += `${b.toString(16).padStart(2, '0')} `;
        ascii += b >= 0x20 && b < 0x7f ? String.fromCharCode(b) : '.';
      } else hex += '   ';
    }
    lines.push(`${(start + i).toString(16).padStart(8, '0')}  ${hex} |${ascii}|`);
  }
  return lines.join('\n');
}

/** Reads `HEX_CHUNK` bytes of a file from `from`. */
export async function fetchChunk(src: string, from: number): Promise<Uint8Array> {
  const response = await fetch(src, {
    credentials: 'same-origin',
    headers: { Range: `bytes=${from}-${from + HEX_CHUNK - 1}` },
  });
  if (!response.ok) throw new Error(`The server answered ${response.status}`);
  const buffer = new Uint8Array(await response.arrayBuffer());
  // A server that ignores Range sends everything: keep only the chunk asked for.
  return response.status === 206 ? buffer : buffer.subarray(from, from + HEX_CHUNK);
}
