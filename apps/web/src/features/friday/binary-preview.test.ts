import { describe, expect, it } from 'vitest';
import { formatBytes, hasTextPreview, hexRows, previewKind } from './binary-preview';

describe('binary previews', () => {
  it('picks a viewer by extension', () => {
    expect(previewKind('img/Logo.PNG')).toBe('image');
    expect(previewKind('a.jpeg')).toBe('image');
    expect(previewKind('doc/spec.pdf')).toBe('pdf');
    expect(previewKind('a.mp3')).toBe('audio');
    expect(previewKind('a.webm')).toBe('video');
    expect(previewKind('a.woff2')).toBe('font');
    expect(previewKind('lib.jar')).toBe('hex');
    expect(previewKind('noext')).toBe('hex');
    expect(hasTextPreview('icon.svg')).toBe(true);
    expect(hasTextPreview('a.js')).toBe(false);
  });

  it('formats sizes and hex rows', () => {
    expect(formatBytes(512)).toBe('512 B');
    expect(formatBytes(2048)).toBe('2.0 KB');
    expect(formatBytes(15 * 1024 * 1024)).toBe('15 MB');
    const rows = hexRows(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0, 0x41]), 16).split('\n');
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatch(/^00000010 {2}89 50 4e 47 00 41 /);
    expect(rows[0]).toMatch(/\|\.PNG\.A\|$/);
  });
});
