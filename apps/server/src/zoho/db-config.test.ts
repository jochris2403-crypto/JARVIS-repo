import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { findZohoProjects, readDbConfig, writeDbConfig } from './db-config.js';

let dirs: string[] = [];
afterEach(() => {
  for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
  dirs = [];
});

function workspace() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'zoho-db-'));
  dirs.push(root);
  const project = path.join(root, 'Contacts');
  fs.mkdirSync(path.join(project, '.zcode'), { recursive: true });
  const conf = {
    'ZIDE.PROJECT_PATH': project,
    'ZIDE.SCHEMA_NAME': 'jbossdb',
    'ZIDE.DB_TYPE': 'mysql',
    ZIDE_DB_HOSTNAME: 'localhost',
    ZIDE_DB_USER: 'root',
    ZIDE_DB_PASS: '',
    ZIDE_DB_NAME: 'mysql',
  };
  fs.writeFileSync(
    path.join(project, '.zcode/zohoprojectconf.json'),
    JSON.stringify(conf, null, 4),
  );
  fs.mkdirSync(path.join(root, 'deployment'));
  return { root, project };
}

describe('Zoho project database login', () => {
  it('finds projects in a workspace folder and never returns the password', () => {
    const { root, project } = workspace();
    expect(findZohoProjects([root])).toEqual([project]);
    expect(findZohoProjects([project])).toEqual([project]);
    expect(readDbConfig(project)).toMatchObject({
      name: 'Contacts',
      host: 'localhost',
      user: 'root',
      schema: 'jbossdb',
      hasPassword: false,
    });
    expect(JSON.stringify(readDbConfig(project))).not.toContain('ZIDE_DB_PASS');
  });

  it('saves like Switch Database: To MySQL, keeping the other keys and the indentation', () => {
    const { project } = workspace();
    const saved = writeDbConfig({
      project,
      host: '127.0.0.1',
      user: 'dev',
      schema: 'contacts',
      password: 's3cret',
    });
    expect(saved).toMatchObject({
      host: '127.0.0.1',
      user: 'dev',
      schema: 'contacts',
      hasPassword: true,
    });
    const raw = fs.readFileSync(path.join(project, '.zcode/zohoprojectconf.json'), 'utf8');
    const conf = JSON.parse(raw) as Record<string, string>;
    expect(conf).toMatchObject({
      ZIDE_DB_PASS: 's3cret',
      ZIDE_DB_NAME: 'mysql',
      'ZIDE.DB_TYPE': 'mysql',
    });
    expect(conf['ZIDE.PROJECT_PATH']).toBe(project);
    expect(raw).toContain('\n    "ZIDE.PROJECT_PATH"');
    // No password in the update: the saved one stays.
    writeDbConfig({ project, host: 'db', user: 'dev', schema: 'contacts' });
    expect(readDbConfig(project).hasPassword).toBe(true);
  });
});
