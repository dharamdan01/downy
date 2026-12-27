// Shared pieces for the CLI tests: a local API server on a free port, a file server and a way to run the CLI.

const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("crypto");
const fs = require("fs");
const http = require("http");
const net = require("net");
const os = require("os");
const path = require("path");
const { spawn } = require("child_process");
const { Manager } = require("../src/main/manager");
const { Settings } = require("../src/main/settings");

const APP_DIR = path.resolve(__dirname, "..");

const CLI_PATH = path.join(APP_DIR, "src", "cli", "downy.js");

let serverMod;

let apiPort;

function sha256(buf) {
  return crypto.createHash("sha256").update(buf).digest("hex");
}

function deterministicBuffer(size, seed = 0x5a) {
  const buf = Buffer.allocUnsafe(size);
  let state = seed >>> 0;
  for (let i = 0; i < size; i += 1) {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    buf[i] = (state >>> 24) & 0xff;
  }
  return buf;
}

// The API server reads its port once, so a test file keeps one port and binds it again for each test.
// Test files run at the same time. Each starts looking at its own place, below the ports the system
// hands out for listen(0), so no other test can take the port in between.
async function freePort() {
  for (let port = 20000 + (process.pid % 12000); ; port += 1) {
    const s = net.createServer();
    const free = await new Promise((resolve) => {
      s.once("error", () => resolve(false));
      s.listen(port, "127.0.0.1", () => resolve(true));
    });
    if (!free) continue;
    await new Promise((resolve) => s.close(resolve));
    return port;
  }
}

function parseSingleJson(text, label = "output") {
  const trimmed = text.trim();
  assert.ok(trimmed.length > 0, `Expected non-empty JSON ${label}`);
  return JSON.parse(trimmed);
}

function assertErrorJson(res, expectedExit, expectedCode) {
  assert.equal(res.code, expectedExit, `Expected exit ${expectedExit}, got ${res.code} (stderr: ${res.stderr})`);
  assert.equal(res.stdout, "", `Expected empty stdout on failure, got: ${res.stdout}`);
  const payload = parseSingleJson(res.stderr, "stderr");
  assert.equal(payload.code, expectedCode);
  assert.equal(payload.exitCode, expectedExit);
  assert.equal(typeof payload.error, "string");
  assert.ok(payload.error.length > 0);
  return payload;
}

function runProcess(command, args, { env, cwd = APP_DIR, timeoutMs = 45000 } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd,
      env,
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });
    const outChunks = [];
    const errChunks = [];
    let settled = false;

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      child.kill();
      reject(new Error(`Process timed out after ${timeoutMs}ms: ${command} ${args.join(" ")}`));
    }, timeoutMs);

    child.stdout.on("data", (chunk) => outChunks.push(chunk));
    child.stderr.on("data", (chunk) => errChunks.push(chunk));
    child.on("error", (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(err);
    });
    child.on("close", (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({
        code: code ?? -1,
        stdout: Buffer.concat(outChunks).toString("utf8"),
        stderr: Buffer.concat(errChunks).toString("utf8"),
      });
    });
  });
}

