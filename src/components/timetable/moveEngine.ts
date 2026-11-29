/**
 * Pure rules for manual rescheduling. No React in here.
 *
 * The hard rules and soft-cost formulas MIRROR `workers/solver.worker.ts`. If you change a
 * constraint there, change it here too.
 *
 * A "unit" is what the user moves: one session, or ALL members of a parallel block session
 * (electives / lab rotations), which must stay synchronised.
 */
import type { ID, Institution, LessonAllocation, SoftScoreBreakdown, TimetableSlot } from '../../types/timetable';

export interface Unit {
  key: string;
  slots: TimetableSlot[];
  day: number;
  start: number;
  length: number;
  isLocked: boolean;
}

export type TargetStatus = 'current' | 'valid' | 'warning' | 'conflict';

export interface MoveEvaluation {
  status: TargetStatus;
  /** Why it is a conflict, or which soft preferences get worse. */
  reasons: string[];
  /** Change in weighted soft cost (negative = better). 0 for conflicts. */
  delta: number;
  /** The timetable after the move (only for valid / warning). */
  next?: TimetableSlot[];
}

export interface ChainStep {
  unitKey: string;
  label: string;
  from: { day: number; start: number };
  to: { day: number; start: number };
}

export interface SwapSuggestion {
  id: string;
  steps: ChainStep[];
  delta: number;
  next: TimetableSlot[];
}

export interface Model {
  inst: Institution;
  half: number;
  allocation: Map<ID, LessonAllocation>;
  teacherName: Map<ID, string>;
  teacherCode: Map<ID, string>;
  roomName: Map<ID, string>;
  subjectCode: Map<ID, string>;
  subjectName: Map<ID, string>;
  subjectColor: Map<ID, string>;
  /** Student keys occupied by each allocation (class ids and sub-batch ids). */
  studentKeys: Map<ID, string[]>;
  keyName: Map<string, string>;
  studentCount: Map<ID, number>;
  roomCandidates: Map<ID, ID[]>;
  maxPerDay: Map<ID, number>;
}

export function buildMoveModel(inst: Institution): Model {
  const batchesOfClass = new Map<ID, ID[]>(inst.classes.map((c) => [c.id, []]));
  for (const b of inst.subBatches) batchesOfClass.get(b.classId)?.push(b.id);
  const classes = new Map(inst.classes.map((c) => [c.id, c]));
  const batches = new Map(inst.subBatches.map((b) => [b.id, b]));
  const subjects = new Map(inst.subjects.map((s) => [s.id, s]));
  const hard = inst.constraints.hard;
  const days = Math.max(1, inst.config.workingDays.length);

  const model: Model = {
    inst,
    half: inst.config.halfDayStartPeriod,
    allocation: new Map(inst.allocations.map((a) => [a.id, a])),
    teacherName: new Map(inst.teachers.map((t) => [t.id, t.name])),
    teacherCode: new Map(inst.teachers.map((t) => [t.id, t.code])),
    roomName: new Map(inst.rooms.map((r) => [r.id, r.name])),
    subjectCode: new Map(inst.subjects.map((s) => [s.id, s.code])),
    subjectName: new Map(inst.subjects.map((s) => [s.id, s.name])),
    subjectColor: new Map(inst.subjects.map((s) => [s.id, s.color])),
    studentKeys: new Map(),
    keyName: new Map([...inst.classes, ...inst.subBatches].map((g) => [g.id, g.name])),
    studentCount: new Map(),
    roomCandidates: new Map(),
    maxPerDay: new Map(),
  };

  for (const al of inst.allocations) {
    const keys = new Set<string>();
    let count = 0;
    let homeRoom: ID | undefined;
    for (const cid of al.target.classIds) {
      keys.add(cid);
      for (const b of batchesOfClass.get(cid) ?? []) keys.add(b);
      count += classes.get(cid)?.studentCount ?? 0;
      if (al.target.classIds.length === 1) homeRoom = classes.get(cid)?.homeRoomId;
    }
    for (const bid of al.target.subBatchIds) {
      keys.add(bid);
      count += batches.get(bid)?.studentCount ?? 0;
      if (al.target.classIds.length === 0 && al.target.subBatchIds.length === 1) {
        homeRoom = classes.get(batches.get(bid)?.classId ?? '')?.homeRoomId;
      }
    }
    model.studentKeys.set(al.id, [...keys]);
    model.studentCount.set(al.id, count);

    const type = al.requiredRoomType ?? subjects.get(al.subjectId)?.requiredRoomType;
    const candidates =
      al.fixedRoomId !== undefined
        ? [al.fixedRoomId]
        : inst.rooms
            .filter((r) => (!hard.roomTypeMatch || r.type === type) && (!hard.roomCapacity || r.capacity >= count))
            .sort((a, b) => (a.id === homeRoom ? -1 : b.id === homeRoom ? 1 : a.capacity - b.capacity))
            .map((r) => r.id);
    model.roomCandidates.set(al.id, candidates);

    const sessions = al.periodsPerWeek / al.blockSize;
    model.maxPerDay.set(
      al.id,
      hard.sessionsPerDayLimit ? al.maxSessionsPerDay ?? Math.max(2, Math.ceil(sessions / days)) : Infinity,
    );
  }
  return model;
}

