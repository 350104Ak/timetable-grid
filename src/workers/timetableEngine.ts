/**
 * Timetable engine (pure, no DOM / worker APIs, so it can be tested in Node).
 *
 * 1. Places every lesson with an ejection search: an unplaced lesson goes into its cheapest
 *    cell, the lessons in its way are taken out and placed again. Lessons that are hard to
 *    place gain weight, so the search works its way out of dead ends.
 * 2. Strict / normal mode never breaks a teacher rule. Flexible mode may exceed Max / Day by
 *    one and fall one below Minimum / Day, and only where that is needed.
 * 3. If errors remain, the best timetable found is still returned, with a list of changes.
 *    The list is read off a complete timetable that was actually built with those changes.
 */
import type { Institution, PlacementHint, SolveReport, SolveResult, TimetableSlot, UnplacedLesson } from '../types/timetable';

export interface EngineHooks {
  /** Called regularly; lets the caller yield to its event loop. */
  tick?: () => Promise<void> | void;
  shouldStop?: () => boolean;
  onProgress?: (placed: number, total: number, phase: string) => void;
}

export interface EngineInput {
  institution: Institution;
  lockedSlots: TimetableSlot[];
  /** Placement to start from; whatever no longer fits is placed again. */
  hint?: PlacementHint[];
  flexibleMode: boolean;
  seed: number;
  maxMs: number;
}

const NO_LIMIT = 9999;
/** How far flexible mode may go beyond Max / Day and below Minimum / Day. */
const FLEX_SLACK = 1;
/** Give up on a search phase after this long without any improvement. */
const STALL_MS = 3500;

interface Session {
  alloc: number;
  index: number;
  len: number;
  classes: number[];
  teachers: number[];
  subject: number;
  starts: number[];
}

interface Limits {
  maxDay: number[];
  maxWeek: number[];
  maxConsec: number[];
  minDay: number[];
  teacherOff: Uint8Array;
  subjectOff: Uint8Array;
}

interface Model {
  D: number;
  P: number;
  cells: number;
  teaching: boolean[];
  sessions: Session[];
  /** teacher * D + day -> 1 when Minimum / Day applies on that day. */
  activeDay: Uint8Array;
  base: Limits;
}

interface Snapshot {
  pos: Int32Array;
  unplaced: number;
  deficit: number;
}

type Change =
  | { kind: 'maxDay' | 'maxWeek' | 'maxConsec' | 'minDay'; teacher: number; value: number; by: number }
  | { kind: 'teacherOff'; teacher: number; cell: number }
  | { kind: 'subjectOff'; subject: number; cell: number }
  | { kind: 'unplaced'; alloc: number; periods: number };

const cloneLimits = (l: Limits): Limits => ({
  maxDay: [...l.maxDay],
  maxWeek: [...l.maxWeek],
  maxConsec: [...l.maxConsec],
  minDay: [...l.minDay],
  teacherOff: l.teacherOff.slice(),
  subjectOff: l.subjectOff.slice(),
});

function buildModel(inst: Institution): Model {
  const cfg = inst.config as unknown as Record<string, unknown>;
  const periods = inst.config.periods;
  const D = inst.config.workingDays.length;
  const P = periods.length;
  const cells = D * P;
  const teaching = periods.map((p) => p.kind !== 'break');
  const half = inst.config.halfDayStartPeriod ?? 0;
  const classIdx = new Map(inst.classes.map((c, i) => [c.id, i]));
  const teacherIdx = new Map(inst.teachers.map((t, i) => [t.id, i]));
  const subjectIdx = new Map(inst.subjects.map((s, i) => [s.id, i]));
  const batchClass = new Map(inst.subBatches.map((b) => [b.id, b.classId]));

  const classOffCells = (cfg.classOffCells ?? {}) as Record<string, number[]>;
  const classOff = inst.classes.map((c) => new Set(classOffCells[c.id] ?? []));
  const subjectOffCells = (cfg.subjectOffCells ?? {}) as Record<string, number[]>;
  const subjectOff = new Uint8Array(inst.subjects.length * cells);
  inst.subjects.forEach((s, i) => {
    for (const c of subjectOffCells[s.id] ?? []) subjectOff[i * cells + c] = 1;
  });
  const teacherOff = new Uint8Array(inst.teachers.length * cells);
  inst.teachers.forEach((t, i) => {
    for (let d = 0; d < D; d++)
      for (let p = 0; p < P; p++) if (t.availability?.[d]?.[p] === false) teacherOff[i * cells + d * P + p] = 1;
  });

  const minById = (cfg.minPeriodsPerDayByTeacher ?? {}) as Record<string, number>;
  const lim = (v: number): number => (v > 0 ? v : NO_LIMIT);
  const base: Limits = {
    maxDay: inst.teachers.map((t) => lim(t.maxPeriodsPerDay)),
    maxWeek: inst.teachers.map((t) => lim(t.maxPeriodsPerWeek)),
    maxConsec: inst.teachers.map((t) => lim(t.maxConsecutivePeriods)),
    minDay: inst.teachers.map((t) => minById[t.id] ?? 0),
    teacherOff,
    subjectOff,
  };

  const sessions: Session[] = [];
  const teaches = new Set<number>();
  inst.allocations.forEach((a, alloc) => {
    const classes = new Set<number>();
    for (const id of a.target.classIds) if (classIdx.has(id)) classes.add(classIdx.get(id)!);
    for (const id of a.target.subBatchIds) {
      const c = classIdx.get(batchClass.get(id) ?? '');
      if (c !== undefined) classes.add(c);
    }
    if (classes.size === 0) return;
    const teachers = a.teacherIds.map((id) => teacherIdx.get(id)).filter((i): i is number => i !== undefined);
    teachers.forEach((t) => teaches.add(t));
    const block = Math.max(1, a.blockSize || 1);
    for (let left = a.periodsPerWeek, index = 0; left > 0; index++) {
      const len = Math.min(block, left);
      left -= len;
      const starts: number[] = [];
      for (let d = 0; d < D; d++) {
        for (let p = 0; p + len <= P; p++) {
          if (len > 1 && p < half && p + len > half) continue;
          let ok = true;
          for (let q = p; q < p + len && ok; q++) {
            ok = teaching[q] && ![...classes].some((c) => classOff[c].has(d * P + q));
          }
          if (ok) starts.push(d * P + p);
        }
      }
      sessions.push({
        alloc,
        index,
        len,
        classes: [...classes],
        teachers,
        subject: subjectIdx.get(a.subjectId) ?? -1,
        starts,
      });
    }
  });

  const activeDay = new Uint8Array(inst.teachers.length * D);
  for (const t of teaches) {
    for (let cell = 0; cell < cells; cell++) {
      if (teacherOff[t * cells + cell] || !teaching[cell % P]) continue;
      if (classOff.some((off) => !off.has(cell))) activeDay[t * D + Math.floor(cell / P)] = 1;
    }
  }
  return { D, P, cells, teaching, sessions, activeDay, base };
}

