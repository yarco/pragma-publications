import {
    MONITOR_PING_TIMEOUT_MS,
    MONITOR_PING_RETRIES,
    MONITOR_PING_BACKOFF_MS
} from './config.mjs';

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const isRetryableStatus = status => status === 429 || status >= 500;
const isTimeoutError = error => error?.name === 'TimeoutError' || error?.name === 'AbortError';

/**
 * Send a bounded Healthchecks ping with retries on transient 429/5xx/network
 * faults. Non-retryable 4xx responses fail immediately.
 */
export async function sendHealthchecksPing(url, {
    method = 'GET',
    headers = undefined,
    body = undefined,
    fetchImpl = fetch,
    timeoutMs = MONITOR_PING_TIMEOUT_MS,
    retries = MONITOR_PING_RETRIES,
    backoffMs = MONITOR_PING_BACKOFF_MS,
    sleepImpl = sleep
} = {}) {
    const attempts = Math.max(1, retries);
    let lastError;

    for (let attempt = 1; attempt <= attempts; attempt += 1) {
        let retryable = true;

        try {
            const response = await fetchImpl(url, {
                method,
                headers,
                body,
                signal: AbortSignal.timeout(timeoutMs)
            });
            if (response.ok) return response;
            lastError = new Error(`Healthchecks.io returned HTTP ${response.status}`);
            retryable = isRetryableStatus(response.status);
        } catch (error) {
            lastError = isTimeoutError(error)
                ? new Error(`timed out after ${timeoutMs}ms`)
                : error;
        }

        if (!retryable || attempt === attempts) break;
        if (backoffMs > 0) await sleepImpl(backoffMs * attempt);
    }

    throw lastError ?? new Error('Healthchecks.io ping failed');
}
