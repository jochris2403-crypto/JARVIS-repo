import {
  API_PREFIX,
  zohoDbConfigSchema,
  type ZohoCleanupItem,
  type ZohoCleanupResult,
  type ZohoDbConfigUpdate,
  type ZohoProjectInfo,
  type ZohoUninstallPlan,
  type ZohoSetupInput,
  type ZohoStatus,
} from '@jarvis/shared';
import { z } from 'zod';
import { apiRequest } from './client';

// The status is produced by this server; its shape is the shared `ZohoStatus` type.
const statusSchema = z.custom<ZohoStatus>((v) => typeof v === 'object' && v !== null);
const ok = z.object({ ok: z.literal(true) });

export const fetchZohoStatus = () => apiRequest('/zoho', { schema: statusSchema });

export const setupZoho = (input: ZohoSetupInput) =>
  apiRequest('/zoho/setup', {
    method: 'PUT',
    body: input,
    schema: statusSchema,
    timeoutMs: 30_000,
  });

export const restartZoho = () =>
  apiRequest('/zoho/restart', { method: 'POST', schema: statusSchema, timeoutMs: 30_000 });

export const updateZohoSetting = (key: string, value: unknown) =>
  apiRequest('/zoho/settings', { method: 'PUT', body: { key, value }, schema: ok });

export const fetchZohoTasks = () =>
  apiRequest('/zoho/tasks', {
    schema: z.array(z.object({ label: z.string(), projectPath: z.string().optional() })),
  });

export const runZohoTask = (label: string, projectPath?: string) =>
  apiRequest('/zoho/tasks/run', { method: 'POST', body: { label, projectPath }, schema: ok });

/** Each open Zoho project's database login (the password only as "set" / "not set"). */
export const fetchZohoDbConfigs = () =>
  apiRequest('/zoho/db-config', { schema: z.array(zohoDbConfigSchema) });

export const saveZohoDbConfig = (input: ZohoDbConfigUpdate) =>
  apiRequest('/zoho/db-config', { method: 'PUT', body: input, schema: zohoDbConfigSchema });

/** Uploads a Zoho Services .vsix; the server unpacks and turns it on. */
export async function installZohoVsix(file: File): Promise<ZohoStatus> {
  const response = await fetch(`${API_PREFIX}/zoho/install`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/octet-stream' },
    body: file,
    credentials: 'same-origin',
  });
  const payload = (await response.json().catch(() => undefined)) as
    ZohoStatus | { error?: { message?: string } } | undefined;
  if (!response.ok) {
    const message = (payload as { error?: { message?: string } } | undefined)?.error?.message;
    throw new Error(message ?? `Install failed (${response.status})`);
  }
  return payload as ZohoStatus;
}

export function zohoSocketUrl(): string {
  const scheme = location.protocol === 'https:' ? 'wss' : 'ws';
  return `${scheme}://${location.host}${API_PREFIX}/zoho/socket`;
}

// ── Uninstalling projects ────────────────────────────────────────────────────

const loose = <T>() => z.custom<T>((v) => typeof v === 'object' && v !== null);

/** Zoho projects on this machine, whether Zoho Services is on or not. */
export const fetchZohoProjects = () =>
  apiRequest('/zoho/projects', { schema: z.array(loose<ZohoProjectInfo>()) });

/** What uninstalling a project would stop, move to the Trash or forget. */
export const fetchUninstallPlan = (project: string) =>
  apiRequest(`/zoho/uninstall?path=${encodeURIComponent(project)}`, {
    schema: loose<ZohoUninstallPlan>(),
  });

export const uninstallZohoProject = (project: string, items: string[]) =>
  apiRequest('/zoho/uninstall', {
    method: 'POST',
    body: { project, items },
    schema: loose<ZohoCleanupResult>(),
  });

/** Deployments, extension data and records no project uses any more. */
export const fetchZohoLeftovers = () =>
  apiRequest('/zoho/leftovers', { schema: z.array(loose<ZohoCleanupItem>()) });

export const cleanZohoLeftovers = (items: string[]) =>
  apiRequest('/zoho/leftovers', {
    method: 'POST',
    body: { items },
    schema: loose<ZohoCleanupResult>(),
  });
