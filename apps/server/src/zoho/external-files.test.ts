import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { ExternalFiles } from './external-files.js';

describe('ExternalFiles', () => {
  it('reads and saves by absolute path with change detection, never in the data folder', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'stark-ext-'));
    const data = path.join(root, 'data');
    const project = path.join(root, 'deployment');
    fs.mkdirSync(data);
    fs.mkdirSync(project);
    fs.writeFileSync(path.join(data, 'secret.json'), '{}');
    const file = path.join(project, 'server.xml');
    fs.writeFileSync(file, '<Server/>');
    const files = new ExternalFiles(data, () => [project]);

    const read = files.read(file);
    expect(read.content).toBe('<Server/>');
    const saved = files.write({
      path: file,
      content: '<Server port="1"/>',
      expectedHash: read.hash,
    });
    expect(fs.readFileSync(file, 'utf8')).toBe('<Server port="1"/>');
    expect(() => files.write({ path: file, content: 'x', expectedHash: read.hash })).toThrow(
      /changed on disk/,
    );
    expect(files.write({ path: file, content: 'y', expectedHash: saved.hash }).size).toBe(1);

    expect(() => files.read(path.join(data, 'secret.json'))).toThrow(/STARK itself/);
    expect(() => files.read('relative.txt')).toThrow(/absolute/);
  });
});