/* -------------------------------------------------------------------------- */
/*  Units                                                                     */
/* -------------------------------------------------------------------------- */

export function unitKeyOf(slot: TimetableSlot): string {
  if (!slot.parallelBlockId) return slot.id;
  return `${slot.parallelBlockId}#${slot.id.slice(slot.id.lastIndexOf('#') + 1)}`;
}

export function groupUnits(slots: TimetableSlot[]): Map<string, Unit> {
  const units = new Map<string, Unit>();
  for (const s of slots) {
    const key = unitKeyOf(s);
    const u = units.get(key);
    if (u) {
      u.slots.push(s);
      u.isLocked = u.isLocked || s.isLocked;
    } else {
      units.set(key, { key, slots: [s], day: s.day, start: s.startPeriod, length: s.length, isLocked: s.isLocked });
    }
  }
  return units;
}

export function setUnitLocked(slots: TimetableSlot[], keys: Set<string>, isLocked: boolean): TimetableSlot[] {
  return slots.map((s) => (keys.has(unitKeyOf(s)) ? { ...s, isLocked } : s));
}

export function unitLabel(model: Model, unit: Unit): string {
  const subjects = [...new Set(unit.slots.map((s) => model.subjectCode.get(s.subjectId) ?? s.subjectId))].join(' / ');
  const groups = [
    ...new Set(unit.slots.flatMap((s) => [...s.classIds, ...s.subBatchIds]).map((id) => model.keyName.get(id) ?? id)),
  ].join(', ');
  return `${subjects} (${groups})`;
}

export function timeLabel(model: Model, day: number, start: number): string {
  return `${model.inst.config.workingDays[day]?.slice(0, 3)} ${model.inst.config.periods[start]?.label}`;
}

/* -------------------------------------------------------------------------- */
/*  Hard constraints                                                          */
/* -------------------------------------------------------------------------- */

/** Why a block of `length` periods cannot start here at all, or null. */
export function blockPositionError(model: Model, start: number, length: number): string | null {
  const periods = model.inst.config.periods;
  if (start < 0 || start + length > periods.length) return 'Does not fit inside the school day';
  for (let p = start; p < start + length; p++) {
    const period = periods[p]!;
    if (period.kind !== 'teaching') return length === 1 ? `${period.label} is a fixed break` : `Would run into ${period.label}`;
  }
  if (start < model.half && start + length - 1 >= model.half) return 'A block cannot cross the half-day boundary';
  return null;
}

const overlaps = (a: TimetableSlot, day: number, start: number, length: number): boolean =>
  a.day === day && a.startPeriod < start + length && start < a.startPeriod + a.length;

