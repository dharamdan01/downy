# Download scheduler

A download can go on the schedule instead of starting. The clock button in the composer turns schedule mode on for the next links, and the confirm window has a Schedule button. Scheduled rows say when they start, for example "Starts today at 09:48 PM", and so does the status header. Settings, Schedule has a start time, Repeat (Every day or Once), an optional stop time, and what to do when the scheduled downloads finish: nothing, Sleep or Shut down. Sleep and Shut down open a small countdown window with 60 seconds and a Cancel button.

## Sub-features

- `sched-composer` adds a pasted link to the schedule with the composer's clock button on.
- `sched-confirm` adds a Chrome handover to the schedule with the confirm window's Schedule button.
- `sched-start` starts the scheduled downloads at the start time, up to Downloads at the same time.
- `sched-stop` pauses them at the stop time and keeps their progress. Every day keeps them scheduled for the next start, Once leaves them paused.
- `sched-restart` picks the run up again after Downy restarts between the start and stop times.
- `sched-countdown` shows the countdown when the scheduled downloads finish. Cancel closes it and nothing happens.
- `sched-power` runs the action when the countdown runs out. In a verify run it only writes a line to `evidence/power.log`.

## How to get to it (user POV)

- Click the clock button left of the send button, then paste a link and press Enter.
- In the confirm window that a Chrome download opens, click Schedule.
- Click the sliders icon at the top right (Settings), then Schedule on the left.

## Driving it with downy-verify

Preconditions:

- Baseline from `README.md`. Every launch sets `DOWNY_FAKE_POWER=<run>/evidence/power.log`, so Sleep and Shut down never act on the machine.
- For `sched-stop` and `sched-restart`, set connections to 1 first (Settings, Speed, minus 7 times) so `slow.bin` runs for about 6 minutes.

- **Composer (`sched-composer`).** Run `$V click '#scheduleBtn'`, then `$V type '#url' "$B/file/slow.bin"` and `$V key Enter`. `#composerHint` reads "Adds to the schedule. Starts at ...". Wait for `document.querySelector("[data-status=scheduled]")?.innerText`, which reads "Starts tomorrow at 02:00 AM" with the default schedule. Take a shot.
- **Set the times.** Open Settings, `$V click '#setNav [data-page=schedule]'`, `$V click '#schStart'`, press ArrowLeft 3 times to reach the hour, then type the time with key presses, for example `0 9 4 8 P` for 21:48. Any time will do, since `$V clock` moves the schedule's clock to it. For a stop time, `$V click '#schStopOn'`, `$V click '#schStop'` and type it the same way. For Sleep, `$V click '#schAfter'`, `$V key ArrowDown`, `$V key Enter`. `downy.getSchedule()` and `data/schedule.json` hold the new values. Close Settings. The row now reads "Starts today at 09:48 PM", or "tomorrow" when that time already passed today.
- **Start (`sched-start`).** `$V clock 21:48` with the start time, then `$V wait 'downy.state().then(r => r.data.downloads.some(d => d.status === "downloading"))'` answers within a second.
- **Restart (`sched-restart`).** `$V restart` prints READY within a few seconds, the row goes back to downloading, and `$V serverlog slow.bin` shows a Range request that starts past 0.
- **Stop (`sched-stop`).** `$V clock <stop time>`, then wait for `status === "scheduled"`. With Every day the row reads "Starts tomorrow at ..." or names the date, and `downloaded` is above 0. Save it with `$V state --save after-stop`.
- **Countdown (`sched-countdown`).** Cancel the slow row, add `$B/file/small.bin` to the schedule, and turn the stop time off. `$V clock <start time>`, then wait for `downy.getSchedule().then(r => r.data.countdown)`. `$V shot countdown --target countdown` shows "Windows goes to sleep in 0:58". `$V click '#cancel' --target countdown` closes it, `countdown` is null, and `evidence/power.log` does not exist.
- **Confirm window (`sched-confirm`).** `$V api POST api/file '{"url":"'$B'/file/norange.bin","filename":"norange.bin"}'`, wait for `#title` with `--target prompt`, then `$V click '#schedule' --target prompt`. The new row is scheduled.
- **Power (`sched-power`).** `$V clock <start time>` and wait for the countdown, then wait about 60 s, which is real time, for `!r.data.countdown`. `evidence/power.log` holds one line, `sleep <time>`.

## Gotchas

- For a user the scheduler checks every 15 s and on every change to the list, so a start can come up to 15 s after the minute. In a verify run it checks every 0.25 s. After a change to that timer in `scheduler.js`, also run one start in the app without the skill's `clock.cjs`.
- `$V clock` only goes forward, and a time that already passed means the next day. The window's "today" and "tomorrow" follow the real date, so once the clock is a day or more ahead, rows name a weekday and date instead.
- The time fields use the Windows 12-hour layout here. Type digits and A or P with `$V key`, since `type` inserts text, which a time field ignores.
- Saving the schedule marks start times that already passed as handled. A start time set to the current minute does not fire until the next day.
- The composer's schedule mode lasts until the window reloads. After `$V restart` the clock button is off again.
- Start with Windows while downloads are scheduled only registers in an installed build, so a verify run never touches the login items.
