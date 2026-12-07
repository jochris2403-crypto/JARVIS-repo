import fs from 'node:fs';
import path from 'node:path';
import type { ZohoDbConfig, ZohoDbConfigUpdate } from '@jarvis/shared';
import { AppError } from '../errors/app-error.js';

/*
 * The database login of Zoho projects, kept in `<project>/.zcode/zohoprojectconf.json`.
 * The extension's pre-launch step (`zoho_hooks.jar PRERUN`) fills the deployment's
 * configuration.properties from these keys on every run, so this is where it is changed.
 * Same keys and rules as the extension's "Switch Database: To MySQL" form.
 */

const CONF = path.join('.zcode', 'zohoprojectconf.json');

export const DB_KEYS = {
  type: 'ZIDE.DB_TYPE',
  host: 'ZIDE_DB_HOSTNAME',
  user: 'ZIDE_DB_USER',
  password: 'ZIDE_DB_PASS',
  name: 'ZIDE_DB_NAME',
  schema: 'ZIDE.SCHEMA_NAME',
} as const;

const confOf = (project: string) => path.join(project, CONF);
const str = (v: unknown) => (typeof v === 'string' ? v : v == null ? '' : String(v));

/** Zoho projects among `roots` and their direct subfolders (a workspace holding projects). */
export function findZohoProjects(roots: string[]): string[] {
  const found = new Set<string>();
  for (const root of roots) {
    if (fs.existsSync(confOf(root))) found.add(path.resolve(root));
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(root, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const e of entries) {
      if (!e.isDirectory() || e.name.startsWith('.') || e.name === 'node_modules') continue;
      const dir = path.join(root, e.name);
      if (fs.existsSync(confOf(dir))) found.add(path.resolve(dir));
    }
  }
  return [...found].sort((a, b) => path.basename(a).localeCompare(path.basename(b)));
}

function readConf(project: string): Record<string, unknown> {
  try {
    const data = JSON.parse(fs.readFileSync(confOf(project), 'utf8')) as unknown;
    if (data && typeof data === 'object' && !Array.isArray(data))
      return data as Record<string, unknown>;
  } catch (error) {
    throw new AppError(
      'BAD_REQUEST',
      `Could not read ${confOf(project)}: ${(error as Error).message}`,
    );
  }
  throw new AppError('BAD_REQUEST', `${confOf(project)} is not a JSON object`);
}

export function readDbConfig(project: string): ZohoDbConfig {
  const conf = readConf(project);
  return {
    project,
    name: path.basename(project),
    dbType: str(conf[DB_KEYS.type]) || 'mysql',
    host: str(conf[DB_KEYS.host]),
    user: str(conf[DB_KEYS.user]),
    schema: str(conf[DB_KEYS.schema]),
    databaseName: str(conf[DB_KEYS.name]),
    hasPassword: str(conf[DB_KEYS.password]) !== '',
  };
}

/** Saves a MySQL login, keeping the file's other keys, order and indentation. */
export function writeDbConfig(input: ZohoDbConfigUpdate): ZohoDbConfig {
  const file = confOf(input.project);
  const raw = fs.readFileSync(file, 'utf8');
  const conf = readConf(input.project);
  conf[DB_KEYS.host] = input.host;
  conf[DB_KEYS.user] = input.user;
  if (input.password !== undefined) conf[DB_KEYS.password] = input.password;
  conf[DB_KEYS.schema] = input.schema;
  // As the extension's form: for MySQL the database name is always "mysql".
  conf[DB_KEYS.name] = 'mysql';
  conf[DB_KEYS.type] = 'mysql';
  const indent = /\n([ \t]+)"/.exec(raw)?.[1] ?? '    ';
  const text = JSON.stringify(conf, null, indent) + (raw.endsWith('\n') ? '\n' : '');
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, text, { mode: fs.statSync(file).mode });
  fs.renameSync(tmp, file);
  return readDbConfig(input.project);
}
