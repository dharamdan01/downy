// Loaded into Downy's main process by downy-verify.mjs with electron --require. It gives the download
// schedule a clock that `downy-verify.mjs clock` can move, so a check doesn't wait for the start time.
// Only the scheduler sees it. Downloads, the windows and the 60 s countdown stay on real time.
const fs = require("fs");
const Module = require("module");

// Holds how many milliseconds the schedule's clock is ahead. The clock command changes it.
const FILE = process.env.DOWNY_VERIFY_CLOCK;

let last = 0;
function ahead() {
  try {
    const text = fs.readFileSync(FILE, "utf8");
    if (text) last = Number(text);
  } catch {}
  return last; // the last good value while the file is being written
}

const load = Module._load;
Module._load = function (request, ...rest) {
  const exports = load.call(this, request, ...rest);
  if (request !== "./scheduler" || !exports.Scheduler) return exports;
  Module._load = load;
  exports.Scheduler = class extends exports.Scheduler {
    constructor(options) {
      const now = () => Date.now() + ahead();
      // The app's own timer notices a moved clock, only more often than its usual 15 s.
      super({ ...options, now, every: 250 });
      if (this.now !== now) throw new Error("clock.cjs no longer fits Scheduler in src/main/scheduler.js");
      // The clock command refuses to run without this file, which shows that the scheduler has the clock.
      if (!fs.existsSync(FILE)) fs.writeFileSync(FILE, "0");
    }

    // The countdown window compares the end with the real time.
    _startCountdown(t) {
      super._startCountdown(t - ahead());
    }
  };
  return exports;
};
