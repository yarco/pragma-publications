#!/usr/bin/env node

import { execFileSync, spawnSync } from "node:child_process";
import { writeFailureReport, buildFailureReport } from "../lib/failure-report.mjs";
import { FAILURE_STAGES } from "../lib/config.mjs";

const productionBranch = "main";
const COMMIT_SHA_RE = /^[0-9a-f]{40}$/i;

function git(...args) {
  return execFileSync("git", args, {
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024,
    timeout: 30_000,
    killSignal: "SIGTERM",
  }).trim();
}

async function main() {
  const isCI = !!process.env.WORKERS_CI;

  const branch = isCI ? process.env.WORKERS_CI_BRANCH : git("symbolic-ref", "--quiet", "--short", "HEAD");
  if (!branch) {
    throw new Error("Could not determine branch (WORKERS_CI_BRANCH is empty or symbolic-ref failed)");
  }

  // Deploy-hook builds pass the branch name ("main") in WORKERS_CI_COMMIT_SHA
  // rather than a commit hash, while HEAD in the cloned checkout always
  // resolves to the exact 40-char commit SHA.
  const head = git("rev-parse", "HEAD");
  if (!COMMIT_SHA_RE.test(head)) {
    throw new Error(`Could not determine Git commit SHA (HEAD resolved to ${head || "empty"})`);
  }

  if (isCI) {
    const ciCommit = process.env.WORKERS_CI_COMMIT_SHA?.trim();
    if (ciCommit && COMMIT_SHA_RE.test(ciCommit) && ciCommit.toLowerCase() !== head.toLowerCase()) {
      throw new Error(`refusing mismatched CI checkout: WORKERS_CI_COMMIT_SHA ${ciCommit} != HEAD ${head}`);
    }
  }

  const status = git("status", "--porcelain", "--untracked-files=all");

  let remoteHead = head;
  if (!isCI) {
    remoteHead = git("ls-remote", "--exit-code", "origin", `refs/heads/${productionBranch}`).split(/\s+/)[0];
  }

  if (branch !== productionBranch) {
    throw new Error(`refusing deploy from ${branch}; production is ${productionBranch}`);
  }
  if (status) throw new Error(`refusing deploy with source or unexpected asset changes:\n${status}`);
  if (head !== remoteHead) {
    throw new Error(`refusing unpushed or stale source: HEAD ${head} != origin/${productionBranch} ${remoteHead}`);
  }

  const result = spawnSync(
    isCI ? "node_modules/.bin/wrangler" : "wrangler-as",
    [
      ...(!isCI ? ["yarcoh"] : []),
      "deploy",
      "--strict",
      "--tag",
      `git-${head}`,
      "--message",
      `pragma-publications@${head} (${branch}, ${isCI ? "Workers Builds" : "local"})`,
    ],
    { stdio: "inherit", timeout: 5 * 60 * 1000, killSignal: "SIGTERM" },
  );
  
  if (result.error) throw new Error(`wrangler deploy failed: ${result.error.message}`);
  if (result.status !== 0) throw new Error(`wrangler deploy failed with exit ${result.status}`);
  console.log(`DEPLOYED pragma-publications from pushed commit ${head}`);
}

main().catch(async (error) => {
  console.error(`[deploy] failed: ${error.stack || error.message}`);
  await writeFailureReport(buildFailureReport({
    stage: FAILURE_STAGES.DEPLOY,
    reason: 'deploy-committed threw',
    error
  }));
  process.exitCode = 1;
});