/** Periods that can never be placed under `lim`, whatever the arrangement. */
function lowerBound(m: Model, lim: Limits): number {
  const byClass = new Map<number, { need: number; open: Set<number> }>();
  const byTeacher = new Map<number, { need: number; open: Set<number> }>();
  const add = (map: typeof byClass, key: number, s: Session, off: (cell: number) => boolean): void => {
    const e = map.get(key) ?? { need: 0, open: new Set<number>() };
    e.need += s.len;
    for (const st of s.starts) for (let c = st; c < st + s.len; c++) if (!off(c)) e.open.add(c);
    map.set(key, e);
  };
  let shared = false;
  for (const s of m.sessions) {
    if (s.classes.length > 1 || s.teachers.length > 1) shared = true;
    for (const c of s.classes) add(byClass, c, s, () => false);
    for (const t of s.teachers) add(byTeacher, t, s, (c) => lim.teacherOff[t * m.cells + c] === 1);
  }
  const classShort = [...byClass.values()].map((e) => Math.max(0, e.need - e.open.size));
  const teacherShort = [...byTeacher].map(([t, e]) => {
    let cap = 0;
    for (let d = 0; d < m.D; d++) {
      let day = 0;
      let run = 0;
      for (let p = 0; p < m.P; p++) {
        if (!e.open.has(d * m.P + p)) run = 0;
        else if (run >= lim.maxConsec[t]) run = 0;
        else {
          run++;
          day++;
        }
      }
      cap += Math.min(day, lim.maxDay[t]);
    }
    return Math.max(0, e.need - Math.min(cap, lim.maxWeek[t]));
  });
  const total = (list: number[]): number =>
    shared ? Math.max(0, ...list) : list.reduce((a, b) => a + b, 0);
  return Math.max(total(classShort), total(teacherShort));
}

class Search {
  m: Model;
  lim: Limits;
  /** Limits may be raised up to these while searching (equal to `lim` = never). */
  cap: Limits;
  canOpenOff = false;
  price = 4;
  pos: Int32Array;
  clsAt: Int32Array;
  tchAt: Int32Array;
  day: Int32Array;
  week: Int32Array;
  fixed: Uint8Array;
  weight: Float64Array;
  tabu: Map<number, number> = new Map();
  allocDay: Map<number, number> = new Map();
  iter = 0;
  rngState: number;
  eject: number[] = [];

  constructor(m: Model, lim: Limits, cap: Limits, seed: number, fixed: Uint8Array) {
    this.m = m;
    this.lim = cloneLimits(lim);
    this.cap = cap;
    this.rngState = seed >>> 0 || 1;
    const nC = 1 + Math.max(-1, ...m.sessions.flatMap((s) => s.classes));
    const nT = m.base.maxDay.length;
    this.pos = new Int32Array(m.sessions.length).fill(-1);
    this.clsAt = new Int32Array(nC * m.cells).fill(-1);
    this.tchAt = new Int32Array(nT * m.cells).fill(-1);
    this.day = new Int32Array(nT * m.D);
    this.week = new Int32Array(nT);
    this.fixed = fixed;
    this.weight = new Float64Array(m.sessions.length).fill(1);
  }

  rand(): number {
    this.rngState = (this.rngState + 0x6d2b79f5) | 0;
    let t = Math.imul(this.rngState ^ (this.rngState >>> 15), 1 | this.rngState);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }

  private mark(s: number, start: number, on: boolean): void {
    const { cells, D, P, sessions } = this.m;
    const ses = sessions[s];
    const v = on ? s : -1;
    for (let c = start; c < start + ses.len; c++) {
      for (const k of ses.classes) this.clsAt[k * cells + c] = v;
      for (const t of ses.teachers) this.tchAt[t * cells + c] = v;
    }
    const d = Math.floor(start / P);
    const delta = on ? ses.len : -ses.len;
    for (const t of ses.teachers) {
      this.day[t * D + d] += delta;
      this.week[t] += delta;
    }
    const key = ses.alloc * D + d;
    this.allocDay.set(key, (this.allocDay.get(key) ?? 0) + (on ? 1 : -1));
    this.pos[s] = on ? start : -1;
  }

  place(s: number, start: number): void {
    this.mark(s, start, true);
  }
  remove(s: number): void {
    this.mark(s, this.pos[s], false);
  }

  /** Cheapest removable lesson of teacher t on a day (day < 0: in the whole week). */
  private cheapest(t: number, d: number): number {
    const { cells, P } = this.m;
    const from = d < 0 ? 0 : d * P;
    const to = d < 0 ? cells : from + P;
    let best = -1;
    let bestW = Infinity;
    for (let c = from; c < to; c++) {
      const s = this.tchAt[t * cells + c];
      if (s < 0 || this.fixed[s] || this.eject.includes(s)) continue;
      const w = this.weight[s] + this.rand() * 0.5;
      if (w < bestW) {
        bestW = w;
        best = s;
      }
    }
    return best;
  }

  /**
   * Cost of putting session s at `start`; Infinity when impossible. Leaves the lessons that
   * must go in `this.eject`. Raising a limit costs `price`, if `cap` allows it.
   */
  cost(s: number, start: number): number {
    const { cells, D, P, sessions, activeDay, teaching } = this.m;
    const ses = sessions[s];
    const end = start + ses.len;
    const d = Math.floor(start / P);
    const ej = (this.eject = [] as number[]);
    let pay = 0;
    for (let c = start; c < end; c++) {
      if (ses.subject >= 0 && this.lim.subjectOff[ses.subject * cells + c]) {
        if (!this.canOpenOff) return Infinity;
        pay += this.price;
      }
      for (const k of ses.classes) {
        const o = this.clsAt[k * cells + c];
        if (o >= 0 && !ej.includes(o)) ej.push(o);
      }
      for (const t of ses.teachers) {
        if (this.lim.teacherOff[t * cells + c]) {
          if (!this.canOpenOff) return Infinity;
          pay += this.price;
        }
        const o = this.tchAt[t * cells + c];
        if (o >= 0 && !ej.includes(o)) ej.push(o);
      }
    }
    for (const e of ej) if (this.fixed[e]) return Infinity;

    for (const t of ses.teachers) {
      const load = (weekly: boolean): number => {
        let n = (weekly ? this.week[t] : this.day[t * D + d]) + ses.len;
        for (const e of ej) {
          if (!sessions[e].teachers.includes(t)) continue;
          if (weekly || Math.floor(this.pos[e] / P) === d) n -= sessions[e].len;
        }
        return n;
      };
      for (const weekly of [false, true]) {
        const limit = (weekly ? this.lim.maxWeek : this.lim.maxDay)[t];
        const cap = (weekly ? this.cap.maxWeek : this.cap.maxDay)[t];
        let n = load(weekly);
        while (n > limit) {
          const victim = this.cheapest(t, weekly ? -1 : d);
          if (n <= cap && (victim < 0 || this.weight[victim] > this.price)) {
            pay += this.price;
            break;
          }
          if (victim < 0) return Infinity;
          ej.push(victim);
          n = load(weekly);
        }
      }
      const limit = this.lim.maxConsec[t];
      if (limit < NO_LIMIT) {
        const busy = (c: number): boolean => {
          if (c >= start && c < end) return true;
          const o = this.tchAt[t * cells + c];
          return o >= 0 && !ej.includes(o);
        };
        for (;;) {
          let lo = start;
          let hi = end;
          while (lo - 1 >= d * P && teaching[(lo - 1) % P] && busy(lo - 1)) lo--;
          while (hi < (d + 1) * P && teaching[hi % P] && busy(hi)) hi++;
          if (hi - lo <= limit) break;
          let victim = -1;
          let w = Infinity;
          for (let c = Math.max(lo, start - limit); c < Math.min(hi, end + limit); c++) {
            if (c >= start && c < end) continue;
            const o = this.tchAt[t * cells + c];
            const ow = this.weight[o] + this.rand() * 0.5;
            if (!this.fixed[o] && ow < w) {
              w = ow;
              victim = o;
            }
          }
          if (hi - lo <= this.cap.maxConsec[t] && (victim < 0 || w > this.price)) {
            pay += this.price;
            break;
          }
          if (victim < 0) return Infinity;
          ej.push(victim);
        }
      }
      if (activeDay[t * D + d] && this.day[t * D + d] < this.lim.minDay[t]) pay -= 0.8;
    }

    let total = pay + 0.3 * (this.allocDay.get(ses.alloc * D + d) ?? 0);
    for (const e of ej) {
      total += this.weight[e];
      const ed = Math.floor(this.pos[e] / P);
      for (const t of sessions[e].teachers) {
        if (activeDay[t * D + ed] && this.day[t * D + ed] <= this.lim.minDay[t]) total += 0.8;
      }
    }
    return total;
  }

