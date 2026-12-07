import {
  resolveRequest,
  type KarenRequestDraft,
  type KarenResolvedRequest,
  type KarenSendInput,
  type KarenSendResult,
} from '@jarvis/shared';
import { karenSendInputSchema, type karenResolveInputSchema } from '@jarvis/shared';
import type { z } from 'zod';
import type { Logger } from '../lib/logger.js';
import type { SecretBox } from '../security/secret-box.js';
import { KarenStore } from './karen-store.js';
import { sendRequest } from './karen-sender.js';

/** At most this many requests in flight at once (they are cancellable). */
const MAX_IN_FLIGHT = 32;

/**
 * K.A.R.E.N., the API playground. Sends requests on the server (no browser CORS
 * limits), resolves `{{variables}}` from environments whose secrets never leave
 * the server, and keeps collections and a history.
 */
export class KarenService {
  readonly store: KarenStore;
  private readonly inFlight = new Map<string, AbortController>();

  constructor(
    readonly dataDir: string,
    readonly secretBox: SecretBox,
    readonly logger: Logger,
  ) {
    this.store = new KarenStore(dataDir, secretBox);
  }

  /** The request as it would be sent. Secret values are masked unless `reveal`. */
  resolve(input: z.output<typeof karenResolveInputSchema>): KarenResolvedRequest {
    return resolveRequest(input.request, this.store.lookup(input.environmentId, !input.reveal));
  }

  async send(rawInput: KarenSendInput): Promise<KarenSendResult> {
    const input = karenSendInputSchema.parse(rawInput);
    const draft: KarenRequestDraft = input.request;
    const actual = resolveRequest(draft, this.store.lookup(input.environmentId));
    const shown = resolveRequest(draft, this.store.lookup(input.environmentId, true));

    if (this.inFlight.size >= MAX_IN_FLIGHT) {
      return {
        historyId: null,
        sentAt: new Date().toISOString(),
        resolved: shown,
        response: null,
        error: {
          code: 'INVALID_REQUEST',
          message: 'Too many requests are running; wait for some to finish',
        },
      };
    }
    const controller = new AbortController();
    this.inFlight.get(input.requestId)?.abort();
    this.inFlight.set(input.requestId, controller);
    const sentAt = new Date().toISOString();
    let outcome;
    try {
      outcome = await sendRequest(actual, {
        timeoutMs: draft.settings.timeoutMs,
        followRedirects: draft.settings.followRedirects,
        signal: controller.signal,
      });
    } finally {
      if (this.inFlight.get(input.requestId) === controller) this.inFlight.delete(input.requestId);
    }

    let historyId: string | null = null;
    if (input.record) {
      historyId = this.store.addHistory({
        sentAt,
        name: draft.name,
        method: draft.method,
        url: shown.url,
        status: outcome.response?.status ?? null,
        error: outcome.error?.message ?? null,
        durationMs: outcome.response?.timings.totalMs ?? null,
        size: outcome.response?.size ?? null,
        environmentId: input.environmentId,
        request: draft,
        response: outcome.response,
      }).id;
    }
    return { historyId, sentAt, resolved: shown, response: outcome.response, error: outcome.error };
  }

  /** Cancels a request that is still running. False when it already finished. */
  cancel(requestId: string): boolean {
    const controller = this.inFlight.get(requestId);
    if (!controller) return false;
    controller.abort();
    return true;
  }

  async close(): Promise<void> {
    for (const controller of this.inFlight.values()) controller.abort();
    this.inFlight.clear();
  }
}