interface Placement {
  /** Units that must leave before the moving unit fits here, with the reason for each. */
  blockers: Map<string, string>;
  /** The moving unit's slots at the new time, with rooms chosen. */
  placed: TimetableSlot[];
}

type PlacementResult = { fatal: string; options?: undefined } | { fatal?: undefined; options: Placement[] };

/**
 * All ways `unit` could sit at (day, start), given `others` (which must not contain it).
 * `fatal` = no amount of moving other lessons would help.
 */
function placementsFor(
  model: Model,
  others: TimetableSlot[],
  unit: Unit,
  day: number,
  start: number,
  preferredRooms?: Map<ID, ID>,
): PlacementResult {
  const { inst } = model;
  const hard = inst.constraints.hard;
  const length = unit.length;

  const position = blockPositionError(model, start, length);
  if (position) return { fatal: position };

  const when = timeLabel(model, day, start);
  const teacherIds = new Set(unit.slots.flatMap((s) => s.teacherIds));
  const keys = new Set(unit.slots.flatMap((s) => model.studentKeys.get(s.allocationId) ?? []));

  if (hard.teacherAvailability) {
    for (const id of teacherIds) {
      const teacher = inst.teachers.find((t) => t.id === id);
      for (let p = start; p < start + length; p++) {
        if (teacher && !teacher.availability[day]?.[p]) return { fatal: `${teacher.name} is unavailable on ${when}` };
      }
    }
  }

  // Teacher and student double-booking.
  const blockers = new Map<string, string>();
  for (const o of others) {
    if (!overlaps(o, day, start, length)) continue;
    const key = unitKeyOf(o);
    if (blockers.has(key)) continue;
    const what = model.subjectCode.get(o.subjectId) ?? o.subjectId;
    const teacher = o.teacherIds.find((t) => teacherIds.has(t));
    if (teacher) {
      const who = [...o.classIds, ...o.subBatchIds].map((id) => model.keyName.get(id) ?? id).join(', ');
      blockers.set(key, `${model.teacherName.get(teacher)} is already teaching ${what} to ${who}`);
      continue;
    }
    const group = (model.studentKeys.get(o.allocationId) ?? []).find((k) => keys.has(k));
    if (group) blockers.set(key, `${model.keyName.get(group)} already has ${what}`);
  }
  const rest = others.filter((o) => !blockers.has(unitKeyOf(o)));

  // Daily limits, counted after the direct clashes have been taken out of the way.
  for (const s of unit.slots) {
    const max = model.maxPerDay.get(s.allocationId) ?? Infinity;
    const count = rest.filter((o) => o.allocationId === s.allocationId && o.day === day).length;
    if (count >= max) {
      return { fatal: `${model.subjectName.get(s.subjectId)} already has ${count} sessions on ${inst.config.workingDays[day]}` };
    }
  }
  if (hard.teacherLoadLimits) {
    for (const id of teacherIds) {
      const teacher = inst.teachers.find((t) => t.id === id);
      if (!teacher || teacher.maxPeriodsPerDay <= 0) continue;
      const load = rest
        .filter((o) => o.day === day && o.teacherIds.includes(id))
        .reduce((n, o) => n + o.length, 0);
      const adding = unit.slots.filter((s) => s.teacherIds.includes(id)).length * length;
      if (load + adding > teacher.maxPeriodsPerDay) {
        return { fatal: `${teacher.name} would exceed ${teacher.maxPeriodsPerDay} periods on ${inst.config.workingDays[day]}` };
      }
    }
  }

  // Rooms. Branches only when a member finds every compatible room taken.
  const options: Placement[] = [];
  let roomReason = '';
  const assign = (i: number, taken: Set<ID>, chosen: TimetableSlot[], blocked: Map<string, string>): void => {
    if (options.length >= 12) return;
    if (i === unit.slots.length) {
      options.push({ blockers: blocked, placed: chosen });
      return;
    }
    const slot = unit.slots[i]!;
    const candidates = model.roomCandidates.get(slot.allocationId) ?? [];
    const preferred = preferredRooms?.get(slot.allocationId);
    const ordered = [...new Set([preferred, slot.roomId, ...candidates])].filter(
      (r): r is ID => r !== undefined && candidates.includes(r) && !taken.has(r),
    );
    const occupants = (room: ID) =>
      others.filter((o) => o.roomId === room && overlaps(o, day, start, length) && !blocked.has(unitKeyOf(o)));
    const place = (room: ID, extra: Map<string, string>) =>
      assign(i + 1, new Set(taken).add(room), [...chosen, { ...slot, day, startPeriod: start, roomId: room }], extra);

    const free = ordered.find((r) => occupants(r).length === 0);
    if (free !== undefined) {
      place(free, blocked);
      return;
    }
    for (const room of ordered) {
      const extra = new Map(blocked);
      for (const o of occupants(room)) {
        extra.set(unitKeyOf(o), `${model.roomName.get(room)} is taken by ${model.subjectCode.get(o.subjectId)}`);
      }
      roomReason = `No free compatible room (${ordered.map((r) => model.roomName.get(r)).join(', ')} in use)`;
      place(room, extra);
    }
  };
  assign(0, new Set(), [], blockers);

  if (options.length === 0) return { fatal: roomReason || `No compatible room is free on ${when}` };
  return { options };
}