  /** Raises the limits that the current placement of s goes beyond. */
  private settle(s: number): void {
    if (this.cap === this.lim) return;
    const { cells, D, P, sessions } = this.m;
    const ses = sessions[s];
    const start = this.pos[s];
    const d = Math.floor(start / P);
    for (let c = start; c < start + ses.len; c++) {
      if (ses.subject >= 0) this.lim.subjectOff[ses.subject * cells + c] = 0;
      for (const t of ses.teachers) this.lim.teacherOff[t * cells + c] = 0;
    }
    for (const t of ses.teachers) {
      this.lim.maxDay[t] = Math.max(this.lim.maxDay[t], this.day[t * D + d]);
      this.lim.maxWeek[t] = Math.max(this.lim.maxWeek[t], this.week[t]);
      this.lim.maxConsec[t] = Math.max(this.lim.maxConsec[t], this.longestRun(t, d));
    }
  }

  longestRun(t: number, d: number): number {
    const { cells, P, teaching } = this.m;
    let best = 0;
    let run = 0;
    for (let p = 0; p < P; p++) {
      run = teaching[p] && this.tchAt[t * cells + d * P + p] >= 0 ? run + 1 : 0;
      best = Math.max(best, run);
    }
    return best;
  }

  deficits(): { t: number; d: number; by: number }[] {
    const { D, activeDay } = this.m;
    const out: { t: number; d: number; by: number }[] = [];
    this.lim.minDay.forEach((min, t) => {
      if (min <= 0) return;
      for (let d = 0; d < D; d++) {
        const by = min - this.day[t * D + d];
        if (activeDay[t * D + d] && by > 0) out.push({ t, d, by });
      }
    });
    return out;
  }

  /** Loads positions, leaving out whatever does not fit the current limits. */
  load(pos: Int32Array): void {
    for (const pass of [1, 0]) {
      for (let s = 0; s < pos.length; s++) {
        if (pos[s] < 0 || this.pos[s] >= 0 || this.fixed[s] !== pass) continue;
        if (pass === 1 || (this.cost(s, pos[s]) < Infinity && this.eject.length === 0)) {
          this.place(s, pos[s]);
          this.settle(s);
        }
      }
    }
  }

  private insert(s: number, onlyDay = -1): number[] | null {
    const { P, cells, sessions } = this.m;
    let best = Infinity;
    let bestStart = -1;
    let bestEject: number[] = [];
    for (const st of sessions[s].starts) {
      if (onlyDay >= 0 && Math.floor(st / P) !== onlyDay) continue;
      let c = this.cost(s, st) + this.rand() * 0.2;
      if ((this.tabu.get(s * cells + st) ?? 0) > this.iter) c += 3;
      if (c < best) {
        best = c;
        bestStart = st;
        bestEject = this.eject;
      }
    }
    if (bestStart < 0) return null;
    for (const e of bestEject) {
      this.tabu.set(e * cells + this.pos[e], this.iter + 5 + Math.floor(this.rand() * 15));
      this.remove(e);
    }
    this.place(s, bestStart);
    this.settle(s);
    if (bestEject.length > 0) this.weight[s] += 1;
    return bestEject;
  }

  async run(
    deadline: number,
    target: number,
    hooks: EngineHooks,
    phase: string,
  ): Promise<Snapshot> {
    const { D, P, sessions } = this.m;
    const queue: number[] = [];
    let missing = 0;
    for (let s = 0; s < sessions.length; s++) {
      if (this.pos[s] >= 0) continue;
      missing += sessions[s].len;
      queue.push(s);
    }
    // Most constrained lessons first.
    queue.sort((a, b) => sessions[b].starts.length - sessions[a].starts.length || a - b);
    const hasMin = this.lim.minDay.some((v) => v > 0);
    const measure = (): number => (hasMin ? this.deficits().reduce((a, x) => a + x.by, 0) : 0);
    let best: Snapshot = { pos: this.pos.slice(), unplaced: missing, deficit: measure() };
    let nextTick = Date.now() + 40;
    let lastGain = Date.now();

    while (best.unplaced > target || best.deficit > 0) {
      if ((++this.iter & 15) === 0) {
        const now = Date.now();
        const gap = best.unplaced - target;
        // Nearly there: worth searching longer.
        const patience = gap > 0 && gap <= 3 ? 3 * STALL_MS : STALL_MS;
        if (now > deadline || now - lastGain > patience) break;
        if (now > nextTick) {
          hooks.onProgress?.(sessions.length - queue.length, sessions.length, phase);
          await hooks.tick?.();
          nextTick = Date.now() + 40;
          if (hooks.shouldStop?.()) break;
        }
      }
      let s: number;
      let onlyDay = -1;
      if (missing > target && queue.length > 0) {
        const i = this.rand() < 0.5 ? queue.length - 1 : Math.floor(this.rand() * queue.length);
        s = queue[i];
        queue.splice(i, 1);
      } else {
        // Everything is placed: move a lesson into a day that is below Minimum / Day.
        const list = this.deficits();
        if (list.length === 0) break;
        const { t, d } = list[Math.floor(this.rand() * list.length)];
        const mine: number[] = [];
        for (let x = 0; x < sessions.length; x++) {
          if (this.pos[x] < 0 || this.fixed[x] || !sessions[x].teachers.includes(t)) continue;
          const xd = Math.floor(this.pos[x] / P);
          if (xd === d) continue;
          const spare = !this.m.activeDay[t * D + xd] || this.day[t * D + xd] > this.lim.minDay[t];
          if (spare || this.rand() < 0.1) mine.push(x);
        }
        if (mine.length === 0) continue;
        s = mine[Math.floor(this.rand() * mine.length)];
        this.tabu.set(s * this.m.cells + this.pos[s], this.iter + 10);
        this.remove(s);
        missing += sessions[s].len;
        onlyDay = d;
      }
      const out = this.insert(s, onlyDay) ?? (onlyDay >= 0 ? this.insert(s) : null);
      if (!out) {
        queue.unshift(s);
        continue;
      }
      missing -= sessions[s].len;
      for (const e of out) {
        queue.push(e);
        missing += sessions[e].len;
      }
      if (missing <= best.unplaced) {
        const deficit = measure();
        if (missing < best.unplaced || deficit < best.deficit) {
          best = { pos: this.pos.slice(), unplaced: missing, deficit };
          lastGain = Date.now();
        }
      }
    }
    return best;
  }

