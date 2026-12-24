/** A clock the tests move by hand. */
export class FakeClock {
  time = 0;
  timers = new Map();
  nextId = 1;

  env = {
    now: () => this.time,
    setTimer: (fn, ms) => { this.timers.set(this.nextId, { at: this.time + ms, fn }); return this.nextId++; },
    clearTimer: (id) => this.timers.delete(id),
  };

  advance(ms) {
    const end = this.time + ms;
    for (;;) {
      const due = [...this.timers].filter(([, t]) => t.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
      if (!due) break;
      this.timers.delete(due[0]);
      this.time = due[1].at;
      due[1].fn();
    }
    this.time = end;
  }
}