/* -------------------------------------------------------------------------- */
/*  Soft score (same formulas as the worker)                                  */
/* -------------------------------------------------------------------------- */

export function softScore(model: Model, slots: TimetableSlot[]): SoftScoreBreakdown {
  const { inst, half } = model;
  const { periods, workingDays } = inst.config;
  const D = workingDays.length;
  const P = periods.length;
  const teacherCells = new Set<string>();
  const studentCells = new Set<string>();
  const perDay = new Map<ID, number[]>();
  let window = 0;
  const subjects = new Map(inst.subjects.map((s) => [s.id, s]));

  for (const s of slots) {
    const counts = perDay.get(s.allocationId) ?? new Array<number>(D).fill(0);
    counts[s.day] = (counts[s.day] ?? 0) + 1;
    perDay.set(s.allocationId, counts);
    const preferred = subjects.get(s.subjectId)?.preferredWindow;
    for (let p = s.startPeriod; p < s.startPeriod + s.length; p++) {
      for (const t of s.teacherIds) teacherCells.add(`${t}|${s.day}|${p}`);
      for (const k of model.studentKeys.get(s.allocationId) ?? []) studentCells.add(`${k}|${s.day}|${p}`);
      if ((preferred === 'morning' && p >= half) || (preferred === 'afternoon' && p < half)) window++;
    }
  }

  let gapPeriods = 0;
  let overflow = 0;
  const scan = (busy: (day: number, period: number) => boolean, limit: number) => {
    for (let d = 0; d < D; d++) {
      let first = -1;
      let last = -1;
      let run = 0;
      const occupied: boolean[] = [];
      for (let p = 0; p < P; p++) {
        const o = periods[p]!.kind === 'teaching' && busy(d, p);
        occupied.push(o);
        if (o) {
          if (first < 0) first = p;
          last = p;
          if (++run > limit) overflow++;
        } else run = 0;
      }
      if (first >= 0) for (let p = first; p <= last; p++) if (periods[p]!.kind === 'teaching' && !occupied[p]) gapPeriods++;
    }
  };
  for (const t of inst.teachers) {
    scan((d, p) => teacherCells.has(`${t.id}|${d}|${p}`), t.maxConsecutivePeriods > 0 ? t.maxConsecutivePeriods : Infinity);
  }
  const studentLimit = inst.constraints.maxConsecutiveStudentPeriods || Infinity;
  const groups: string[][] = [
    ...inst.classes.map((c) => [c.id, ...inst.subBatches.filter((b) => b.classId === c.id).map((b) => b.id)]),
    ...inst.subBatches.map((b) => [b.id, b.classId]),
  ];
  for (const keys of groups) scan((d, p) => keys.some((k) => studentCells.has(`${k}|${d}|${p}`)), studentLimit);

  let duplicates = 0;
  for (const counts of perDay.values()) {
    const placed = counts.reduce((a, b) => a + b, 0);
    const dups = counts.reduce((n, c) => n + Math.max(0, c - 1), 0);
    duplicates += Math.max(0, dups - Math.max(0, placed - D));
  }

  const w = inst.constraints.soft;
  const evenDistribution = (duplicates * Math.max(0, w.evenDistribution)) / 10;
  const gaps = (gapPeriods * Math.max(0, w.gapMinimization)) / 10;
  const fatigue = (overflow * Math.max(0, w.fatigueConsecutive)) / 10;
  const timeOfDay = (window * Math.max(0, w.timeOfDayAlignment)) / 10;
  return {
    evenDistribution,
    gaps,
    fatigue,
    timeOfDay,
    total: evenDistribution + gaps + fatigue + timeOfDay,
    raw: { duplicateDaySessions: duplicates, gapPeriods, consecutiveOverflow: overflow, windowMismatchPeriods: window },
  };
}

