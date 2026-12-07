import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { expect } from 'vitest';
import {
  manageApplyResultSchema,
  managePreviewSchema,
  pgSchemaObjectsSchema,
  type AnyManageOperation,
  type ManageApplyResult,
  type ManagePreview,
  type PgSchemaObjects,
} from '@jarvis/shared';
import { createTestApp, testPostgres, type TestApp } from './test-app.js';

const pg = testPostgres();
const ssl = { enabled: false, rejectUnauthorized: true };

export interface PgHarness {
  ctx: TestApp;
  id: string;
  readOnlyId: string;
  schema: string;
  create(readOnly: boolean): Promise<string>;
  preview(operation: AnyManageOperation, on?: string): request.Test;
  apply(
    operation: AnyManageOperation,
    options?: {
      confirm?: boolean;
      confirmText?: string;
      on?: string;
      expectedStatements?: string[];
    },
  ): request.Test;
  run(operation: AnyManageOperation): Promise<{ plan: ManagePreview; result: ManageApplyResult }>;
  objects(schema?: string): Promise<PgSchemaObjects>;
  sql(text: string, schema?: string): Promise<{ rows?: unknown[][] }>;
  setup(): Promise<void>;
  teardown(): Promise<void>;
}

/** Live PostgreSQL helpers shared by the manage and structure tests. */
export function pgHarness(prefix: string): PgHarness {
  const h: PgHarness = {
    ctx: undefined as unknown as TestApp,
    id: '',
    readOnlyId: '',
    schema: `stark_test_${prefix}_${randomUUID().replaceAll('-', '').slice(0, 8)}`,
    async create(readOnly: boolean) {
      const { body } = await request(h.ctx.app)
        .post('/api/connections')
        .send({
          engine: 'postgres',
          name: readOnly ? 'PG read-only' : 'PG',
          host: pg!.host,
          port: pg!.port,
          user: pg!.user,
          password: pg!.password,
          database: pg!.database,
          ssl,
          connectTimeoutMs: 5000,
          readOnly,
        })
        .expect(201);
      await request(h.ctx.app).post(`/api/connections/${body.id}/connect`).expect(200);
      return body.id as string;
    },
    preview: (operation: AnyManageOperation, on = h.id) =>
      request(h.ctx.app).post(`/api/connections/${on}/manage/preview`).send({ operation }),
    apply: (
      operation: AnyManageOperation,
      options: {
        confirm?: boolean;
        confirmText?: string;
        on?: string;
        expectedStatements?: string[];
      } = {},
    ) =>
      request(h.ctx.app)
        .post(`/api/connections/${options.on ?? h.id}/manage/apply`)
        .send({
          operation,
          confirm: options.confirm ?? true,
          confirmText: options.confirmText,
          expectedStatements: options.expectedStatements,
        }),
    /** Preview (checked against the contract), then apply with what it asks for. */
    async run(operation: AnyManageOperation) {
      const p = await h.preview(operation);
      expect(p.status, JSON.stringify(p.body)).toBe(200);
      const plan = managePreviewSchema.parse(p.body);
      const res = await h.apply(operation, {
        confirmText: plan.typedConfirmation ?? undefined,
        expectedStatements: plan.statements,
      });
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      return { plan, result: manageApplyResultSchema.parse(res.body) };
    },
    async objects(schema = h.schema): Promise<PgSchemaObjects> {
      const res = await request(h.ctx.app)
        .get(`/api/connections/${h.id}/manage/schemas/${schema}/objects`)
        .expect(200);
      return pgSchemaObjectsSchema.parse(res.body);
    },
    async sql(text: string, schema = h.schema) {
      const res = await request(h.ctx.app)
        .post(`/api/connections/${h.id}/databases/${schema}/sql/execute`)
        .send({ sql: text, executionId: randomUUID(), confirmWrite: true });
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      return res.body as { rows?: unknown[][] };
    },
    async setup() {
      h.ctx = createTestApp();
      h.id = await h.create(false);
      h.readOnlyId = await h.create(true);
      await h.run({ action: 'createSchema', name: h.schema });
    },
    async teardown() {
      for (const name of [h.schema, `${h.schema}_r`]) {
        await request(h.ctx.app)
          .post(`/api/connections/${h.id}/databases/public/sql/execute`)
          .send({
            sql: `DROP SCHEMA IF EXISTS "${name}" CASCADE`,
            executionId: randomUUID(),
            confirmWrite: true,
          });
      }
      await h.ctx.cleanup();
    },
  };
  return h;
}
