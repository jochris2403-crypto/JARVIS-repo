import fs from 'node:fs';
import path from 'node:path';

/**
 * How to run npm: the npm that ships with the Node running JARVIS when it is there
 * (the portable zip bundles it), otherwise `npm` from the PATH.
 */
export function npmCommand(execPath = process.execPath): { command: string; args: string[] } {
  const bin = path.dirname(execPath);
  const candidates = [
    // macOS / Linux layout: bin/node and lib/node_modules/npm.
    path.join(bin, '..', 'lib', 'node_modules', 'npm', 'bin', 'npm-cli.js'),
    // Windows layout: node.exe beside node_modules/npm.
    path.join(bin, 'node_modules', 'npm', 'bin', 'npm-cli.js'),
  ];
  const cli = candidates.find((file) => fs.existsSync(file));
  if (cli) return { command: execPath, args: [cli] };
  return { command: process.platform === 'win32' ? 'npm.cmd' : 'npm', args: [] };
}
