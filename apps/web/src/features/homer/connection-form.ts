import type { RedisConnection, RedisConnectionInput } from '@jarvis/shared';

export interface FormValues {
  name: string;
  host: string;
  port: string;
  username: string;
  password: string;
  db: string;
  tls: boolean;
  readOnly: boolean;
  timeoutSeconds: string;
}
export type FormErrors = Partial<Record<keyof FormValues, string>>;

export function initialValues(c?: RedisConnection): FormValues {
  return {
    name: c?.name ?? '',
    host: c?.host ?? '127.0.0.1',
    port: String(c?.port ?? 6379),
    username: c?.username ?? '',
    password: '',
    db: String(c?.db ?? 0),
    tls: c?.tls ?? false,
    readOnly: c?.readOnly ?? false,
    timeoutSeconds: String((c?.connectTimeoutMs ?? 8000) / 1000),
  };
}

/** Form values → API input, or the errors to show. Exported for tests. */
export function parseRedisForm(
  v: FormValues,
  keepPassword: boolean,
): { ok: true; input: RedisConnectionInput } | { ok: false; errors: FormErrors } {
  const errors: FormErrors = {};
  if (!v.name.trim()) errors.name = 'Give the connection a name';
  if (!v.host.trim()) errors.host = 'Enter a host';
  else if (!/^[A-Za-z0-9._:[\]-]+$/.test(v.host.trim())) errors.host = 'Not a valid host name';
  const port = Number(v.port);
  if (!Number.isInteger(port) || port < 1 || port > 65535) errors.port = '1–65535';
  const db = Number(v.db);
  if (!Number.isInteger(db) || db < 0 || db > 255) errors.db = '0–255';
  const timeout = Number(v.timeoutSeconds);
  if (!Number.isFinite(timeout) || timeout < 0.5 || timeout > 60) errors.timeoutSeconds = '0.5–60';
  if (Object.keys(errors).length > 0) return { ok: false, errors };
  return {
    ok: true,
    input: {
      name: v.name.trim(),
      host: v.host.trim(),
      port,
      username: v.username.trim(),
      ...(keepPassword ? {} : { password: v.password }),
      db,
      tls: v.tls,
      readOnly: v.readOnly,
      connectTimeoutMs: Math.round(timeout * 1000),
    },
  };
}
