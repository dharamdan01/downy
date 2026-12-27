// Loaded into Downy's main process by downy-verify.mjs with electron --require. It gives the download
// schedule a clock that `downy-verify.mjs clock` can move, so a check doesn't wait for the start time.
// Only the scheduler sees it. Downloads, the windows and the 60 s countdown stay on real time.
const fs = require("fs");
const path = require("path");
const Module = require("module");

const FILE = process.env.DOWNY_VERIFY_CLOCK;

// The file holds how many milliseconds the clock is ahead. Without it the clock is right.
function ahead() {
  try {
    return Number(fs.readFileSync(FILE, "utf8")) || 0;
  } catch {
    return 0;
  }
}

const TARGET = path.join(process.cwd(), "src", "main", "scheduler.js").toLowerCase();
const load = Module._load;
Module._load = function (request, parent, isMain) {
  const exports = load.call(this, request, parent, isMain);
  if (Module._resolveFilename(request, parent, isMain).toLowerCase() !== TARGET || exports.Scheduler.moved) return exports;
  exports.Scheduler = class extends exports.Scheduler {
    static moved = true;

    constructor(options) {
      super({ ...options, now: () => Date.now() + ahead() });
      this._watched = () => this.tick();
      fs.watchFile(FILE, { interval: 100, persistent: false }, this._watched);
    }

    // The countdown window compares the end with the real time.
    _startCountdown() {
      super._startCountdown(Date.now());
    }

    close() {
      fs.unwatchFile(FILE, this._watched);
      super.close();
    }
  };
  return exports;
};
