import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { concatArgs, resolveLaunchConfig } from './debug-session.js';
import { splitArgs } from './jdtls.js';
import { environmentName, majorOf } from './java-locator.js';

describe('Java tooling helpers', () => {
  it('splits JVM arguments like a shell', () => {
    expect(splitArgs('-Xmx2G  -Dname="a b" \'-Dq=1 2\' -X')).toEqual([
      '-Xmx2G',
      '-Dname=a b',
      '-Dq=1 2',
      '-X',
    ]);
    expect(concatArgs(['start', 'a b', 'x"y'])).toBe('start "a b" "x\\"y"');
  });

  it('names execution environments and reads versions', () => {
    expect(environmentName(8)).toBe('JavaSE-1.8');
    expect(environmentName(17)).toBe('JavaSE-17');
    expect(majorOf('1.8.0_392')).toBe(8);
    expect(majorOf('11.0.30')).toBe(11);
  });

  it('resolves a Zoho launch configuration like vscode-java-debug', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stark-launch-'));
    const calls: string[] = [];
    const host = {
      executeCommand: async (command: string) => {
        calls.push(command);
        if (command === 'vscode.java.resolveClasspath') return [[], ['/p/.cide_bin', '/lib/a.jar']];
        if (command === 'vscode.java.resolveJavaExecutable') return '/jdk/bin/java';
        return null;
      },
    };
    const config = await resolveLaunchConfig(
      {
        type: 'java',
        name: 'Debug (Launch) - P',
        request: 'launch',
        mainClass: 'org.apache.catalina.startup.Bootstrap',
        projectName: 'P',
        preLaunchTask: 'InstallReplacer',
        args: 'start',
        classPaths: ['$Auto', '/p/.cide_bin', '/tomcat/bin/bootstrap.jar', '!/lib/a.jar'],
      },
      dir,
      host,
      { console: 'integratedTerminal' },
    );
    expect(config.preLaunchTask).toBeUndefined();
    expect(config.classPaths).toEqual([
      '/p/.cide_bin',
      '/p/.cide_bin',
      '/tomcat/bin/bootstrap.jar',
    ]);
    expect(config.javaExec).toBe('/jdk/bin/java');
    expect(config.console).toBe('integratedTerminal');
    expect(config.cwd).toBe(dir);
    expect(config.shortenCommandLine).toBe('argfile');
    expect(calls).toEqual(['vscode.java.resolveClasspath', 'vscode.java.resolveJavaExecutable']);
  });
});