function softReasons(before: SoftScoreBreakdown, after: SoftScoreBreakdown): string[] {
  const labels: [keyof SoftScoreBreakdown['raw'], string][] = [
    ['gapPeriods', 'free-period gaps'],
    ['consecutiveOverflow', 'over-long back-to-back runs'],
    ['duplicateDaySessions', 'same-day repeats'],
    ['windowMismatchPeriods', 'periods at a non-preferred time of day'],
  ];
  return labels
    .filter(([k]) => after.raw[k] > before.raw[k])
    .map(([k, label]) => `+${after.raw[k] - before.raw[k]} ${label}`);
}

/* -------------------------------------------------------------------------- */
/*  Move evaluation                                                           */
/* -------------------------------------------------------------------------- */

function replaceUnits(slots: TimetableSlot[], replacements: Map<string, TimetableSlot[]>): TimetableSlot[] {
  const byId = new Map([...replacements.values()].flat().map((s) => [s.id, s]));
  return slots.map((s) => byId.get(s.id) ?? s);
}

export function evaluateMove(
  model: Model,
  slots: TimetableSlot[],
  unitKey: string,
  day: number,
  start: number,
  baseline: SoftScoreBreakdown = softScore(model, slots),
): MoveEvaluation {
  const units = groupUnits(slots);
  const unit = units.get(unitKey);
  if (!unit) return { status: 'conflict', reasons: ['Lesson no longer exists'], delta: 0 };
  if (unit.day === day && unit.start === start) return { status: 'current', reasons: [], delta: 0 };
  if (unit.isLocked) return { status: 'conflict', reasons: ['This lesson is pinned. Unpin it to move it.'], delta: 0 };

  const others = slots.filter((s) => unitKeyOf(s) !== unitKey);
  const result = placementsFor(model, others, unit, day, start);
  if (result.fatal !== undefined) return { status: 'conflict', reasons: [result.fatal], delta: 0 };
  const clear = result.options.find((o) => o.blockers.size === 0);
  if (!clear) {
    const first = result.options[0]!;
    const reasons = [...first.blockers].map(([key, why]) => (units.get(key)?.isLocked ? `${why} (pinned)` : why));
    return { status: 'conflict', reasons: [...new Set(reasons)], delta: 0 };
  }
  const next = replaceUnits(slots, new Map([[unitKey, clear.placed]]));
  const after = softScore(model, next);
  const delta = after.total - baseline.total;
  return delta > 1e-9
    ? { status: 'warning', reasons: softReasons(baseline, after), delta, next }
    : { status: 'valid', reasons: [], delta, next };
}

/* -------------------------------------------------------------------------- */
/*  Swap chains                                                               */
/* -------------------------------------------------------------------------- */

const MAX_STEPS = 3;