  /** Swaps lessons of one class to spread each subject over the week. Never breaks a rule. */
  async polish(deadline: number, hooks: EngineHooks): Promise<void> {
    const { D, P, sessions } = this.m;
    const spread = (): number => {
      let n = 0;
      for (const v of this.allocDay.values()) if (v > 1) n += (v - 1) * (v - 1);
      return n;
    };
    let current = spread();
    let deficit = this.deficits().reduce((a, x) => a + x.by, 0);
    for (let i = 1; Date.now() < deadline && current > 0; i++) {
      if (i % 2000 === 0) {
        await hooks.tick?.();
        if (hooks.shouldStop?.()) return;
      }
      const a = Math.floor(this.rand() * sessions.length);
      if (this.pos[a] < 0 || this.fixed[a]) continue;
      const A = sessions[a];
      const from = this.pos[a];
      if ((this.allocDay.get(A.alloc * D + Math.floor(from / P)) ?? 0) < 2) continue;
      const to = A.starts[Math.floor(this.rand() * A.starts.length)];
      if (to === from) continue;
      const b = this.clsAt[A.classes[0] * this.m.cells + to];
      if (b >= 0 && (b === a || this.fixed[b] || sessions[b].len !== A.len || this.pos[b] !== to)) continue;
      this.remove(a);
      if (b >= 0) this.remove(b);
      const undo = (): void => {
        this.place(a, from);
        if (b >= 0) this.place(b, to);
      };
      if (this.cost(a, to) === Infinity || this.eject.length > 0) {
        undo();
        continue;
      }
      this.place(a, to);
      if (b >= 0) {
        if (!sessions[b].starts.includes(from) || this.cost(b, from) === Infinity || this.eject.length > 0) {
          this.remove(a);
          undo();
          continue;
        }
        this.place(b, from);
      }
      const next = spread();
      const nextDeficit = this.deficits().reduce((x, y) => x + y.by, 0);
      if (next <= current && nextDeficit <= deficit) {
        current = next;
        deficit = nextDeficit;
      } else {
        this.remove(a);
        if (b >= 0) this.remove(b);
        undo();
      }
    }
  }
}

/** What has to change in `base` so that the placement `pos` breaks no rule. */
function changesFor(m: Model, base: Limits, pos: Int32Array, fixed: Uint8Array): Change[] {
  const v = new Search(m, base, base, 1, fixed);
  pos.forEach((p, s) => p >= 0 && v.place(s, p));
  const out: Change[] = [];
  base.maxDay.forEach((_, t) => {
    let day = 0;
    let run = 0;
    let low = Infinity;
    for (let d = 0; d < m.D; d++) {
      day = Math.max(day, v.day[t * m.D + d]);
      run = Math.max(run, v.longestRun(t, d));
      if (m.activeDay[t * m.D + d]) low = Math.min(low, v.day[t * m.D + d]);
    }
    const over = (kind: 'maxDay' | 'maxWeek' | 'maxConsec', value: number): void => {
      if (value > base[kind][t]) out.push({ kind, teacher: t, value, by: value - base[kind][t] });
    };
    over('maxDay', day);
    over('maxConsec', run);
    over('maxWeek', v.week[t]);
    if (low < base.minDay[t]) out.push({ kind: 'minDay', teacher: t, value: low, by: base.minDay[t] - low });
    for (let c = 0; c < m.cells; c++) {
      if (base.teacherOff[t * m.cells + c] && v.tchAt[t * m.cells + c] >= 0) {
        out.push({ kind: 'teacherOff', teacher: t, cell: c });
      }
    }
  });
  const seen = new Set<number>();
  const left = new Map<number, number>();
  m.sessions.forEach((s, i) => {
    if (pos[i] < 0) {
      left.set(s.alloc, (left.get(s.alloc) ?? 0) + s.len);
      return;
    }
    if (s.subject < 0) return;
    for (let c = pos[i]; c < pos[i] + s.len; c++) {
      const key = s.subject * m.cells + c;
      if (base.subjectOff[key] && !seen.has(key)) {
        seen.add(key);
        out.push({ kind: 'subjectOff', subject: s.subject, cell: c });
      }
    }
  });
  for (const [alloc, periods] of left) out.push({ kind: 'unplaced', alloc, periods });
  return out;
}