async function startFixtureServer() {
  const fastBuf = deterministicBuffer(512 * 1024, 17);
  const slowBuf = deterministicBuffer(512 * 1024, 99);
  const htmlBuf = Buffer.from("<html>hi</html>", "utf8");
  const fastHash = sha256(fastBuf);
  const slowHash = sha256(slowBuf);

  const requests = [];
  const fullUrls = [];
  const rangesByPath = new Map();

  function recordRequest(p, req) {
    requests.push({ method: req.method, path: p, url: req.url, range: req.headers.range || null });
    fullUrls.push(req.url);
    if (req.headers.range) {
      if (!rangesByPath.has(p)) rangesByPath.set(p, []);
      rangesByPath.get(p).push(req.headers.range);
    }
  }

  function sendThrottled(req, res, body, chunkSize, delayMs) {
    let offset = 0;
    let timer = null;
    const stop = () => {
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
    };
    req.on("close", stop);
    res.on("close", stop);

    const pump = () => {
      if (res.destroyed || res.writableEnded) return;
      const end = Math.min(offset + chunkSize, body.length);
      const chunk = body.subarray(offset, end);
      offset = end;
      if (offset >= body.length) {
        res.end(chunk);
        return;
      }
      res.write(chunk);
      timer = setTimeout(pump, delayMs);
    };
    pump();
  }

  function serveBuffer(req, res, buf, { type = "application/octet-stream", throttle = null } = {}) {
    const baseHeaders = {
      "Content-Type": type,
      "Accept-Ranges": "bytes",
    };

    const rangeHeader = req.headers.range;
    const match = typeof rangeHeader === "string" ? /^bytes=(\d*)-(\d*)$/.exec(rangeHeader.trim()) : null;
    if (match && (match[1] !== "" || match[2] !== "")) {
      let start;
      let end;
      if (match[1] === "") {
        const suffix = Number(match[2]);
        start = Math.max(0, buf.length - suffix);
        end = buf.length - 1;
      } else {
        start = Number(match[1]);
        end = match[2] === "" ? buf.length - 1 : Math.min(Number(match[2]), buf.length - 1);
      }

      if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || start >= buf.length || start > end) {
        res.writeHead(416, { "Content-Range": `bytes */${buf.length}` });
        res.end();
        return;
      }

      const slice = buf.subarray(start, end + 1);
      res.writeHead(206, {
        ...baseHeaders,
        "Content-Range": `bytes ${start}-${end}/${buf.length}`,
        "Content-Length": slice.length,
      });
      if (req.method === "HEAD") {
        res.end();
        return;
      }
      if (throttle) {
        sendThrottled(req, res, slice, throttle.chunkSize, throttle.delayMs);
        return;
      }
      res.end(slice);
      return;
    }

    res.writeHead(200, {
      ...baseHeaders,
      "Content-Length": buf.length,
    });
    if (req.method === "HEAD") {
      res.end();
      return;
    }
    if (throttle) {
      sendThrottled(req, res, buf, throttle.chunkSize, throttle.delayMs);
      return;
    }
    res.end(buf);
  }

  const server = http.createServer((req, res) => {
    const p = req.url.split("?")[0];
    recordRequest(p, req);

    if (p === "/fast.bin") {
      serveBuffer(req, res, fastBuf);
      return;
    }
    if (p === "/slow.bin") {
      serveBuffer(req, res, slowBuf, { throttle: { chunkSize: 16 * 1024, delayMs: 60 } });
      return;
    }
    if (p === "/webpage") {
      res.writeHead(200, {
        "Content-Type": "text/html; charset=utf-8",
        "Content-Length": htmlBuf.length,
      });
      res.end(req.method === "HEAD" ? undefined : htmlBuf);
      return;
    }
    res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
    res.end(req.method === "HEAD" ? undefined : "Not Found");
  });

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();

  return {
    base: `http://127.0.0.1:${port}`,
    fastBuf,
    slowBuf,
    fastHash,
    slowHash,
    requests,
    fullUrls,
    rangesFor: (p) => rangesByPath.get(p) || [],
    close: () => new Promise((resolve) => {
      server.closeAllConnections();
      server.close(resolve);
    }),
  };
}

async function startHarness(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "downy-cli-test-"));
  const userDataDir = path.join(root, "userData");
  const downloadDir = path.join(root, "downloads");
  fs.mkdirSync(userDataDir, { recursive: true });
  fs.mkdirSync(downloadDir, { recursive: true });

  const token = crypto.randomBytes(16).toString("hex");
  fs.writeFileSync(path.join(userDataDir, "api-token"), token, "utf8");

  const settings = new Settings(userDataDir);
  settings.set({
    downloadDir,
    connections: 4,
    maxActive: 3,
    organize: false,
    confirm: false,
    warnDuplicates: false,
    showOnStart: false,
  });

  const manager = new Manager({ dataDir: userDataDir, cache: {}, settings });
  const fixtures = await startFixtureServer();
  const apiServer = await serverMod.startServer({
    token,
    extensionVersion: "0.0.0",
    settings,
    tools: { status: () => ({ ytdlp: null, ffmpeg: null, jsRuntime: null }) },
    cache: {},
    manager,
    prompts: {},
    actions: {
      show: () => {},
      reveal: () => {},
      extensionSeen: () => {},
      playlist: () => {},
      grab: () => {},
    },
  });

  t.after(async () => {
    await new Promise((resolve) => {
      apiServer.closeAllConnections();
      apiServer.close(resolve);
    });
    await manager.shutdown();
    await fixtures.close();
    fs.rmSync(root, { recursive: true, force: true });
  });

  const runCli = (args, { env = {}, cwd = APP_DIR } = {}) => {
    const childEnv = {
      ...process.env,
      DOWNY_PORT: String(apiPort),
      DOWNY_USER_DATA: userDataDir,
      DOWNY_NO_AUTOSTART: "1",
      ...env,
    };
    return runProcess(process.execPath, [CLI_PATH, ...args], { env: childEnv, cwd });
  };

  return { root, userDataDir, downloadDir, token, port: apiPort, manager, settings, fixtures, runCli };
}

test.before(async () => {
  apiPort = await freePort();
  process.env.DOWNY_PORT = String(apiPort);
  serverMod = require("../src/main/server");
});

module.exports = { APP_DIR, sha256, freePort, parseSingleJson, assertErrorJson, runProcess, startHarness };
