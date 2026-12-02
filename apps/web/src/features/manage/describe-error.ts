import { ApiClientError } from '@/api/client';
import { errorMessage } from '@/lib/errors';

/** The user-facing message of a failed request, with field issues spelled out. */
export function describeError(error: unknown): string {
  if (error instanceof ApiClientError && error.code === 'VALIDATION_FAILED') {
    const issues = (error.details as { issues?: { path: string; message: string }[] } | undefined)
      ?.issues;
    if (issues && issues.length > 0) {
      return issues
        .map((i) => `${i.path.replace(/^operation\./, '') || 'request'}: ${i.message}`)
        .join('; ');
    }
  }
  return errorMessage(error);
}
