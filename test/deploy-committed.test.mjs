import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const deployScript = fileURLToPath(new URL("../scripts/deploy-committed.mjs", import.meta.url));

function git(cwd, ...args) {
  return execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
}

async function makeDeployRepo(t) {
  const repo = await fs.mkdtemp(path.join(os.tmpdir(), "pragma-deploy-repo-"));
  const remote = await fs.mkdtemp(path.join(os.tmpdir(), "pragma-deploy-remote-"));
  const bin = await fs.mkdtemp(path.join(os.tmpdir(), "pragma-deploy-bin-"));
  t.after(() => Promise.all([
    fs.rm(repo, { recursive: true, force: true }),
    fs.rm(remote, { recursive: true, force: true }),
    fs.rm(bin, { recursive: true, force: true }),
  ]));

  git(repo, "init", "-b", "main");
  git(repo, "config", "user.name", "Pragma test");
  git(repo, "config", "user.email", "pragma-test@example.invalid");
  await fs.mkdir(path.join(repo, "dist"));
  // Mirror the repository: the three generated artifacts are gitignored, so
  // they can never dirty the tree, while any other file under dist/ stays
  // visible to `git status` and blocks the deploy.
  await fs.writeFile(
    path.join(repo, ".gitignore"),
    "dist/getPublications.js\ndist/publications.json\ndist/status.json\nnode_modules/\n",
  );
  await Promise.all([
    fs.writeFile(path.join(repo, "source.mjs"), "export const value = 1;\n"),
    fs.writeFile(path.join(repo, "dist/getPublications.js"), "old js\n"),
    fs.writeFile(path.join(repo, "dist/publications.json"), "{}\n"),
    fs.writeFile(path.join(repo, "dist/status.json"), "{}\n"),
  ]);
  git(repo, "add", ".");
  git(repo, "commit", "-m", "fixture");
  git(remote, "init", "--bare");
  git(repo, "remote", "add", "origin", remote);
  git(repo, "push", "-u", "origin", "main");

  await fs.mkdir(path.join(repo, "node_modules/.bin"), { recursive: true });
  for (const wrangler of [path.join(bin, "wrangler-as"), path.join(repo, "node_modules/.bin/wrangler")]) {
    await fs.writeFile(wrangler, '#!/bin/sh\nprintf "%s\\n" "$@"\n');
    await fs.chmod(wrangler, 0o755);
  }
  return { repo, bin };
}

function runDeploy(repo, bin, env = {}) {
  return spawnSync(process.execPath, [deployScript], {
    cwd: repo,
    encoding: "utf8",
    env: { ...process.env, WORKERS_CI: "", PATH: `${bin}:${process.env.PATH ?? ""}`, ...env },
  });
}

test("ignored generated artifacts do not block deploy", async (t) => {
  const { repo, bin } = await makeDeployRepo(t);
  await fs.writeFile(path.join(repo, "dist/getPublications.js"), "fresh js\n");
  await fs.writeFile(path.join(repo, "dist/status.json"), '{"fresh":true}\n');

  const result = runDeploy(repo, bin);

  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /^yarcoh\ndeploy\n/m);
  assert.match(result.stdout, /\(main, local\)/);
  assert.match(result.stdout, /DEPLOYED pragma-publications from pushed commit/);
});

test("Workers Builds uses locked Wrangler without a local OAuth profile", async (t) => {
  const { repo, bin } = await makeDeployRepo(t);
  await fs.rm(path.join(bin, "wrangler-as"));
  const head = git(repo, "rev-parse", "HEAD");
  git(repo, "remote", "set-url", "origin", "https://ci:dummy-build-secret@github.com/example/project.git?token=dummy-query-secret");
  const result = runDeploy(repo, bin, {
    WORKERS_CI: "1",
    WORKERS_CI_BRANCH: "main",
    WORKERS_CI_COMMIT_SHA: head,
  });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /^deploy\n/m);
  assert.doesNotMatch(result.stdout, /yarcoh/);
  assert.match(result.stdout, /\(main, Workers Builds\)/);
  assert.ok(result.stdout.includes(`--message\npragma-publications@${head} (main, Workers Builds)\n`));
  assert.doesNotMatch(result.stdout + result.stderr, /dummy-build-secret|dummy-query-secret|github\.com/);
});

test("REGRESSION: deploy-hook build stamps the real Git SHA even when WORKERS_CI_COMMIT_SHA is a branch name", async (t) => {
  const { repo, bin } = await makeDeployRepo(t);
  await fs.rm(path.join(bin, "wrangler-as"));
  const head = git(repo, "rev-parse", "HEAD");
  const result = runDeploy(repo, bin, {
    WORKERS_CI: "1",
    WORKERS_CI_BRANCH: "main",
    WORKERS_CI_COMMIT_SHA: "main",
  });
  assert.equal(result.status, 0, result.stderr);
  assert.ok(result.stdout.includes(`--tag\ngit-${head}\n`));
  assert.ok(result.stdout.includes(`--message\npragma-publications@${head} (main, Workers Builds)\n`));
  assert.doesNotMatch(result.stdout, /git-main|pragma-publications@main/);
});

test("CI deploy refuses a full WORKERS_CI_COMMIT_SHA that disagrees with HEAD", async (t) => {
  const { repo, bin } = await makeDeployRepo(t);
  await fs.rm(path.join(bin, "wrangler-as"));
  const wrongSha = "0".repeat(40);
  const result = runDeploy(repo, bin, {
    WORKERS_CI: "1",
    WORKERS_CI_BRANCH: "main",
    WORKERS_CI_COMMIT_SHA: wrongSha,
  });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /refusing mismatched CI checkout/);
});

test("deploy still rejects source changes", async (t) => {
  const { repo, bin } = await makeDeployRepo(t);
  await fs.writeFile(path.join(repo, "source.mjs"), "export const value = 2;\n");

  const result = runDeploy(repo, bin);

  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /refusing deploy with source or unexpected asset changes/);
  assert.match(result.stderr, /source\.mjs/);
});

test("deploy rejects unexpected files in dist", async (t) => {
  const { repo, bin } = await makeDeployRepo(t);
  await fs.writeFile(path.join(repo, "dist/unexpected.txt"), "do not deploy me\n");

  const result = runDeploy(repo, bin);

  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /dist\/unexpected\.txt/);
});
