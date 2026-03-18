import { logEvent, toPublicErrorMessage } from './observability';

type RetryReason = 'timeout' | 'network-error';

export class UpstreamFetchError extends Error {
  readonly reason: RetryReason;

  constructor(message: string, reason: RetryReason) {
    super(message);
    this.name = 'UpstreamFetchError';
    this.reason = reason;
  }
}

type RetryableFetchOptions = {
  provider: string;
  operation: string;
  timeoutMs: number;
  retries: number;
  retryDelayMs: number;
  requestId?: string;
  retryableStatuses?: number[];
};

const defaultRetryableStatuses = [408, 425, 429, 500, 502, 503, 504];

const wait = (delayMs: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, delayMs);
  });

const toRetryDelayMs = (baseDelayMs: number, attempt: number): number => Math.max(0, baseDelayMs * attempt);

export const fetchWithTimeoutAndRetry = async (
  url: string,
  init: RequestInit,
  options: RetryableFetchOptions
): Promise<Response> => {
  const retryableStatuses = new Set(options.retryableStatuses ?? defaultRetryableStatuses);
  const maxAttempts = Math.max(1, options.retries + 1);

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    const timeoutController = new AbortController();
    const timeoutHandle = setTimeout(() => {
      timeoutController.abort();
    }, options.timeoutMs);

    try {
      const response = await fetch(url, {
        ...init,
        signal: timeoutController.signal
      });

      if (retryableStatuses.has(response.status) && attempt < maxAttempts) {
        if (response.body) {
          try {
            await response.body.cancel();
          } catch (_error) {
            // best effort body cancellation before retry
          }
        }

        logEvent(
          'provider.request.retry',
          {
            provider: options.provider,
            operation: options.operation,
            requestId: options.requestId,
            attempt,
            maxAttempts,
            statusCode: response.status,
            reason: 'retryable-status'
          },
          'warn'
        );
        await wait(toRetryDelayMs(options.retryDelayMs, attempt));
        continue;
      }

      return response;
    } catch (error) {
      const isAbortError = error instanceof Error && error.name === 'AbortError';
      if (attempt < maxAttempts) {
        logEvent(
          'provider.request.retry',
          {
            provider: options.provider,
            operation: options.operation,
            requestId: options.requestId,
            attempt,
            maxAttempts,
            reason: isAbortError ? 'timeout' : 'network-error',
            errorMessage: error instanceof Error ? error.message : 'unknown-error'
          },
          'warn'
        );
        await wait(toRetryDelayMs(options.retryDelayMs, attempt));
        continue;
      }

      if (isAbortError) {
        throw new UpstreamFetchError(
          `${options.operation} timed out after ${options.timeoutMs}ms.`,
          'timeout'
        );
      }

      throw new UpstreamFetchError(
        `${options.operation} failed due to a network error: ${toPublicErrorMessage(
          error instanceof Error ? error.message : String(error),
          'unknown-network-error'
        )}`,
        'network-error'
      );
    } finally {
      clearTimeout(timeoutHandle);
    }
  }

  throw new UpstreamFetchError(`${options.operation} failed after retry attempts.`, 'network-error');
};
