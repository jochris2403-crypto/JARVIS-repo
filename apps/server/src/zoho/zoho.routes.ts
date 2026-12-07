import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express, { Router } from 'express';
import {
  zohoCleanupSchema,
  zohoDbConfigUpdateSchema,
  zohoUninstallSchema,
  zohoSettingsUpdateSchema,
  zohoSetupSchema,
} from '@jarvis/shared';
import { z } from 'zod';
import { AppError } from '../errors/app-error.js';
import { parseInput } from '../middleware/validate.js';
import { rawContentType } from '../routes/git.routes.js';
import { DEBUG_SOURCES_DIR } from '../debug/sources.js';
import { CLASS_SOURCES_DIR } from './java/java-language.js';
import type { ZohoService } from './zoho.service.js';

const fileQuerySchema = z.object({ path: z.string().min(1).max(4000) });
const fileWriteSchema = z.object({
  path: z.string().min(1).max(4000),
  content: z.string().max(20 * 1024 * 1024),
  expectedHash: z.string().nullable().optional(),
});

const runTaskSchema = z.object({
  label: z.string().min(1).max(500),
  projectPath: z.string().max(4000).optional(),
});

/** `/api/zoho`: turn Zoho Services on or off, install its .vsix, change its settings. */
export function createZohoRouter(zoho: ZohoService | undefined): Router {
  const router = Router();
  const need = () => {
    if (!zoho) throw new AppError('FORBIDDEN', 'Zoho Services is not available on this server.');
    return zoho;
  };

  router.get('/', (_req, res) => {
    if (!zoho) {
      res.json({
        available: false,
        reason: 'Zoho Services is not available on this server.',
        enabled: false,
        extension: null,
        host: 'stopped',
        activated: false,
        java: { available: false },
      });
      return;
    }
    res.json(zoho.status());
  });
  router.put('/setup', async (req, res) => {
    res.json(await need().configure(parseInput(zohoSetupSchema, req.body)));
  });
  router.post('/restart', async (_req, res) => {
    res.json(await need().restart());
  });
  router.post('/install', express.raw({ type: () => true, limit: '300mb' }), async (req, res) => {
    const service = need();
    const body = req.body as Buffer;
    if (!Buffer.isBuffer(body) || body.length === 0) {
      throw new AppError('BAD_REQUEST', 'Choose the Zoho Services .vsix file to install');
    }
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stark-zoho-'));
    const file = path.join(dir, 'extension.vsix');
    try {
      fs.writeFileSync(file, body);
      res.json(await service.install(file));
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
  router.put('/settings', (req, res) => {
    const input = parseInput(zohoSettingsUpdateSchema, req.body);
    need().updateSetting(input.key, input.value);
    res.json({ ok: true });
  });
  // The projects' database login (.zcode/zohoprojectconf.json), like "Switch Database: To MySQL".
  router.get('/db-config', (_req, res) => {
    res.json(need().dbConfigs());
  });
  router.put('/db-config', (req, res) => {
    res.json(need().updateDbConfig(parseInput(zohoDbConfigUpdateSchema, req.body)));
  });
  // Uninstalling projects (works with Zoho Services off: nothing here needs the extension).
  router.get('/projects', async (_req, res) => {
    res.json(await need().zohoProjects());
  });
  router.get('/uninstall', async (req, res) => {
    res.json(await need().uninstallPlan(parseInput(fileQuerySchema, req.query).path));
  });
  router.post('/uninstall', async (req, res) => {
    const input = parseInput(zohoUninstallSchema, req.body);
    res.json(await need().uninstall(input.project, input.items));
  });
  router.get('/leftovers', async (_req, res) => {
    res.json(await need().leftovers());
  });
  router.post('/leftovers', async (req, res) => {
    res.json(await need().cleanLeftovers(parseInput(zohoCleanupSchema, req.body).items));
  });
  router.get('/tasks', async (_req, res) => {
    res.json(await need().tasks());
  });
  router.post('/tasks/run', async (req, res) => {
    const input = parseInput(runTaskSchema, req.body);
    await need().runTask(input.label, input.projectPath);
    res.json({ ok: true });
  });

  // Files outside the repositories (a deployment's configuration and logs).
  const files = () => {
    const service = need();
    if (!service.status().enabled) throw new AppError('FORBIDDEN', 'Turn Zoho Services on first.');
    return service.files;
  };
  // A debugger's sources that are not files (saved read-only): readable with Zoho Services off.
  const readable = (file: string) => {
    const resolved = path.resolve(file);
    const inDebugSources = [DEBUG_SOURCES_DIR, CLASS_SOURCES_DIR].some((d) =>
      resolved.startsWith(d + path.sep),
    );
    return inDebugSources ? need().files : files();
  };
  router.get('/files/file', (req, res) => {
    const file = parseInput(fileQuerySchema, req.query).path;
    res.json(readable(file).read(file));
  });
  router.put('/files/file', (req, res) => {
    res.json(files().write(parseInput(fileWriteSchema, req.body)));
  });
  router.get('/files/raw', (req, res) => {
    const file = parseInput(fileQuerySchema, req.query).path;
    const { full, size } = files().raw(file);
    res.setHeader('Content-Type', rawContentType(file));
    res.setHeader('Content-Length', String(size));
    res.setHeader('Content-Disposition', 'inline');
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    if (!file.toLowerCase().endsWith('.pdf')) {
      res.setHeader(
        'Content-Security-Policy',
        "default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; media-src 'self'; sandbox",
      );
    }
    res.sendFile(full, { dotfiles: 'allow' });
  });
  return router;
}