const changeCost = (list: Change[]): number =>
  list.reduce((n, c) => {
    if (c.kind === 'unplaced') return n + 1.5 * c.periods;
    return n + 1 + ('by' in c ? 0.1 * c.by : 0);
  }, 0);

function applyChanges(m: Model, base: Limits, list: Change[]): Limits {
  const lim = cloneLimits(base);
  for (const c of list) {
    if (c.kind === 'teacherOff') lim.teacherOff[c.teacher * m.cells + c.cell] = 0;
    else if (c.kind === 'subjectOff') lim.subjectOff[c.subject * m.cells + c.cell] = 0;
    else if (c.kind !== 'unplaced') lim[c.kind][c.teacher] = c.value;
  }
  return lim;
}

async function findPlan(
  m: Model,
  base: Limits,
  start: Int32Array,
  fixed: Uint8Array,
  seed: number,
  deadline: number,
  hooks: EngineHooks,
): Promise<{ changes: Change[]; pos: Int32Array }> {
  const nT = base.maxDay.length;
  const open = cloneLimits(base);
  open.maxDay = new Array(nT).fill(NO_LIMIT);
  open.maxWeek = new Array(nT).fill(NO_LIMIT);
  open.maxConsec = new Array(nT).fill(NO_LIMIT);
  const physical = cloneLimits(open);
  physical.teacherOff.fill(0);
  physical.subjectOff.fill(0);
  const floor = lowerBound(m, physical);
  const phase = 'Finding the changes that fix it';

  let best = changesFor(m, base, start, fixed);
  let bestPos = start;
  const stopped = (): boolean => Date.now() > deadline || Boolean(hooks.shouldStop?.());
  for (let round = 0, idle = 0; !stopped() && best.length > 0 && idle < 4; round++, idle++) {
    const s = new Search(m, base, open, seed + 101 * round, fixed);
    s.canOpenOff = true;
    s.price = [4, 2, 8, 1.5][round % 4];
    s.load(round % 3 === 2 ? start.map((p, i) => (fixed[i] ? p : -1)) : start);
    let pos = (await s.run(Math.min(deadline, Date.now() + 1500), floor, hooks, phase)).pos;
    let list = changesFor(m, base, pos, fixed);

    // Take changes back one at a time for as long as a complete timetable remains.
    let improved = true;
    while (improved && !stopped()) {
      improved = false;
      for (const c of [...list].sort(() => s.rand() - 0.5)) {
        if (stopped()) break;
        const options: Change[][] = [list.filter((x) => x !== c)];
        if ('by' in c && c.by > 1) {
          const step = c.kind === 'minDay' ? 1 : -1;
          options.push(list.map((x) => (x === c ? { ...c, value: c.value + step, by: c.by - 1 } : x)));
        }
        for (const option of options) {
          const lim = applyChanges(m, base, option);
          const allowed = option.reduce((n, x) => n + (x.kind === 'unplaced' ? x.periods : 0), 0);
          const probe = new Search(m, lim, lim, seed + 7 * ++s.iter, fixed);
          probe.load(pos);
          const got = await probe.run(Math.min(deadline, Date.now() + 300), allowed, hooks, phase);
          if (got.unplaced > allowed || got.deficit > 0) continue;
          const next = changesFor(m, base, got.pos, fixed);
          if (changeCost(next) >= changeCost(list)) continue;
          list = next;
          pos = got.pos;
          improved = true;
          break;
        }
        if (improved) break;
      }
    }
    if (changeCost(list) < changeCost(best)) {
      best = list;
      bestPos = pos;
      idle = -1;
    }
  }
  return { changes: best, pos: bestPos };
}