/**
 * "Put this lesson here anyway": find chains of 2-3 moves that make room. The dragged lesson
 * goes to the target; each lesson it displaces is re-seated, possibly displacing one more.
 * Pinned lessons are never touched and every suggestion is free of hard conflicts.
 */
export function findSwapChains(
  model: Model,
  slots: TimetableSlot[],
  unitKey: string,
  day: number,
  start: number,
  limit = 5,
): SwapSuggestion[] {
  const units = groupUnits(slots);
  const source = units.get(unitKey);
  if (!source || source.isLocked || (source.day === day && source.start === start)) return [];
  const baseline = softScore(model, slots);
  const found = new Map<string, SwapSuggestion>();
  const starts = model.inst.config.periods.map((p) => p.index);
  const roomsOf = (u: Unit) => new Map(u.slots.map((s) => [s.allocationId, s.roomId]));

  const step = (u: Unit, d: number, s: number): ChainStep => ({
    unitKey: u.key,
    label: unitLabel(model, u),
    from: { day: u.day, start: u.start },
    to: { day: d, start: s },
  });

  /** `state` holds every lesson that currently has a seat; `queue` still needs one. */
  const search = (state: TimetableSlot[], queue: Unit[], moved: Set<string>, steps: ChainStep[], maxSteps: number): void => {
    const [unit, ...waiting] = queue;
    if (!unit) {
      const id = steps.map((m) => `${m.unitKey}@${m.to.day}:${m.to.start}`).sort().join(';');
      if (found.has(id)) return;
      const byId = new Map(state.map((x) => [x.id, x]));
      const next = slots.map((x) => byId.get(x.id)!);
      found.set(id, { id, steps, next, delta: softScore(model, next).total - baseline.total });
      return;
    }
    for (let d = 0; d < model.inst.config.workingDays.length; d++) {
      for (const s of starts) {
        if (d === unit.day && s === unit.start) continue;
        // Displaced lessons prefer the room the dragged lesson is vacating (a true swap).
        const result = placementsFor(model, state, unit, d, s, d === source.day ? roomsOf(source) : undefined);
        if (result.fatal !== undefined) continue;
        for (const option of result.options) {
          const blockers = [...option.blockers.keys()];
          if (blockers.some((k) => moved.has(k) || units.get(k)!.isLocked)) continue;
          if (steps.length + 1 + waiting.length + blockers.length > maxSteps) continue;
          const gone = new Set(blockers);
          search(
            [...state.filter((x) => !gone.has(unitKeyOf(x))), ...option.placed],
            [...waiting, ...blockers.map((k) => units.get(k)!)],
            new Set([...moved, ...blockers]),
            [...steps, step(unit, d, s)],
            maxSteps,
          );
        }
      }
    }
  };

  const others = slots.filter((s) => unitKeyOf(s) !== unitKey);
  const first = placementsFor(model, others, source, day, start);
  if (first.fatal !== undefined) return [];

  // Shortest chains first; only look for 3-step chains if there are not enough 2-step ones.
  for (let maxSteps = 2; maxSteps <= MAX_STEPS && found.size < limit; maxSteps++) {
    for (const option of first.options) {
      const blockers = [...option.blockers.keys()];
      if (blockers.length === 0 || blockers.length > maxSteps - 1) continue;
      if (blockers.some((k) => units.get(k)!.isLocked)) continue;
      const gone = new Set(blockers);
      search(
        [...others.filter((x) => !gone.has(unitKeyOf(x))), ...option.placed],
        blockers.map((k) => units.get(k)!),
        new Set([unitKey, ...blockers]),
        [step(source, day, start)],
        maxSteps,
      );
    }
  }

  const returnsHome = (c: SwapSuggestion) =>
    c.steps.some((m, i) => i > 0 && m.to.day === source.day && m.to.start === source.start) ? 0 : 1;
  return [...found.values()]
    .sort((a, b) => a.steps.length - b.steps.length || a.delta - b.delta || returnsHome(a) - returnsHome(b))
    .slice(0, limit);
}
