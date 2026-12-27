// Property tests for the download manager's saved list and queue. Each property states a rule that an earlier fix made true.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const fc = require("fast-check");
const { Manager } = require("../src/main/manager");

// A Manager on a fresh folder with downloads.json holding `saved` (a string is written as is).
async function withManager(saved, fn, settings = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "downy-props-"));
  const dataDir = path.join(root, "data");
  fs.mkdirSync(dataDir);
  if (saved !== undefined) fs.writeFileSync(path.join(dataDir, "downloads.json"), typeof saved === "string" ? saved : JSON.stringify(saved));
  const values = { downloadDir: path.join(root, "Downy"), connections: 4, maxActive: 3, organize: true, ...settings };
  const m = new Manager({ dataDir, cache: {}, settings: { get: () => values } });
  try {
    return await fn(m, dataDir);
  } finally {
    await m.shutdown();
    fs.rmSync(root, { recursive: true, force: true });
  }
}

const row = (id, extra = {}) => ({
  id, title: `${id}.bin`, filename: `${id}.bin`, kind: "file", source: "web", ext: "bin", status: "queued", mode: "segmented",
  streams: [{ role: "file", url: `https://example.com/${id}.bin`, headers: {}, size: 0, path: "", segments: null }],
  downloaded: 0, expected: 0, created: 1000, ...extra,
});

// a62d7ac: an update after shutdown reached the destroyed tray, and Downy never quit.
test("no update leaves the manager after shutdown, whatever is asked of it", async () => {
  const id = fc.constantFrom("j0", "j1", "j2", "missing");
  const op = fc.oneof(
    fc.tuple(fc.constant("pause"), id), fc.tuple(fc.constant("cancel"), id), fc.tuple(fc.constant("moveToTop"), id),
    fc.tuple(fc.constant("move"), id, id), fc.tuple(fc.constant("remove"), fc.array(id)), fc.tuple(fc.constant("clearFinished"), fc.constantFrom("done", "failed")),
  );
  await fc.assert(fc.asyncProperty(fc.array(op, { minLength: 1, maxLength: 6 }), fc.boolean(), async (ops, before) => {
    const saved = ["j0", "j1", "j2"].map((x, k) => row(x, { status: ["queued", "paused", "done"][k] }));
    await withManager(saved, async (m) => {
      const updates = [];
      // An action just before the quit leaves an update waiting in changed()'s 150 ms timer.
      if (before) m.pause("j0");
      await m.shutdown();
      m.on("update", () => updates.push(1));
      for (const [name, a, b] of ops) m[name](a, b);
      await new Promise((resolve) => setTimeout(resolve, 200));
      assert.equal(updates.length, 0);
    }, { maxActive: 0 });
  }), { numRuns: 15 });
});
