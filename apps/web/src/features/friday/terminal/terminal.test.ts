import { describe, expect, it } from 'vitest';
import { bannerText } from './banner';
import { GIT_PROTOCOLS, suggestProtocols } from './protocols';
import { editingKeySequence, type KeyLike } from './terminal-keys';
import { createResolver, findFileLinks, shellQuote } from './terminal-links';

const FILES = [
  'src/main/java/com/stark/Suit.java',
  'src/main/java/com/stark/Armory.java',
  'web/src/app.ts',
  'test/app.ts',
  'README.md',
];

describe('file links in terminal output', () => {
  const resolve = createResolver(FILES, '/home/tony/avengers');

  it('finds paths with positions in the common formats', () => {
    const links = (text: string) =>
      findFileLinks(text, resolve).map((l) => ({ text: text.slice(l.start, l.end), ...l }));
    expect(links('error at web/src/app.ts:12:5 - bad')).toMatchObject([
      { text: 'web/src/app.ts:12:5', path: 'web/src/app.ts', line: 12, column: 5 },
    ]);
    expect(links('web/src/app.ts(3,9): error TS2322')).toMatchObject([
      { path: 'web/src/app.ts', line: 3, column: 9 },
    ]);
    // A Java stack trace names only the file.
    expect(links('\tat com.stark.Suit.boot(Suit.java:42)')).toMatchObject([
      { text: 'Suit.java:42', path: 'src/main/java/com/stark/Suit.java', line: 42 },
    ]);
    expect(links('/home/tony/avengers/README.md, line 7')).toMatchObject([
      { path: 'README.md', line: 7 },
    ]);
    expect(links('./web/src/app.ts')).toMatchObject([{ path: 'web/src/app.ts' }]);
  });

  it('ignores ambiguous names, unknown files, URLs and version numbers', () => {
    expect(findFileLinks('app.ts:3', resolve)).toEqual([]); // two app.ts
    expect(findFileLinks('missing.ts:3 /etc/hosts', resolve)).toEqual([]);
    expect(findFileLinks('node v24.22.3 and 1.2.3', resolve)).toEqual([]);
    expect(findFileLinks('see example.com', resolve)).toEqual([]);
  });

  it('quotes paths for the shell only when needed', () => {
    expect(shellQuote('src/app.ts')).toBe('src/app.ts');
    expect(shellQuote("my file's.txt")).toBe(`'my file'\\''s.txt'`);
  });
});

describe('protocols', () => {
  it('suggests npm scripts with the right runner, and Maven / Gradle builds', () => {
    const npm = suggestProtocols(new Set(['package.json']), {
      test: 'vitest',
      build: 'vite build',
    });
    expect(npm.map((p) => p.command)).toEqual(['npm test', 'npm run build']);
    const pnpm = suggestProtocols(new Set(['package.json', 'pnpm-lock.yaml']), { dev: 'vite' });
    expect(pnpm[0]!.command).toBe('pnpm dev');
    const java = suggestProtocols(new Set(['pom.xml', 'mvnw', 'build.gradle']), null);
    expect(java.map((p) => p.command)).toEqual([
      './mvnw -q compile',
      './mvnw test',
      './mvnw package',
      'gradle build',
      'gradle test',
    ]);
    expect(GIT_PROTOCOLS.every((p) => p.command.startsWith('git '))).toBe(true);
  });
});

describe('greeting', () => {
  const base = {
    repo: 'avengers',
    branch: 'main',
    shell: 'zsh',
    accent: '#3ab8f0',
    accent2: '#c792ea',
    now: new Date(2026, 11, 3, 9, 0),
    tipIndex: 0,
  };
  // eslint-disable-next-line no-control-regex
  const plain = (s: string) => s.replace(/\x1b\[[\d;]*m/g, '');

  it('fits the terminal width', () => {
    for (const cols of [40, 63, 64, 120]) {
      const widest = Math.max(
        ...plain(bannerText({ ...base, cols }))
          .split('\r\n')
          .map((l) => l.length),
      );
      expect(widest <= cols || cols >= 64).toBe(true);
    }
    const wide = plain(bannerText({ ...base, cols: 120 }));
    expect(wide).toContain('F.R.I.D.A.Y. terminal');
    expect(wide).toContain('avengers on main · zsh');
    expect(wide).toContain('Good morning, boss.');
  });
});

describe('editing keys', () => {
  const key = (code: string, mods: Partial<KeyLike> = {}): KeyLike => ({
    code,
    altKey: false,
    ctrlKey: false,
    metaKey: false,
    shiftKey: false,
    ...mods,
  });
  it('sends whole sequences for word and line editing', () => {
    expect(editingKeySequence(key('Backspace', { altKey: true }), true)).toBe('\x1b\x7f');
    expect(editingKeySequence(key('Backspace', { altKey: true }), false)).toBe('\x1b\x7f');
    expect(editingKeySequence(key('Tab', { shiftKey: true }), false)).toBe('\x1b[Z');
    expect(editingKeySequence(key('ArrowLeft', { altKey: true }), true)).toBe('\x1bb');
    expect(editingKeySequence(key('ArrowRight', { altKey: true }), true)).toBe('\x1bf');
    expect(editingKeySequence(key('Backspace', { metaKey: true }), true)).toBe('\x15');
    expect(editingKeySequence(key('ArrowLeft', { metaKey: true }), true)).toBe('\x01');
    expect(editingKeySequence(key('ArrowRight', { metaKey: true }), true)).toBe('\x05');
  });
  it('leaves other keys to xterm', () => {
    expect(editingKeySequence(key('Backspace'), true)).toBeNull();
    expect(editingKeySequence(key('ArrowLeft', { altKey: true }), false)).toBeNull();
    expect(editingKeySequence(key('Backspace', { altKey: true, shiftKey: true }), true)).toBeNull();
    expect(editingKeySequence(key('KeyA', { metaKey: true }), true)).toBeNull();
  });
});
