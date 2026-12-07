import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import type { ZohoContributes, ZohoExtensionInfo } from '@jarvis/shared';

const run = promisify(execFile);

/** The Zoho Services extension's id (`publisher.name` in its package.json). */
export const ZOHO_EXTENSION_ID = 'zohocode.zoho-services';

interface PackageJson {
  name?: string;
  publisher?: string;
  version?: string;
  displayName?: string;
  main?: string;
  contributes?: Record<string, unknown>;
}

function readPackage(dir: string): PackageJson | null {
  try {
    return JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8')) as PackageJson;
  } catch {
    return null;
  }
}

/** Whether `dir` holds the Zoho Services extension, unpacked. */
export function isZohoExtension(dir: string): boolean {
  const pkg = readPackage(dir);
  return (
    Boolean(pkg) &&
    `${pkg?.publisher}.${pkg?.name}`.toLowerCase() === ZOHO_EXTENSION_ID &&
    fs.existsSync(path.join(dir, 'out', 'extn_starter.js'))
  );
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

function describe(dir: string, source: ZohoExtensionInfo['source']): ZohoExtensionInfo | null {
  if (!isZohoExtension(dir)) return null;
  const pkg = readPackage(dir)!;
  return {
    path: dir,
    version: pkg.version ?? '0.0.0',
    displayName: pkg.displayName ?? 'Zoho Services',
    source,
  };
}

function newestIn(dir: string, source: ZohoExtensionInfo['source']): ZohoExtensionInfo | null {
  let entries: string[];
  try {
    entries = fs.readdirSync(dir);
  } catch {
    return null;
  }
  return (
    entries
      .filter((name) => name.toLowerCase().startsWith(`${ZOHO_EXTENSION_ID}-`))
      .map((name) => describe(path.join(dir, name), source))
      .filter((info): info is ZohoExtensionInfo => info !== null)
      .sort((a, b) => compareVersions(b.version, a.version))[0] ?? null
  );
}

/**
 * Finds the extension: a folder you chose, else the copy VS Code installed (so both
 * editors run the same version and the project files they write agree), else one
 * F.R.I.D.A.Y. unpacked from a .vsix.
 */
export function locateExtension(options: {
  customPath: string | null;
  installDir: string;
  vscodeDir?: string;
}): ZohoExtensionInfo | null {
  if (options.customPath) return describe(path.resolve(options.customPath), 'custom');
  return (
    newestIn(options.vscodeDir ?? path.join(os.homedir(), '.vscode', 'extensions'), 'vscode') ??
    newestIn(options.installDir, 'installed')
  );
}

/** Unpacks a .vsix (a zip whose `extension/` folder is the extension) into `installDir`. */
export async function installVsix(file: string, installDir: string): Promise<ZohoExtensionInfo> {
  const staging = fs.mkdtempSync(path.join(os.tmpdir(), 'stark-vsix-'));
  try {
    try {
      await run('unzip', ['-q', '-o', file, 'extension/*', '-d', staging], { timeout: 120_000 });
    } catch {
      // Windows (and machines without unzip): bsdtar reads zip files.
      await run('tar', ['-xf', file, '-C', staging, 'extension'], { timeout: 120_000 });
    }
    const unpacked = path.join(staging, 'extension');
    const pkg = readPackage(unpacked);
    if (!pkg || !isZohoExtension(unpacked)) {
      throw new Error('That file is not the Zoho Services extension (zohocode.zoho-services).');
    }
    fs.mkdirSync(installDir, { recursive: true });
    const target = path.join(installDir, `${ZOHO_EXTENSION_ID}-${pkg.version ?? '0.0.0'}`);
    fs.rmSync(target, { recursive: true, force: true });
    fs.renameSync(unpacked, target);
    return describe(target, 'installed')!;
  } finally {
    fs.rmSync(staging, { recursive: true, force: true });
  }
}

/** The contributions F.R.I.D.A.Y. renders, read from the extension's package.json. */
export function readContributes(dir: string): ZohoContributes {
  const contributes = (readPackage(dir)?.contributes ?? {}) as Record<
    string,
    Record<string, unknown>
  >;
  const commands = (contributes.commands as unknown as Record<string, string>[] | undefined) ?? [];
  const views = (contributes.views ?? {}) as Record<string, { id: string; name: string }[]>;
  const menus = (contributes.menus ?? {}) as Record<
    string,
    { command: string; when?: string; group?: string }[]
  >;
  const configuration = (contributes.configuration ?? {}) as {
    properties?: Record<
      string,
      { type?: string; default?: unknown; description?: string; enum?: string[] }
    >;
  };
  let iconSvg: string | null = null;
  const containers = (contributes.viewsContainers?.activitybar ?? []) as { icon?: string }[];
  const iconFile = containers[0]?.icon;
  if (iconFile && iconFile.endsWith('.svg')) {
    try {
      iconSvg = fs.readFileSync(path.join(dir, iconFile), 'utf8');
    } catch {
      iconSvg = null;
    }
  }
  return {
    commands: commands.map((c) => ({
      command: String(c.command),
      title: String(c.title ?? c.command),
      ...(c.category ? { category: String(c.category) } : {}),
      ...(typeof c.icon === 'string' ? { icon: c.icon } : {}),
    })),
    views: Object.values(views)
      .flat()
      .map((v) => ({ id: String(v.id), name: String(v.name) })),
    menus: {
      viewTitle: (menus['view/title'] ?? []).map((m) => ({ ...m })),
      viewItemContext: (menus['view/item/context'] ?? []).map((m) => ({ ...m })),
      hiddenInPalette: (menus.commandPalette ?? [])
        .filter((m) => m.when === 'false')
        .map((m) => m.command),
    },
    configuration: Object.entries(configuration.properties ?? {}).map(([key, p]) => ({
      key,
      type: String(p.type ?? 'string'),
      default: p.default ?? null,
      description: String(p.description ?? ''),
      ...(p.enum ? { enum: p.enum.map(String) } : {}),
    })),
    iconSvg,
  };
}

/** Defaults of the contributed settings, plus the Java tooling's that the extension reads. */
export function settingDefaults(contributes: ZohoContributes | null): Record<string, unknown> {
  const defaults: Record<string, unknown> = {
    'java.autobuild.enabled': true,
    'java.debug.settings.hotCodeReplace': 'manual',
    'java.debug.settings.console': 'integratedTerminal',
  };
  for (const setting of contributes?.configuration ?? []) defaults[setting.key] = setting.default;
  return defaults;
}
