const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const { EXIT } = require("../src/cli/errors");
const { sha256, parseSingleJson, startHarness } = require("./cli-helpers");

test("downy add --wait --json downloads with Range support and matching SHA-256", async (t) => {
  const { root, fixtures, runCli } = await startHarness(t);
  const customDir = path.join(root, "custom-out");
  fs.mkdirSync(customDir, { recursive: true });

  const res = await runCli([
    "add",
    `${fixtures.base}/fast.bin`,
    "--dir",
    customDir,
    "--name",
    "custom-fast.bin",
    "--connections",
    "4",
    "--limit",
    "2M",
    "--wait",
    "--json",
  ]);

  assert.equal(res.code, EXIT.OK, res.stderr);
  assert.equal(res.stderr, "");
  const json = parseSingleJson(res.stdout, "stdout");
  assert.equal(json.state, "done");
  assert.equal(json.bytesDone, fixtures.fastBuf.length);
  assert.equal(json.bytesTotal, fixtures.fastBuf.length);
  assert.equal(json.maxConnections, 4);
  assert.equal(json.limit, 2 * 1024 * 1024);
  assert.equal(json.resumable, true);
  assert.equal(json.filename, "custom-fast.bin");
  assert.ok(json.path);
  assert.equal(path.basename(json.path), "custom-fast.bin");
  assert.equal(path.dirname(path.resolve(json.path)), path.resolve(customDir));

  const fileBytes = fs.readFileSync(json.path);
  assert.equal(sha256(fileBytes), fixtures.fastHash);
  assert.ok(fixtures.rangesFor("/fast.bin").length >= 1, "Expected Range requests for /fast.bin");
});

test("auto-JSON when stdout is piped, --no-json override, and list filtering", async (t) => {
  const { fixtures, runCli } = await startHarness(t);

  const addRes = await runCli([
    "add",
    `${fixtures.base}/fast.bin`,
    "--name",
    "listed-fast.bin",
    "--wait",
    "--json",
  ]);
  assert.equal(addRes.code, EXIT.OK, addRes.stderr);
  const added = parseSingleJson(addRes.stdout);

  const listAuto = await runCli(["list"]);
  assert.equal(listAuto.code, EXIT.OK, listAuto.stderr);
  assert.equal(listAuto.stderr, "");
  const listJson = parseSingleJson(listAuto.stdout);
  assert.ok(Array.isArray(listJson));
  const entry = listJson.find((d) => d.id === added.id);
  assert.ok(entry);
  for (const key of ["state", "bytesDone", "bytesTotal", "speed", "eta", "path"]) {
    assert.ok(Object.prototype.hasOwnProperty.call(entry, key), `Missing key ${key}`);
  }
  assert.equal(entry.state, "done");

  const statusAuto = await runCli(["status", added.id]);
  assert.equal(statusAuto.code, EXIT.OK, statusAuto.stderr);
  assert.equal(statusAuto.stderr, "");
  const statusJson = parseSingleJson(statusAuto.stdout);
  assert.equal(statusJson.id, added.id);
  assert.equal(statusJson.state, "done");

  const statusHuman = await runCli(["status", added.id, "--no-json"]);
  assert.equal(statusHuman.code, EXIT.OK, statusHuman.stderr);
  assert.equal(statusHuman.stderr, "");
  assert.match(statusHuman.stdout, /^ID:/m);
  assert.match(statusHuman.stdout, /^State:/m);
  assert.match(statusHuman.stdout, /^Progress:/m);
  assert.match(statusHuman.stdout, /^Path:/m);

  const doneFiltered = await runCli(["list", "--status", "done", "--limit", "1", "--json"]);
  assert.equal(doneFiltered.code, EXIT.OK, doneFiltered.stderr);
  const doneRows = parseSingleJson(doneFiltered.stdout);
  assert.equal(doneRows.length, 1);
  assert.equal(doneRows[0].state, "done");

  const pausedFiltered = await runCli(["list", "--status", "paused", "--json"]);
  assert.equal(pausedFiltered.code, EXIT.OK, pausedFiltered.stderr);
  const pausedRows = parseSingleJson(pausedFiltered.stdout);
  assert.deepEqual(pausedRows, []);
});

test("pause, resume, and wait complete a slow download with matching SHA-256", async (t) => {
  const { fixtures, runCli } = await startHarness(t);

  const addRes = await runCli([
    "add",
    `${fixtures.base}/slow.bin`,
    "--connections",
    "2",
    "--limit",
    "128K",
    "--json",
  ]);
  assert.equal(addRes.code, EXIT.OK, addRes.stderr);
  const added = parseSingleJson(addRes.stdout);

  let current = added;
  const deadline = Date.now() + 10000;
  while (Date.now() < deadline) {
    const stRes = await runCli(["status", added.id, "--json"]);
    assert.equal(stRes.code, EXIT.OK, stRes.stderr);
    current = parseSingleJson(stRes.stdout);
    if (current.state === "downloading" && current.bytesDone > 0) break;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  assert.equal(current.state, "downloading", `Expected downloading state, got ${current.state}`);

  const pauseRes = await runCli(["pause", added.id, "--json"]);
  assert.equal(pauseRes.code, EXIT.OK, pauseRes.stderr);
  const paused = parseSingleJson(pauseRes.stdout);
  assert.equal(paused.state, "paused");

  const statusPausedRes = await runCli(["status", added.id, "--json"]);
  assert.equal(statusPausedRes.code, EXIT.OK, statusPausedRes.stderr);
  assert.equal(parseSingleJson(statusPausedRes.stdout).state, "paused");

  const resumeRes = await runCli(["resume", added.id, "--json"]);
  assert.equal(resumeRes.code, EXIT.OK, resumeRes.stderr);
  const resumed = parseSingleJson(resumeRes.stdout);
  assert.equal(resumed.id, added.id);

  const waitRes = await runCli(["wait", added.id, "--timeout", "30", "--json"]);
  assert.equal(waitRes.code, EXIT.OK, waitRes.stderr);
  const done = parseSingleJson(waitRes.stdout);
  assert.equal(done.state, "done");
  assert.equal(done.bytesDone, fixtures.slowBuf.length);

  assert.equal(sha256(fs.readFileSync(done.path)), fixtures.slowHash);
  const slowRanges = fixtures.rangesFor("/slow.bin");
  assert.ok(slowRanges.length >= 2, `Expected multiple Range requests for /slow.bin, got ${slowRanges.join(", ")}`);
  assert.ok(slowRanges.some((r) => !r.startsWith("bytes=0-")), `Expected a non-zero Range resume header, got ${slowRanges.join(", ")}`);
});
