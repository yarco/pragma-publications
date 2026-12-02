import test from 'node:test';
import assert from 'node:assert/strict';

import { sendHealthchecksPing } from '../lib/healthchecks-ping.mjs';

const response = status => ({ ok: status >= 200 && status < 300, status });

test('sendHealthchecksPing retries transient 5xx and 429 with linear backoff', async () => {
    const delays = [];
    let calls = 0;

    await sendHealthchecksPing('https://hc.example/ping', {
        fetchImpl: async () => {
            calls += 1;
            if (calls === 1) return response(429);
            if (calls === 2) return response(503);
            return response(200);
        },
        retries: 3,
        backoffMs: 500,
        sleepImpl: async ms => { delays.push(ms); }
    });

    assert.equal(calls, 3);
    assert.deepEqual(delays, [500, 1000]);
});

test('sendHealthchecksPing retries transport timeouts and surfaces timeout error when exhausted', async () => {
    const delays = [];
    let calls = 0;

    await assert.rejects(
        sendHealthchecksPing('https://hc.example/ping', {
            fetchImpl: async () => {
                calls += 1;
                const err = new Error('aborted');
                err.name = 'TimeoutError';
                throw err;
            },
            timeoutMs: 250,
            retries: 2,
            backoffMs: 100,
            sleepImpl: async ms => { delays.push(ms); }
        }),
        /timed out after 250ms/
    );

    assert.equal(calls, 2);
    assert.deepEqual(delays, [100]);
});

test('sendHealthchecksPing fails fast on non-retryable 4xx', async () => {
    let calls = 0;

    await assert.rejects(
        sendHealthchecksPing('https://hc.example/ping', {
            fetchImpl: async () => {
                calls += 1;
                return response(400);
            },
            retries: 3,
            sleepImpl: async () => { throw new Error('must not retry 400'); }
        }),
        /HTTP 400/
    );

    assert.equal(calls, 1);
});
