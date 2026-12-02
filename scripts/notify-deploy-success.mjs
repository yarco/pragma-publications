#!/usr/bin/env node
// Sends the ONLY status-changing ping the freshness check ever receives.
// It runs after `wrangler deploy` has completed, so a success ping always means
// a new version is live.

import { sendHealthchecksPing } from '../lib/healthchecks-ping.mjs';

const pingUrl = process.env.HEALTHCHECKS_PING_URL?.replace(/\/+$/, '');
const buildUuid = process.env.WORKERS_CI_BUILD_UUID;

if (!pingUrl) {
    console.error('[deploy] HEALTHCHECKS_PING_URL build secret is not configured');
    process.exitCode = 1;
} else if (!buildUuid) {
    console.error('[deploy] WORKERS_CI_BUILD_UUID is not available');
    process.exitCode = 1;
} else {
    const url = `${pingUrl}?rid=${encodeURIComponent(buildUuid)}`;
    try {
        // Bounded with transient retries: a hung monitor must not hold a
        // completed deploy open, and a single 5xx blip must not drop a real
        // freshness success ping.
        await sendHealthchecksPing(url, { method: 'GET' });
        console.log(`[deploy] build ${buildUuid} deployed; success ping accepted`);
    } catch (error) {
        console.error(`[deploy] success ping failed: ${error.message}`);
        process.exitCode = 1;
    }
}