export async function solveTimetable(input: EngineInput, hooks: EngineHooks = {}): Promise<SolveResult> {
  const t0 = Date.now();
  const { institution: inst, flexibleMode, seed, maxMs } = input;
  const m = buildModel(inst);
  const days = inst.config.workingDays;
  const warnings: string[] = [];
  const fixed = new Uint8Array(m.sessions.length);
  const pinned = new Int32Array(m.sessions.length).fill(-1);

  // Booked lessons stay where they are, as long as they break no rule themselves.
  {
    const pins = new Search(m, m.base, m.base, seed, fixed);
    const taken = new Set<string>();
    let skipped = 0;
    for (const slot of input.lockedSlots) {
      const at = Number(slot.day) * m.P + Number(slot.startPeriod);
      const same = `${slot.allocationId}@${at}`;
      if (taken.has(same)) continue;
      const s = m.sessions.findIndex(
        (x, i) => pins.pos[i] < 0 && inst.allocations[x.alloc].id === slot.allocationId && x.starts.includes(at),
      );
      if (s < 0 || pins.cost(s, at) === Infinity || pins.eject.length > 0) {
        skipped++;
        continue;
      }
      pins.place(s, at);
      pinned[s] = at;
      taken.add(same);
    }
    pinned.forEach((p, s) => p >= 0 && (fixed[s] = 1));
    if (skipped > 0) {
      warnings.push(`${skipped} booked slot(s) break a rule or no longer exist, so they were not kept in place.`);
    }
  }

  // Strict rules first, in every mode.
  let search = new Search(m, m.base, m.base, seed, fixed);
  const first = pinned.slice();
  for (const h of input.hint ?? []) {
    const at = h.day * m.P + h.startPeriod;
    const s = m.sessions.findIndex(
      (x, i) => first[i] < 0 && inst.allocations[x.alloc].id === h.allocationId && x.starts.includes(at),
    );
    if (s >= 0) first[s] = at;
  }
  search.load(first);
  const solveEnd = t0 + maxMs * (flexibleMode ? 0.3 : 0.5);
  let best = await search.run(solveEnd, lowerBound(m, m.base), hooks, flexibleMode ? 'Flexible Mode' : 'Solving');
  let base = m.base;
  const clean = (b: Snapshot): boolean => b.unplaced === 0 && b.deficit === 0;

  if (flexibleMode && !clean(best) && !hooks.shouldStop?.()) {
    const loose = cloneLimits(m.base);
    loose.maxDay = loose.maxDay.map((v) => (v < NO_LIMIT ? v + FLEX_SLACK : v));
    loose.minDay = loose.minDay.map((v) => Math.max(0, v - FLEX_SLACK));
    const from = cloneLimits(m.base);
    from.minDay = loose.minDay;
    base = loose;
    search = new Search(m, from, loose, seed + 1, fixed);
    search.load(best.pos);
    best = await search.run(t0 + maxMs * 0.55, lowerBound(m, loose), hooks, 'Flexible Mode');
  }

  {
    const limits = search.lim;
    search = new Search(m, limits, limits, seed + 2, fixed);
    best.pos.forEach((p, s) => p >= 0 && search.place(s, p));
    await search.polish(Date.now() + 700, hooks);
    best = { ...best, pos: search.pos.slice() };
  }

  const teacher = (t: number): string => inst.teachers[t]?.name ?? '?';
  const cellName = (c: number): string => `${days[Math.floor(c / m.P)]} ${inst.config.periods[c % m.P].label}`;
  const lesson = (alloc: number): { cls: string; subject: string; teachers: string } => {
    const a = inst.allocations[alloc];
    const s = m.sessions.find((x) => x.alloc === alloc)!;
    return {
      cls: s.classes.map((c) => inst.classes[c].name).join('+'),
      subject: inst.subjects.find((x) => x.id === a.subjectId)?.name ?? a.subjectId,
      teachers: s.teachers.map(teacher).join(', '),
    };
  };

  /* ---- errors in the returned timetable ---- */
  const errors: string[] = [];
  const unplaced: UnplacedLesson[] = [];
  const final = new Search(m, base, base, 1, fixed);
  best.pos.forEach((p, s) => p >= 0 && final.place(s, p));

  const blocker = (s: Session, start: number): string => {
    const d = Math.floor(start / m.P);
    for (const t of s.teachers) {
      const name = teacher(t);
      for (let c = start; c < start + s.len; c++) {
        const other = final.tchAt[t * m.cells + c];
        if (other >= 0) return `${name} ആ സമയം ${lesson(m.sessions[other].alloc).cls}-ൽ`;
        if (base.teacherOff[t * m.cells + c]) return `${name} ബ്ലോക്ക് ചെയ്തത്`;
      }
      if (final.day[t * m.D + d] + s.len > base.maxDay[t]) return `${name} Max / Day (${m.base.maxDay[t]}) തീർന്നു`;
      if (final.week[t] + s.len > base.maxWeek[t]) return `${name} Max / Week (${base.maxWeek[t]}) തീർന്നു`;
    }
    for (let c = start; c < start + s.len; c++) {
      if (s.subject >= 0 && base.subjectOff[s.subject * m.cells + c]) return 'ഈ subject-ന് ആ period അനുവദിച്ചിട്ടില്ല';
    }
    return `${s.teachers.map(teacher).join(', ')} Max Continuous കവിയും`;
  };

  const groups = new Map<number, number[]>();
  m.sessions.forEach((s, i) => {
    if (best.pos[i] < 0) groups.set(s.alloc, [...(groups.get(s.alloc) ?? []), i]);
  });
  for (const [alloc, list] of groups) {
    const s = m.sessions[list[0]];
    const free = s.starts.filter((st) =>
      s.classes.every((k) => {
        for (let c = st; c < st + s.len; c++) if (final.clsAt[k * m.cells + c] >= 0) return false;
        return true;
      }),
    );
    const l = lesson(alloc);
    const reason =
      free.length === 0
        ? `${l.cls}-ൽ ഒഴിവുള്ള period ഇല്ല`
        : free.slice(0, 6).map((st) => `${cellName(st)}: ${blocker(s, st)}`).join('; ') +
          (free.length > 6 ? '; …' : '');
    const count = list.reduce((n, i) => n + m.sessions[i].len, 0);
    errors.push(`${l.cls} · ${l.subject} (${l.teachers || 'teacher ഇല്ല'}): ${count} period വെക്കാൻ കഴിഞ്ഞില്ല — ${reason}.`);
    for (const i of list) {
      unplaced.push({
        allocationId: inst.allocations[alloc].id,
        sessionIndex: m.sessions[i].index,
        blockSize: m.sessions[i].len,
        reason,
      });
    }
  }
  const short = final.deficits();
  for (const x of short) {
    errors.push(
      `${teacher(x.t)}: ${days[x.d]} ${final.day[x.t * m.D + x.d]} period മാത്രം (Minimum / Day ${m.base.minDay[x.t]}).`,
    );
  }
  const noTeacher = inst.allocations
    .map((_, i) => i)
    .filter((i) => m.sessions.some((s) => s.alloc === i && s.teachers.length === 0));
  for (const i of noTeacher) errors.push(`${lesson(i).cls} · ${lesson(i).subject}: teacher-നെ assign ചെയ്തിട്ടില്ല.`);

  /* ---- what flexible mode loosened ---- */
  const loosened: string[] = [];
  if (base !== m.base) {
    m.base.maxDay.forEach((max, t) => {
      for (let d = 0; d < m.D; d++) {
        const n = final.day[t * m.D + d];
        if (n > max) loosened.push(`${teacher(t)}: ${days[d]} ${n} period (Max / Day ${max})`);
        else if (m.activeDay[t * m.D + d] && n < m.base.minDay[t] && n >= base.minDay[t]) {
          loosened.push(`${teacher(t)}: ${days[d]} ${n} period (Minimum / Day ${m.base.minDay[t]})`);
        }
      }
    });
  }

  /* ---- changes that remove every error ---- */
  const solutions: string[] = noTeacher.map(
    (i) => `${lesson(i).cls} · ${lesson(i).subject}: Assign Periods-ൽ teacher-നെ കൊടുക്കുക.`,
  );
  const hint: PlacementHint[] = [];
  if (!clean(best)) {
    const { changes, pos } = await findPlan(m, base, best.pos, fixed, seed + 3, t0 + maxMs, hooks);
    const limit = (v: number): string => (v >= NO_LIMIT ? 'No Limit' : String(v));
    pos.forEach((p, s) => {
      if (p < 0) return;
      const allocationId = inst.allocations[m.sessions[s].alloc].id;
      hint.push({ allocationId, day: Math.floor(p / m.P), startPeriod: p % m.P });
    });
    for (const c of changes) {
      if (c.kind === 'unplaced') {
        const l = lesson(c.alloc);
        const now = inst.allocations[c.alloc].periodsPerWeek;
        solutions.push(
          `${l.cls} · ${l.subject} (${l.teachers || 'teacher ഇല്ല'}): ആഴ്ചയിലെ period ${now} → ${now - c.periods} ആക്കുക.`,
        );
      } else if (c.kind === 'teacherOff') {
        solutions.push(`${teacher(c.teacher)}: ${cellName(c.cell)} ബ്ലോക്ക് മാറ്റി available ആക്കുക.`);
      } else if (c.kind === 'subjectOff') {
        solutions.push(`${inst.subjects[c.subject].name}: ${cellName(c.cell)} കൂടി അനുവദിക്കുക (Advanced → Blocking).`);
      } else {
        const label = { maxDay: 'Max / Day', maxWeek: 'Max / Week', maxConsec: 'Max Continuous', minDay: 'Minimum / Day' }[c.kind];
        // Flexible mode adds its own slack on top of the setting, so suggest the setting itself.
        const was = m.base[c.kind][c.teacher];
        const value = c.kind === 'minDay' ? was - c.by : was + c.by;
        solutions.push(
          `${teacher(c.teacher)}: ${label} ${limit(was)} → ${value > 0 ? value : 'No Limit'} ആക്കുക (Advanced → Concessions).`,
        );
      }
    }
  }

  const slots: TimetableSlot[] = [];
  m.sessions.forEach((s, i) => {
    if (best.pos[i] < 0) return;
    const a = inst.allocations[s.alloc];
    slots.push({
      id: `${a.id}#${s.index}`,
      allocationId: a.id,
      subjectId: a.subjectId,
      day: Math.floor(best.pos[i] / m.P),
      startPeriod: best.pos[i] % m.P,
      length: s.len,
      roomId: '',
      teacherIds: s.teachers.map((t) => inst.teachers[t].id),
      classIds: s.classes.map((c) => inst.classes[c].id),
      subBatchIds: [...a.target.subBatchIds],
      isLocked: fixed[i] === 1,
    });
  });

  const report: SolveReport = {
    errorCount: best.unplaced + short.length + noTeacher.length,
    errors,
    solutions,
    loosened,
    hint,
  };
  const totalPeriods = m.sessions.reduce((n, s) => n + s.len, 0);
  const elapsedMs = Date.now() - t0;
  return {
    status: report.errorCount === 0 ? 'complete' : 'partial',
    stoppedByUser: Boolean(hooks.shouldStop?.()),
    slots,
    unplaced,
    softScore: {
      evenDistribution: 0,
      gaps: 0,
      fatigue: 0,
      timeOfDay: 0,
      total: 0,
      raw: { duplicateDaySessions: 0, gapPeriods: 0, consecutiveOverflow: 0, windowMismatchPeriods: 0 },
    },
    stats: {
      totalSessions: m.sessions.length,
      placedSessions: slots.length,
      totalPeriods,
      placedPeriods: totalPeriods - best.unplaced,
      nodesVisited: search.iter,
      backtracks: 0,
      restarts: 0,
      annealIterations: 0,
      annealAccepted: 0,
      hardPhaseMs: elapsedMs,
      softPhaseMs: 0,
    },
    warnings,
    elapsedMs,
    report,
  };
}
