import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/**
 * Finds the Java tooling VS Code installed, so F.R.I.D.A.Y. builds and debugs Zoho
 * projects with the same language server and debugger: the Java language server of
 * "Language Support for Java by Red Hat" (redhat.java) and the debugger plug-in of
 * "Debugger for Java" (vscjava.vscode-java-debug).
 */

export interface JavaTooling {
  /** redhat.java's folder, and its version. */
  extension: string;
  version: string;
  /** The Java that runs the language server (redhat.java's own JRE when it has one). */
  java: string;
  /** org.eclipse.equinox.launcher_*.jar */
  launcher: string;
  /** The shipped configuration folder for this platform (copied, never written to). */
  config: string;
  /** com.microsoft.java.debug.plugin-*.jar, when the debugger is installed. */
  debugPlugin: string | null;
}

export interface JdkInstall {
  home: string;
  major: number;
  version: string;
}

function compareVersions(a: string, b: string): number {
  const pa = a.split(/[.-]/).map((p) => Number.parseInt(p, 10) || 0);
  const pb = b.split(/[.-]/).map((p) => Number.parseInt(p, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d !== 0) return d;
  }
  return 0;
}

function newest(dir: string, prefix: string): { dir: string; version: string } | null {
  let entries: string[];
  try {
    entries = fs.readdirSync(dir);
  } catch {
    return null;
  }
  return (
    entries
      .filter((n) => n.toLowerCase().startsWith(prefix))
      .map((n) => ({
        dir: path.join(dir, n),
        version: /-(\d+(?:\.\d+)*)/.exec(n.slice(prefix.length - 1))?.[1] ?? '0',
      }))
      .filter((e) => fs.existsSync(path.join(e.dir, 'package.json')))
      .sort((a, b) => compareVersions(b.version, a.version))[0] ?? null
  );
}

const exe = (home: string) =>
  path.join(home, 'bin', process.platform === 'win32' ? 'java.exe' : 'java');

function configFolder(server: string): string | null {
  const arm = process.arch === 'arm64';
  const names =
    process.platform === 'darwin'
      ? arm
        ? ['config_mac_arm', 'config_mac']
        : ['config_mac']
      : process.platform === 'win32'
        ? ['config_win']
        : arm
          ? ['config_linux_arm', 'config_linux']
          : ['config_linux'];
  for (const name of names) {
    const dir = path.join(server, name);
    if (fs.existsSync(dir)) return dir;
  }
  return null;
}

export function locateJavaTooling(
  vscodeDir: string = path.join(os.homedir(), '.vscode', 'extensions'),
): JavaTooling | { error: string } {
  const redhat = newest(vscodeDir, 'redhat.java-');
  if (!redhat) {
    return {
      error:
        'Install "Language Support for Java by Red Hat" in VS Code (F.R.I.D.A.Y. uses its Java language server).',
    };
  }
  const server = path.join(redhat.dir, 'server');
  let launcher: string | undefined;
  try {
    launcher = fs
      .readdirSync(path.join(server, 'plugins'))
      .filter((n) => /^org\.eclipse\.equinox\.launcher_.*\.jar$/.test(n))
      .map((n) => path.join(server, 'plugins', n))[0];
  } catch {
    launcher = undefined;
  }
  const config = configFolder(server);
  if (!launcher || !config)
    return { error: `The Java language server in ${redhat.dir} is incomplete.` };

  // redhat.java ships the JRE it runs on (jre/<version>-<platform>/).
  let java: string | null = null;
  try {
    const jreRoot = path.join(redhat.dir, 'jre');
    for (const name of fs.readdirSync(jreRoot)) {
      if (fs.existsSync(exe(path.join(jreRoot, name)))) java = exe(path.join(jreRoot, name));
    }
  } catch {
    java = null;
  }
  if (!java) {
    const recent = listJdks().find((j) => j.major >= 21);
    if (recent) java = exe(recent.home);
  }
  if (!java) return { error: 'The Java language server needs Java 21 or newer.' };

  let debugPlugin: string | null = null;
  const debug = newest(vscodeDir, 'vscjava.vscode-java-debug-');
  if (debug) {
    try {
      const pkg = JSON.parse(fs.readFileSync(path.join(debug.dir, 'package.json'), 'utf8')) as {
        contributes?: { javaExtensions?: string[] };
      };
      const jar = pkg.contributes?.javaExtensions?.[0];
      if (jar && fs.existsSync(path.join(debug.dir, jar))) debugPlugin = path.join(debug.dir, jar);
    } catch {
      debugPlugin = null;
    }
  }
  return { extension: redhat.dir, version: redhat.version, java, launcher, config, debugPlugin };
}

function readRelease(home: string): string | null {
  try {
    const text = fs.readFileSync(path.join(home, 'release'), 'utf8');
    return /^JAVA_VERSION="?([^"\n]+)"?/m.exec(text)?.[1] ?? null;
  } catch {
    return null;
  }
}

export function majorOf(version: string): number {
  const parts = version.split(/[._-]/).map((p) => Number.parseInt(p, 10) || 0);
  return parts[0] === 1 ? (parts[1] ?? 0) : (parts[0] ?? 0);
}

function jdkAt(home: string): JdkInstall | null {
  if (!fs.existsSync(exe(home))) return null;
  // A JDK, not a bare JRE: it can compile (javac) or has the module image.
  if (!fs.existsSync(path.join(home, 'bin', process.platform === 'win32' ? 'javac.exe' : 'javac')))
    return null;
  const version = readRelease(home);
  if (!version) return null;
  return { home, major: majorOf(version), version };
}

/** The JDKs installed on this machine, newest first (like vscode-java's detection). */
export function listJdks(): JdkInstall[] {
  const homes = new Set<string>();
  const add = (dir: string | undefined) => {
    if (dir) homes.add(path.resolve(dir));
  };
  const children = (dir: string, suffix = '') => {
    try {
      for (const name of fs.readdirSync(dir)) add(path.join(dir, name, suffix));
    } catch {
      // Not there.
    }
  };
  add(process.env.JAVA_HOME);
  add(process.env.JDK_HOME);
  if (process.platform === 'darwin') {
    children('/Library/Java/JavaVirtualMachines', 'Contents/Home');
    children(path.join(os.homedir(), 'Library', 'Java', 'JavaVirtualMachines'), 'Contents/Home');
  } else if (process.platform === 'win32') {
    for (const base of [process.env.ProgramFiles, process.env['ProgramFiles(x86)']]) {
      if (!base) continue;
      for (const vendor of ['Java', 'Eclipse Adoptium', 'Zulu', 'Microsoft', 'Amazon Corretto'])
        children(path.join(base, vendor));
    }
  } else {
    children('/usr/lib/jvm');
  }
  children(path.join(os.homedir(), '.sdkman', 'candidates', 'java'));
  const found: JdkInstall[] = [];
  const seen = new Set<string>();
  for (const home of homes) {
    let real: string;
    try {
      real = fs.realpathSync(home);
    } catch {
      continue;
    }
    if (seen.has(real)) continue;
    seen.add(real);
    const jdk = jdkAt(real);
    if (jdk) found.push(jdk);
  }
  return found.sort((a, b) => compareVersions(b.version, a.version));
}

/** The execution environment name the language server uses for a major version. */
export function environmentName(major: number): string {
  if (major <= 5) return `J2SE-1.${major}`;
  if (major <= 8) return `JavaSE-1.${major}`;
  return `JavaSE-${major}`;
}
