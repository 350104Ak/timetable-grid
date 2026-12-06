/**
 * Timetable solver (Web Worker).
 *
 * Pipeline
 *  1. Validate the institution and compile it into flat, index-based typed arrays.
 *  2. HARD PHASE  - Backtracking search with
 *       - MRV variable ordering (smallest remaining domain first, refined by failure
 *         weights that are learned across restarts),
 *       - Forward checking (after every placement the domains of all affected sessions
 *         are re-filtered; an empty domain triggers immediate backtracking),
 *       - randomised restarts with a growing node limit to escape thrashing,
 *       - best-partial tracking, so a result exists even for over-constrained input.
 *     Sessions that still cannot be placed are inserted greedily (REPAIR).
 *  3. SOFT PHASE  - Simulated annealing (move / swap neighbourhoods). Every neighbour is
 *     checked against ALL hard constraints, so hard violations stay at zero. Cost deltas
 *     are computed incrementally from the affected teacher / student / allocation rows.
 *     Pinned (locked) sessions are never moved.
 *
 * Period restrictions (read from `institution.config`, written by the app):
 *   - classOffCells:   { [classId]: number[] }   cells (day * periodCount + period) where the
 *                      class has NO lesson (disabled period/day, period that exists only for
 *                      other classes). Applies to the class and all of its sub-batches.
 *   - subjectOffCells: { [subjectId]: number[] } cells where the subject may NOT be taught
 *                      (subject-wise "assigned period" rules).
 * Both are hard constraints. If the institution has no rooms at all, lessons are placed
 * without a room (roomId = "").
 *
 * Variables are "sessions": one placement of `blockSize` consecutive periods. A session of
 * a parallel block (elective group / lab rotation) has several members that are placed at
 * the same time. Domain value = slot index (day * periodCount + startPeriod); rooms are
 * assigned greedily whenever a value is tested.
 *
 * The solver runs in short time slices and yields to the event loop between them, so a
 * `stop` message ("Stop & Keep Best") is honoured within ~30 ms.
 */

import { DEFAULT_SOLVER_OPTIONS } from '../types/timetable';
import type {
  Institution,
  LessonAllocation,
  RoomType,
  SoftScoreBreakdown,
  SolveRequest,
  SolveResult,
  SolverOptions,
  SolverPhase,
  SolverProgress,
  TimetableSlot,
  UnplacedLesson,
  WorkerRequest,
  WorkerResponse,
} from '../types/timetable';

interface WorkerScope {
  postMessage(message: WorkerResponse): void;
  onmessage: ((event: MessageEvent<WorkerRequest>) => void) | null;
}
const ctx = self as unknown as WorkerScope;

/* ========================================================================== */
/*  Constants & small utilities                                               */
/* ========================================================================== */

/** Result codes of Engine.check (0 = placement is feasible). */
const OK = 0;
const R_SLOT = 1;
const R_TEACHER_UNAVAILABLE = 2;
const R_TEACHER_BUSY = 3;
const R_STUDENTS_BUSY = 4;
const R_TEACHER_DAY_LIMIT = 5;
const R_TEACHER_WEEK_LIMIT = 6;
const R_SESSION_LIMIT = 7;
const R_NO_ROOM = 8;
const R_TEACHER_CONSEC = 9;
const R_CLASS_OFF = 10;
const R_SUBJECT_OFF = 11;
const REASON_LABELS: Record<number, string> = {
  [R_SLOT]: 'invalid block position',
  [R_TEACHER_UNAVAILABLE]: 'teacher unavailable',
  [R_TEACHER_BUSY]: 'teacher already teaching',
  [R_STUDENTS_BUSY]: 'students already in another lesson',
  [R_TEACHER_DAY_LIMIT]: 'teacher daily limit reached',
  [R_TEACHER_WEEK_LIMIT]: 'teacher weekly limit reached',
  [R_SESSION_LIMIT]: 'too many sessions of this lesson that day',
 [R_NO_ROOM]: 'no free compatible room',
 [R_TEACHER_CONSEC]: 'teacher consecutive period limit reached',
  [R_CLASS_OFF]: 'period not available for this class (disabled or class-specific period)',
  [R_SUBJECT_OFF]: 'subject is restricted to other periods',
};
const UNLIMITED = 1_000_000;

class SolverInputError extends Error {
  readonly details: string[];
  constructor(message: string, details: string[]) {
    super(message);
    this.details = details;
  }
}

/** mulberry32: small, fast, deterministic PRNG. */
function createRng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function yieldToEventLoop(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

/* ========================================================================== */
/*  Compiled model                                                            */
/* ========================================================================== */

interface PAlloc {
  index: number;
  id: string;
  subjectId: string;
  teachers: number[];
  /** Student-group keys occupied by every session (class keys and/or batch keys). */
  studentKeys: number[];
  studentCount: number;
  blockSize: number;
  sessions: number;
  maxPerDay: number;
  /** Ordered room preference (home room first, then smallest sufficient room). */
  roomCandidates: number[];
  /** 0 = any, 1 = morning, 2 = afternoon */
  window: 0 | 1 | 2;
}

interface PVar {
  /** Higher = more restricted by blocking / off-slots / concessions; placed first. */
  priority: number;
  index: number;
  id: string;
  /** Allocation indices placed together (1 member, or several for parallel blocks). */
  members: number[];
  size: number;
  sessionIndex: number;
  blockId: string | null;
  /** Offset of this variable's members in Engine.varRooms. */
  roomOffset: number;
  /** Member positions sorted by fewest room candidates first. */
  memberOrder: number[];
  /** Variables sharing a teacher, a student group or an allocation with this one. */
  neighbors: Int32Array;
}

interface Model {
  D: number;
  P: number;
  N: number;
  T: number;
  S: number;
  R: number;
  half: number;
  isTeaching: boolean[];
  /** startOk[size][start]: a block of `size` periods may start at `start`. */
  startOk: boolean[][];
  startList: number[][];
  availability: Uint8Array;
  /** studentOff[key * N + cell] = 1: the student group has no lesson in this cell. */
  studentOff: Uint8Array;
  /** allocOff[alloc * N + cell] = 1: this allocation may not be placed in this cell. */
  allocOff: Uint8Array;
  /** True when the institution defines no rooms: lessons are placed without a room. */
  noRooms: boolean;
  teacherMaxDay: Int32Array;
  teacherMaxWeek: Int32Array;
  teacherMaxConsec: Int32Array;
  studentMaxConsec: number;
  /** Keys whose occupancy counts as "busy" for gap analysis of a student key. */
  effectiveKeys: number[][];
  allocs: PAlloc[];
  vars: PVar[];
  totalMembers: number;
  maxMembers: number;
  totalPeriods: number;
  enforceAvailability: boolean;
  enforceLoad: boolean;
  enforceSessionLimit: boolean;
  wEven: number;
  wGap: number;
  wFat: number;
  wTod: number;
  teacherIds: string[];
  teacherLabels: string[];
  keyLabels: string[];
  roomIds: string[];
  allocIndexById: Map<string, number>;
  varsByAlloc: number[][];
  varsByBlock: Map<string, number[]>;
  institution: Institution;
}

interface BuildResult {
  model: Model | null;
  errors: string[];
  warnings: string[];
}

/** Reads `config[name]` as { id: cell[] }; invalid entries are dropped. */
function readCellMap(cfg: unknown, name: string): Record<string, number[]> {
  const raw = (cfg as Record<string, unknown>)[name];
  const out: Record<string, number[]> = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  for (const [id, cells] of Object.entries(raw as Record<string, unknown>)) {
    if (!Array.isArray(cells)) continue;
    out[id] = cells.filter((c): c is number => typeof c === 'number' && Number.isInteger(c) && c >= 0);
  }
  return out;
}

function buildModel(inst: Institution): BuildResult {
  const errors: string[] = [];
  const warnings: string[] = [];
  const cfg = inst.config;
  const D = cfg.workingDays.length;
  const P = cfg.periods.length;
  const N = D * P;

  /* ---------------------------- structural checks --------------------------- */
  if (D === 0) errors.push('At least one working day is required.');
  if (P === 0) errors.push('At least one period is required.');
  cfg.periods.forEach((p, i) => {
    if (p.index !== i) errors.push(`Period at position ${i} has index ${p.index}; indices must run 0..n-1 in order.`);
  });
  if (!cfg.periods.some((p) => p.kind === 'teaching')) errors.push('At least one teaching period is required.');
  if (cfg.halfDayStartPeriod < 0 || cfg.halfDayStartPeriod > P) {
    errors.push(`halfDayStartPeriod (${cfg.halfDayStartPeriod}) must be between 0 and ${P}.`);
  }

  const checkUnique = (label: string, ids: string[]): void => {
    const seen = new Set<string>();
    for (const id of ids) {
      if (seen.has(id)) errors.push(`Duplicate ${label} id "${id}".`);
      seen.add(id);
    }
  };
  checkUnique('class', inst.classes.map((c) => c.id));
  checkUnique('sub-batch', inst.subBatches.map((b) => b.id));
  checkUnique('subject', inst.subjects.map((s) => s.id));
  checkUnique('teacher', inst.teachers.map((t) => t.id));
  checkUnique('room', inst.rooms.map((r) => r.id));
  checkUnique('allocation', inst.allocations.map((a) => a.id));
  checkUnique('parallel block', inst.parallelBlocks.map((b) => b.id));

  if (errors.length > 0) return { model: null, errors, warnings };

  const half = cfg.halfDayStartPeriod;
  const isTeaching = cfg.periods.map((p) => p.kind === 'teaching');

  const startOk: boolean[][] = [[], [], [], []];
  const startList: number[][] = [[], [], [], []];
  for (let size = 1; size <= 3; size++) {
    for (let start = 0; start < P; start++) {
      let ok = start + size <= P;
      for (let p = start; ok && p < start + size; p++) if (!isTeaching[p]) ok = false;
      if (ok && start < half && start + size - 1 >= half) ok = false; // would straddle the half-day boundary
      startOk[size].push(ok);
      if (ok) startList[size].push(start);
    }
  }

  /* -------------------------------- teachers -------------------------------- */
  const T = inst.teachers.length;
  const teacherIdx = new Map<string, number>();
  const availability = new Uint8Array(T * N);
  const teacherMaxDay = new Int32Array(T);
  const teacherMaxWeek = new Int32Array(T);
  const teacherMaxConsec = new Int32Array(T);
  inst.teachers.forEach((t, i) => {
    teacherIdx.set(t.id, i);
    teacherMaxDay[i] = t.maxPeriodsPerDay > 0 ? t.maxPeriodsPerDay : UNLIMITED;
    teacherMaxWeek[i] = t.maxPeriodsPerWeek > 0 ? t.maxPeriodsPerWeek : UNLIMITED;
    teacherMaxConsec[i] = t.maxConsecutivePeriods > 0 ? t.maxConsecutivePeriods : UNLIMITED;
    if (t.availability.length !== D || t.availability.some((row) => row.length !== P)) {
      errors.push(`Teacher "${t.id}" availability matrix must be ${D} days x ${P} periods.`);
      return;
    }
    for (let d = 0; d < D; d++) for (let p = 0; p < P; p++) availability[i * N + d * P + p] = t.availability[d][p] ? 1 : 0;
  });

  /* ----------------------------- student groups ----------------------------- */
  const C = inst.classes.length;
  const classIdx = new Map<string, number>();
  inst.classes.forEach((c, i) => classIdx.set(c.id, i));
  const batchKey = new Map<string, number>();
  const classBatchKeys: number[][] = inst.classes.map(() => []);
  const S = C + inst.subBatches.length;
  const keyLabels: string[] = inst.classes.map((c) => c.name);
  const keyOfBatchClass: number[] = new Array<number>(S).fill(-1);
  const studentCountOfKey: number[] = new Array<number>(S).fill(0);
  inst.classes.forEach((c, i) => (studentCountOfKey[i] = c.studentCount));
  inst.subBatches.forEach((b, j) => {
    const key = C + j;
    const ci = classIdx.get(b.classId);
    if (ci === undefined) {
      errors.push(`Sub-batch "${b.id}" references unknown class "${b.classId}".`);
      return;
    }
    batchKey.set(b.id, key);
    classBatchKeys[ci].push(key);
    keyOfBatchClass[key] = ci;
    keyLabels.push(b.name);
    studentCountOfKey[key] = b.studentCount;
  });
  const effectiveKeys: number[][] = new Array<number[]>(S);
  for (let i = 0; i < C; i++) effectiveKeys[i] = [i, ...classBatchKeys[i]];
  for (let k = C; k < S; k++) effectiveKeys[k] = keyOfBatchClass[k] >= 0 ? [k, keyOfBatchClass[k]] : [k];

  // Cells in which a class (and its sub-batches) has no lesson.
  const studentOff = new Uint8Array(Math.max(1, S * N));
  for (const [classId, cells] of Object.entries(readCellMap(cfg, 'classOffCells'))) {
    const ci = classIdx.get(classId);
    if (ci === undefined) {
      warnings.push(`Period restriction refers to unknown class "${classId}"; ignored.`);
      continue;
    }
    const keys = [ci, ...classBatchKeys[ci]];
    for (const cell of cells) {
      if (cell >= N) continue;
      for (const k of keys) studentOff[k * N + cell] = 1;
    }
  }

  /* --------------------------------- rooms ---------------------------------- */
  const roomIdx = new Map<string, number>();
  inst.rooms.forEach((r, i) => {
    roomIdx.set(r.id, i);
    if (r.capacity <= 0) errors.push(`Room "${r.id}" must have a positive capacity.`);
  });
  const R = inst.rooms.length;

  /* ------------------------------ allocations ------------------------------- */
  const subjectMap = new Map(inst.subjects.map((s) => [s.id, s]));
  const hard = inst.constraints.hard;
  const allocs: PAlloc[] = [];
  const allocIndexById = new Map<string, number>();

  for (const al of inst.allocations) {
    const label = `Allocation "${al.id}"`;
    const subject = subjectMap.get(al.subjectId);
    if (!subject) {
      errors.push(`${label} references unknown subject "${al.subjectId}".`);
      continue;
    }
    if (![1, 2, 3].includes(al.blockSize)) {
      errors.push(`${label}: blockSize must be 1, 2 or 3.`);
      continue;
    }
    if (!Number.isInteger(al.periodsPerWeek) || al.periodsPerWeek <= 0 || al.periodsPerWeek % al.blockSize !== 0) {
      errors.push(`${label}: periodsPerWeek (${al.periodsPerWeek}) must be a positive multiple of blockSize (${al.blockSize}).`);
      continue;
    }
    if (startList[al.blockSize].length === 0) {
      errors.push(`${label}: the day has no ${al.blockSize} contiguous teaching periods inside one half-day.`);
      continue;
    }
    if (al.teacherIds.length === 0) {
      errors.push(`${label} has no teacher.`);
      continue;
    }
    const teachers: number[] = [];
    let teachersOk = true;
    for (const tid of al.teacherIds) {
      const ti = teacherIdx.get(tid);
      if (ti === undefined) {
        errors.push(`${label} references unknown teacher "${tid}".`);
        teachersOk = false;
      } else if (!teachers.includes(ti)) {
        teachers.push(ti);
        if (!inst.teachers[ti].subjectIds.includes(al.subjectId)) {
          warnings.push(`Teacher "${tid}" is not listed as qualified for subject "${al.subjectId}" (${label}).`);
        }
      }
    }
    if (!teachersOk) continue;

    // Student keys (whole class => class key + all of its batches; batch => batch key only).
    const keys = new Set<number>();
    let studentCount = 0;
    let homeRoom = -1;
    let targetOk = true;
    for (const cid of al.target.classIds) {
      const ci = classIdx.get(cid);
      if (ci === undefined) {
        errors.push(`${label} targets unknown class "${cid}".`);
        targetOk = false;
        continue;
      }
      keys.add(ci);
      for (const bk of classBatchKeys[ci]) keys.add(bk);
      studentCount += inst.classes[ci].studentCount;
      if (homeRoom < 0 && al.target.classIds.length === 1) {
        const hr = inst.classes[ci].homeRoomId;
        if (hr !== undefined && roomIdx.has(hr)) homeRoom = roomIdx.get(hr) as number;
      }
    }
    for (const bid of al.target.subBatchIds) {
      const bk = batchKey.get(bid);
      if (bk === undefined) {
        errors.push(`${label} targets unknown sub-batch "${bid}".`);
        targetOk = false;
        continue;
      }
      keys.add(bk);
      studentCount += studentCountOfKey[bk];
      if (homeRoom < 0 && al.target.classIds.length === 0 && al.target.subBatchIds.length === 1) {
        const ci = keyOfBatchClass[bk];
        const hr = inst.classes[ci].homeRoomId;
        if (hr !== undefined && roomIdx.has(hr)) homeRoom = roomIdx.get(hr) as number;
      }
    }
    if (!targetOk) continue;
    if (keys.size === 0) {
      errors.push(`${label} has no target class or sub-batch.`);
      continue;
    }

    // Room candidates.
    const requiredType: RoomType = al.requiredRoomType ?? subject.requiredRoomType;
    let roomCandidates: number[] = [];
    if (R === 0) {
      // No rooms defined at all: the lesson is placed without a room.
      if (al.fixedRoomId !== undefined) warnings.push(`${label} names a fixed room but no rooms exist; the room is ignored.`);
    } else if (al.fixedRoomId !== undefined) {
      const fr = roomIdx.get(al.fixedRoomId);
      if (fr === undefined) {
        errors.push(`${label} references unknown fixed room "${al.fixedRoomId}".`);
        continue;
      }
      roomCandidates = [fr];
    } else {
      for (let r = 0; r < R; r++) {
        const room = inst.rooms[r];
        if (hard.roomTypeMatch && room.type !== requiredType) continue;
        if (hard.roomCapacity && room.capacity < studentCount) continue;
        roomCandidates.push(r);
      }
      roomCandidates.sort((a, b) => {
        if (a === homeRoom) return -1;
        if (b === homeRoom) return 1;
        const diff = inst.rooms[a].capacity - inst.rooms[b].capacity;
        return diff !== 0 ? diff : a - b;
      });
    }
    if (R > 0 && roomCandidates.length === 0) {
      errors.push(`${label} has no compatible room (needs ${requiredType} for ${studentCount} students).`);
      continue;
    }

    const sessions = al.periodsPerWeek / al.blockSize;
    const maxPerDay = hard.sessionsPerDayLimit
      ? al.maxSessionsPerDay ?? Math.max(2, Math.ceil(sessions / Math.max(1, D)))
      : UNLIMITED;

    const index = allocs.length;
    allocIndexById.set(al.id, index);
    allocs.push({
      index,
      id: al.id,
      subjectId: al.subjectId,
      teachers,
      studentKeys: [...keys],
      studentCount,
      blockSize: al.blockSize,
      sessions,
      maxPerDay,
      roomCandidates,
      window: subject.preferredWindow === 'morning' ? 1 : subject.preferredWindow === 'afternoon' ? 2 : 0,
    });
  }
  if (errors.length > 0) return { model: null, errors, warnings };

  // Subject-wise period restrictions become per-allocation off cells.
  const allocOff = new Uint8Array(Math.max(1, allocs.length * N));
  const subjectOff = readCellMap(cfg, 'subjectOffCells');
  for (const subjectId of Object.keys(subjectOff)) {
    if (!subjectMap.has(subjectId)) warnings.push(`Subject period restriction refers to unknown subject "${subjectId}"; ignored.`);
  }
  for (const a of allocs) {
    const cells = subjectOff[a.subjectId];
    if (!cells) continue;
    for (const cell of cells) if (cell < N) allocOff[a.index * N + cell] = 1;
  }

  /* ----------------------------- parallel blocks ----------------------------- */
  const blockMembers = new Map<string, number[]>();
  const allocBlock = new Map<number, string>();
  for (const block of inst.parallelBlocks) {
    const members: number[] = [];
    for (const aid of block.allocationIds) {
      const ai = allocIndexById.get(aid);
      if (ai === undefined) {
        errors.push(`Parallel block "${block.id}" references unknown allocation "${aid}".`);
        continue;
      }
      if (allocBlock.has(ai)) {
        errors.push(`Allocation "${aid}" is listed in more than one parallel block.`);
        continue;
      }
      allocBlock.set(ai, block.id);
      members.push(ai);
    }
    if (members.length < 2) warnings.push(`Parallel block "${block.id}" has fewer than two members; it behaves like a normal allocation.`);
    blockMembers.set(block.id, members);
  }
  for (const al of inst.allocations) {
    if (al.parallelBlockId === undefined) continue;
    const ai = allocIndexById.get(al.id);
    if (ai === undefined) continue;
    if (!blockMembers.has(al.parallelBlockId)) {
      errors.push(`Allocation "${al.id}" references unknown parallel block "${al.parallelBlockId}".`);
    } else if (allocBlock.get(ai) !== al.parallelBlockId) {
      errors.push(`Allocation "${al.id}" says it belongs to block "${al.parallelBlockId}" but the block does not list it.`);
    }
  }
  for (const [blockId, members] of blockMembers) {
    if (members.length === 0) continue;
    const first = allocs[members[0]];
    const teacherSeen = new Set<number>();
    const keySeen = new Set<number>();
    for (const ai of members) {
      const a = allocs[ai];
      if (a.sessions !== first.sessions || a.blockSize !== first.blockSize) {
        errors.push(`Parallel block "${blockId}": members must have identical sessions and blockSize ("${a.id}" differs from "${first.id}").`);
      }
      for (const t of a.teachers) {
        if (teacherSeen.has(t)) errors.push(`Parallel block "${blockId}": teacher "${inst.teachers[t].id}" is used by two members that run at the same time.`);
        teacherSeen.add(t);
      }
      for (const k of a.studentKeys) {
        if (keySeen.has(k)) errors.push(`Parallel block "${blockId}": student group "${keyLabels[k]}" is in two members that run at the same time.`);
        keySeen.add(k);
      }
    }
  }
  if (errors.length > 0) return { model: null, errors, warnings };

  /* -------------------------------- variables -------------------------------- */
  const vars: PVar[] = [];
  const varsByAlloc: number[][] = allocs.map(() => []);
  const varsByBlock = new Map<string, number[]>();
  const memberLists: number[][] = [];
  let roomOffset = 0;
  const pushVar = (members: number[], sessionIndex: number, blockId: string | null): void => {
    const idx = vars.length;
    const baseId = blockId ?? allocs[members[0]].id;
    vars.push({
      index: idx,
      id: `${baseId}#${sessionIndex}`,
      members,
      size: allocs[members[0]].blockSize,
      sessionIndex,
      blockId,
      roomOffset,
      priority: 0,
      memberOrder: members.map((_, i) => i).sort((x, y) => allocs[members[x]].roomCandidates.length - allocs[members[y]].roomCandidates.length),
      neighbors: new Int32Array(0),
    });
    memberLists.push(members);
    roomOffset += members.length;
    for (const ai of members) varsByAlloc[ai].push(idx);
    if (blockId !== null) {
      const list = varsByBlock.get(blockId) ?? [];
      list.push(idx);
      varsByBlock.set(blockId, list);
    }
  };
  const doneBlocks = new Set<string>();
  for (const a of allocs) {
    const blockId = allocBlock.get(a.index) ?? null;
    if (blockId === null) {
      for (let k = 0; k < a.sessions; k++) pushVar([a.index], k, null);
    } else if (!doneBlocks.has(blockId)) {
      doneBlocks.add(blockId);
      const members = blockMembers.get(blockId) as number[];
      for (let k = 0; k < allocs[members[0]].sessions; k++) pushVar(members, k, blockId);
    }
  }

  // Neighbour lists (shared teacher / student group / allocation).
  const teacherVars: number[][] = Array.from({ length: T }, () => []);
  const keyVars: number[][] = Array.from({ length: S }, () => []);
  for (const v of vars) {
    for (const ai of v.members) {
      for (const t of allocs[ai].teachers) teacherVars[t].push(v.index);
      for (const k of allocs[ai].studentKeys) keyVars[k].push(v.index);
    }
  }
  for (const v of vars) {
    const set = new Set<number>();
    for (const ai of v.members) {
      for (const t of allocs[ai].teachers) for (const u of teacherVars[t]) set.add(u);
      for (const k of allocs[ai].studentKeys) for (const u of keyVars[k]) set.add(u);
      for (const u of varsByAlloc[ai]) set.add(u);
    }
    set.delete(v.index);
    v.neighbors = Int32Array.from(set);
  }

  /* ----------------------- capacity warnings (informative) ---------------------- */
  const teacherLoad = new Array<number>(T).fill(0);
  const classLoad = new Array<number>(C).fill(0);
  let totalPeriods = 0;
  for (const v of vars) {
    const classesTouched = new Set<number>();
    for (const ai of v.members) {
      for (const t of allocs[ai].teachers) teacherLoad[t] += v.size;
      for (const k of allocs[ai].studentKeys) classesTouched.add(k < C ? k : keyOfBatchClass[k]);
      totalPeriods += v.size;
    }
    for (const ci of classesTouched) classLoad[ci] += v.size;
  }
  const teachingPerDay = isTeaching.filter(Boolean).length;
  const weeklySlots = teachingPerDay * D;
  for (let t = 0; t < T; t++) {
    if (teacherLoad[t] > teacherMaxWeek[t] && hard.teacherLoadLimits) {
      warnings.push(`Teacher "${inst.teachers[t].name}" is assigned ${teacherLoad[t]} periods but the weekly limit is ${teacherMaxWeek[t]}.`);
    }
    if (teacherLoad[t] > weeklySlots) warnings.push(`Teacher "${inst.teachers[t].name}" is assigned more periods than the week has.`);
  }
  for (let c = 0; c < C; c++) {
    if (classLoad[c] > weeklySlots) warnings.push(`Class "${inst.classes[c].name}" has ${classLoad[c]} periods but only ${weeklySlots} teaching slots exist.`);
  }

  const soft = inst.constraints.soft;
  const model: Model = {
    D,
    P,
    N,
    T,
    S,
    R,
    half,
    isTeaching,
    startOk,
    startList,
    availability,
    studentOff,
    allocOff,
    noRooms: R === 0,
    teacherMaxDay,
    teacherMaxWeek,
    teacherMaxConsec,
    studentMaxConsec: inst.constraints.maxConsecutiveStudentPeriods > 0 ? inst.constraints.maxConsecutiveStudentPeriods : UNLIMITED,
    effectiveKeys,
    allocs,
    vars,
    totalMembers: roomOffset,
    maxMembers: Math.max(1, ...memberLists.map((m) => m.length)),
    totalPeriods,
    enforceAvailability: hard.teacherAvailability,
    enforceLoad: hard.teacherLoadLimits,
    enforceSessionLimit: hard.sessionsPerDayLimit,
    wEven: Math.max(0, soft.evenDistribution) / 10,
    wGap: Math.max(0, soft.gapMinimization) / 10,
    wFat: Math.max(0, soft.fatigueConsecutive) / 10,
    wTod: Math.max(0, soft.timeOfDayAlignment) / 10,
    teacherIds: inst.teachers.map((t) => t.id),
    teacherLabels: inst.teachers.map((t) => t.name),
    keyLabels,
    roomIds: inst.rooms.map((r) => r.id),
    allocIndexById,
    varsByAlloc,
    varsByBlock,
    institution: inst,
  };
  return { model, errors, warnings };
}

/* ========================================================================== */
/*  Engine: occupancy state, hard-constraint check, soft-cost evaluation      */
/* ========================================================================== */

class Engine {
  readonly m: Model;
  readonly teacherOcc: Uint8Array;
  readonly studentOcc: Uint8Array;
  readonly roomOcc: Uint8Array;
  readonly teacherDay: Int16Array;
  readonly teacherWeek: Int16Array;
  readonly allocDay: Int16Array;
  /** Slot index (day * P + start) per variable, -1 when unplaced. */
  readonly varSlot: Int32Array;
  /** Room index per variable member (flattened by PVar.roomOffset). */
  readonly varRooms: Int32Array;
  /** Rooms chosen by the most recent successful check(); consumed by place(). */
  readonly scratchRooms: Int32Array;
  private readonly roomStamp: Int32Array;
  private stamp = 0;
  private readonly scratchOcc: Uint8Array;
  /** Per-period flag for the scan in progress: 1 = the group has no lesson here by rule (not a gap). */
  private readonly scratchSkip: Uint8Array;
  private gapOut = 0;
  private overOut = 0;
  private readonly rowSet = new Set<number>();
  private readonly rowKeys: number[] = [];

  constructor(m: Model) {
    this.m = m;
    this.teacherOcc = new Uint8Array(m.T * m.N);
    this.studentOcc = new Uint8Array(m.S * m.N);
    this.roomOcc = new Uint8Array(m.R * m.N);
    this.teacherDay = new Int16Array(m.T * m.D);
    this.teacherWeek = new Int16Array(m.T);
    this.allocDay = new Int16Array(m.allocs.length * m.D);
    this.varSlot = new Int32Array(m.vars.length).fill(-1);
    this.varRooms = new Int32Array(m.totalMembers).fill(-1);
    this.scratchRooms = new Int32Array(m.maxMembers);
    this.roomStamp = new Int32Array(Math.max(1, m.R));
    this.scratchOcc = new Uint8Array(m.P);
    this.scratchSkip = new Uint8Array(m.P);
  }

  reset(): void {
    this.teacherOcc.fill(0);
    this.studentOcc.fill(0);
    this.roomOcc.fill(0);
    this.teacherDay.fill(0);
    this.teacherWeek.fill(0);
    this.allocDay.fill(0);
    this.varSlot.fill(-1);
    this.varRooms.fill(-1);
  }

  /* ----------------------------- hard constraints ---------------------------- */

  /**
   * Tests whether session `v` may start at (day, start). Returns OK (0) or a reason code.
   * On success the chosen rooms are left in `scratchRooms` for an immediate place().
   * `forced[memberPosition]` (>= 0) pins a member to a specific room.
   */
  check(v: number, day: number, start: number, forced: Int32Array | null = null): number {
    const m = this.m;
    const pv = m.vars[v];
    const size = pv.size;
    if (!m.startOk[size][start]) return R_SLOT;
    const slot = day * m.P + start;

    for (let i = 0; i < pv.members.length; i++) {
      const ai = pv.members[i];
      const a = m.allocs[ai];
      if (m.enforceSessionLimit && this.allocDay[ai * m.D + day] >= a.maxPerDay) return R_SESSION_LIMIT;
      for (let p = 0; p < size; p++) {
        if (m.allocOff[ai * m.N + slot + p] !== 0) return R_SUBJECT_OFF;
      }

      for (let ti = 0; ti < a.teachers.length; ti++) {
        const t = a.teachers[ti];
        const base = t * m.N + slot;

        if (m.enforceAvailability) {
          for (let p = 0; p < size; p++) {
            if (m.availability[t * m.N + slot + p] === 0) return R_TEACHER_UNAVAILABLE;
          }
        }

        for (let p = 0; p < size; p++) {
          if (this.teacherOcc[base + p] !== 0) return R_TEACHER_BUSY;
        }

        if (m.enforceLoad) {
          if (this.teacherDay[t * m.D + day] + size > m.teacherMaxDay[t]) return R_TEACHER_DAY_LIMIT;
          if (this.teacherWeek[t] + size > m.teacherMaxWeek[t]) return R_TEACHER_WEEK_LIMIT;

          if (m.teacherMaxConsec[t] === 1) {
            const dayStart = day * m.P;
            let prevP = start - 1;
            while (prevP >= 0 && !m.isTeaching[prevP]) prevP--;
            if (prevP >= 0 && this.teacherOcc[t * m.N + dayStart + prevP] !== 0) {
              return R_TEACHER_CONSEC;
            }
            let nextP = start + size;
            while (nextP < m.P && !m.isTeaching[nextP]) nextP++;
            if (nextP < m.P && this.teacherOcc[t * m.N + dayStart + nextP] !== 0) {
              return R_TEACHER_CONSEC;
            }
          }
        }
      }

      for (let ki = 0; ki < a.studentKeys.length; ki++) {
        const base = a.studentKeys[ki] * m.N + slot;
        for (let p = 0; p < size; p++) {
          if (m.studentOff[base + p] !== 0) return R_CLASS_OFF;
        }
        for (let p = 0; p < size; p++) {
          if (this.studentOcc[base + p] !== 0) return R_STUDENTS_BUSY;
        }
      }
    }

    return this.assignRooms(v, slot, size, forced) ? OK : R_NO_ROOM;
  }

  private roomFree(r: number, slot: number, size: number): boolean {
    if (this.roomStamp[r] === this.stamp) return false;
    const base = r * this.m.N + slot;
    for (let p = 0; p < size; p++) if (this.roomOcc[base + p] !== 0) return false;
    return true;
  }

  private assignRooms(v: number, slot: number, size: number, forced: Int32Array | null): boolean {
    const m = this.m;
    const pv = m.vars[v];
    if (m.noRooms) {
      for (let mi = 0; mi < pv.members.length; mi++) this.scratchRooms[mi] = -1;
      return true;
    }
    this.stamp++;
    for (let oi = 0; oi < pv.memberOrder.length; oi++) {
      const mi = pv.memberOrder[oi];
      let chosen = -1;
      const fr = forced !== null ? forced[mi] : -1;
      if (fr >= 0) {
        if (this.roomFree(fr, slot, size)) chosen = fr;
      } else {
        const cands = m.allocs[pv.members[mi]].roomCandidates;
        for (let c = 0; c < cands.length; c++) {
          if (this.roomFree(cands[c], slot, size)) {
            chosen = cands[c];
            break;
          }
        }
      }
      if (chosen < 0) return false;
      this.roomStamp[chosen] = this.stamp;
      this.scratchRooms[mi] = chosen;
    }
    return true;
  }

  /** Places `v` using the rooms from the last successful check(). */
  place(v: number, slot: number): void {
    this.placeWithRooms(v, slot, this.scratchRooms);
  }

  placeWithRooms(v: number, slot: number, rooms: Int32Array): void {
    const pv = this.m.vars[v];
    for (let i = 0; i < pv.members.length; i++) this.varRooms[pv.roomOffset + i] = rooms[i];
    this.varSlot[v] = slot;
    this.apply(v, slot, 1);
  }

  unplace(v: number): void {
    const slot = this.varSlot[v];
    if (slot < 0) return;
    this.apply(v, slot, -1);
    this.varSlot[v] = -1;
  }

  private apply(v: number, slot: number, delta: 1 | -1): void {
    const m = this.m;
    const pv = m.vars[v];
    const size = pv.size;
    const day = Math.floor(slot / m.P);
    for (let i = 0; i < pv.members.length; i++) {
      const ai = pv.members[i];
      const a = m.allocs[ai];
      for (let ti = 0; ti < a.teachers.length; ti++) {
        const t = a.teachers[ti];
        const base = t * m.N + slot;
        for (let p = 0; p < size; p++) this.teacherOcc[base + p] += delta;
        this.teacherDay[t * m.D + day] += delta * size;
        this.teacherWeek[t] += delta * size;
      }
      for (let ki = 0; ki < a.studentKeys.length; ki++) {
        const base = a.studentKeys[ki] * m.N + slot;
        for (let p = 0; p < size; p++) this.studentOcc[base + p] += delta;
      }
      const room = this.varRooms[pv.roomOffset + i];
      if (room >= 0) {
        const rbase = room * m.N + slot;
        for (let p = 0; p < size; p++) this.roomOcc[rbase + p] += delta;
      }
      this.allocDay[ai * m.D + day] += delta;
    }
  }

  loadSnapshot(slots: Int32Array, rooms: Int32Array): void {
    this.reset();
    const m = this.m;
    for (let v = 0; v < m.vars.length; v++) {
      const slot = slots[v];
      if (slot < 0) continue;
      const pv = m.vars[v];
      for (let i = 0; i < pv.members.length; i++) this.varRooms[pv.roomOffset + i] = rooms[pv.roomOffset + i];
      this.varSlot[v] = slot;
      this.apply(v, slot, 1);
    }
  }

  placedCount(): number {
    let n = 0;
    for (let v = 0; v < this.varSlot.length; v++) if (this.varSlot[v] >= 0) n++;
    return n;
  }

  placedPeriods(): number {
    let n = 0;
    for (let v = 0; v < this.varSlot.length; v++) {
      if (this.varSlot[v] >= 0) n += this.m.vars[v].size * this.m.vars[v].members.length;
    }
    return n;
  }

  /** Heuristic used for value ordering and greedy insertion (lower = better). */
  valueHeuristic(v: number, slot: number): number {
    const m = this.m;
    const pv = m.vars[v];
    const day = Math.floor(slot / m.P);
    const start = slot - day * m.P;
    let score = 0;
    for (const ai of pv.members) {
      const a = m.allocs[ai];
      score += this.allocDay[ai * m.D + day] * 6;
      score += this.windowMismatch(a.window, start, pv.size) * 3;
      // Prefer squeezing next to existing lessons of the primary student group / teacher (fewer gaps).
      const k = a.studentKeys[0];
      const t = a.teachers[0];
      const sb = k * m.N + day * m.P;
      const tb = t * m.N + day * m.P;
      const before = start - 1;
      const after = start + pv.size;
      if (before >= 0 && this.studentOcc[sb + before] !== 0) score -= 1.5;
      if (after < m.P && this.studentOcc[sb + after] !== 0) score -= 1.5;
      if (before >= 0 && this.teacherOcc[tb + before] !== 0) score -= 1;
      if (after < m.P && this.teacherOcc[tb + after] !== 0) score -= 1;
    }
    return score;
  }

  /* ------------------------------ soft constraints ---------------------------- */

  private windowMismatch(window: number, start: number, size: number): number {
    if (window === 0) return 0;
    let n = 0;
    for (let p = start; p < start + size; p++) {
      if (window === 1 && p >= this.m.half) n++;
      else if (window === 2 && p < this.m.half) n++;
    }
    return n;
  }

  private finishScan(limit: number): void {
    const m = this.m;
    const occ = this.scratchOcc;
    let first = -1;
    let last = -1;
    for (let p = 0; p < m.P; p++) {
      if (occ[p] !== 0) {
        if (first < 0) first = p;
        last = p;
      }
    }
    let gaps = 0;
    const skip = this.scratchSkip;
    if (first >= 0) for (let p = first; p <= last; p++) if (m.isTeaching[p] && occ[p] === 0 && skip[p] === 0) gaps++;
    let run = 0;
    let over = 0;
    for (let p = 0; p < m.P; p++) {
      if (occ[p] !== 0) {
        run++;
        if (run > limit) over++;
      } else run = 0;
    }
    this.gapOut = gaps;
    this.overOut = over;
  }

  private scanTeacher(t: number, day: number): void {
    const m = this.m;
    const base = t * m.N + day * m.P;
    for (let p = 0; p < m.P; p++) {
      this.scratchOcc[p] = m.isTeaching[p] && this.teacherOcc[base + p] !== 0 ? 1 : 0;
      this.scratchSkip[p] = 0;
    }
    this.finishScan(m.teacherMaxConsec[t]);
  }

  private scanStudent(k: number, day: number): void {
    const m = this.m;
    const keys = m.effectiveKeys[k];
    const dayBase = day * m.P;
    for (let p = 0; p < m.P; p++) {
      let o = 0;
      if (m.isTeaching[p]) {
        for (let i = 0; i < keys.length; i++) {
          if (this.studentOcc[keys[i] * m.N + dayBase + p] !== 0) {
            o = 1;
            break;
          }
        }
      }
      this.scratchOcc[p] = o;
      // A period switched off for this class (disabled day / not its period) is not a free-period gap.
      this.scratchSkip[p] = m.studentOff[k * m.N + dayBase + p];
    }
    this.finishScan(m.studentMaxConsec);
  }

  private evenRaw(ai: number): number {
    const D = this.m.D;
    let dups = 0;
    let placed = 0;
    for (let d = 0; d < D; d++) {
      const c = this.allocDay[ai * D + d];
      placed += c;
      if (c > 1) dups += c - 1;
    }
    return Math.max(0, dups - Math.max(0, placed - D));
  }

  /** Weighted time-of-day cost of placing `v` at `slot`. */
  placementCost(v: number, slot: number): number {
    const m = this.m;
    const pv = m.vars[v];
    const start = slot - Math.floor(slot / m.P) * m.P;
    let raw = 0;
    for (const ai of pv.members) raw += this.windowMismatch(m.allocs[ai].window, start, pv.size);
    return raw * m.wTod;
  }

  /** Row kinds: 0 = teacher-day, 1 = student-key-day, 2 = allocation. */
  private rowCost(kind: number, res: number, day: number): number {
    const m = this.m;
    if (kind === 0) {
      this.scanTeacher(res, day);
      return m.wGap * this.gapOut + m.wFat * this.overOut;
    }
    if (kind === 1) {
      this.scanStudent(res, day);
      return m.wGap * this.gapOut + m.wFat * this.overOut;
    }
    return m.wEven * this.evenRaw(res);
  }

  /** Collects the unique cost rows touched by moving the given variables on the given days. */
  collectRows(vs: number[], days: number[]): void {
    const m = this.m;
    this.rowSet.clear();
    this.rowKeys.length = 0;
    for (const v of vs) {
      for (const ai of m.vars[v].members) {
        const a = m.allocs[ai];
        for (const t of a.teachers) for (const d of days) this.addRow((t * m.D + d) * 3);
        for (const k of a.studentKeys) {
          for (const kk of m.effectiveKeys[k]) for (const d of days) this.addRow((kk * m.D + d) * 3 + 1);
        }
        this.addRow(ai * m.D * 3 + 2);
      }
    }
  }

  private addRow(key: number): void {
    if (!this.rowSet.has(key)) {
      this.rowSet.add(key);
      this.rowKeys.push(key);
    }
  }

  sumRows(): number {
    const D = this.m.D;
    let total = 0;
    for (let i = 0; i < this.rowKeys.length; i++) {
      const key = this.rowKeys[i];
      const kind = key % 3;
      const q = (key - kind) / 3;
      const res = Math.floor(q / D);
      total += this.rowCost(kind, res, q - res * D);
    }
    return total;
  }

  computeBreakdown(): SoftScoreBreakdown {
    const m = this.m;
    let gapPeriods = 0;
    let overflow = 0;
    let dups = 0;
    let window = 0;
    for (let t = 0; t < m.T; t++) {
      for (let d = 0; d < m.D; d++) {
        this.scanTeacher(t, d);
        gapPeriods += this.gapOut;
        overflow += this.overOut;
      }
    }
    for (let k = 0; k < m.S; k++) {
      for (let d = 0; d < m.D; d++) {
        this.scanStudent(k, d);
        gapPeriods += this.gapOut;
        overflow += this.overOut;
      }
    }
    for (let ai = 0; ai < m.allocs.length; ai++) dups += this.evenRaw(ai);
    for (let v = 0; v < m.vars.length; v++) {
      const slot = this.varSlot[v];
      if (slot < 0) continue;
      const start = slot - Math.floor(slot / m.P) * m.P;
      for (const ai of m.vars[v].members) window += this.windowMismatch(m.allocs[ai].window, start, m.vars[v].size);
    }
    const evenDistribution = dups * m.wEven;
    const gaps = gapPeriods * m.wGap;
    const fatigue = overflow * m.wFat;
    const timeOfDay = window * m.wTod;
    return {
      evenDistribution,
      gaps,
      fatigue,
      timeOfDay,
      total: evenDistribution + gaps + fatigue + timeOfDay,
      raw: { duplicateDaySessions: dups, gapPeriods, consecutiveOverflow: overflow, windowMismatchPeriods: window },
    };
  }

  totalCost(): number {
    return this.computeBreakdown().total;
  }

  /** Human-readable explanation of why a session cannot be placed anywhere right now. */
  diagnose(v: number): string {
    const m = this.m;
    const pv = m.vars[v];
    const tally = new Map<number, number>();
    let candidates = 0;
    for (let d = 0; d < m.D; d++) {
      for (let s = 0; s < m.P; s++) {
        if (!m.startOk[pv.size][s]) continue;
        candidates++;
        const code = this.check(v, d, s);
        if (code !== OK) tally.set(code, (tally.get(code) ?? 0) + 1);
      }
    }
    if (candidates === 0) return 'No valid block position exists for this lesson length.';
    const parts = [...tally.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 3)
      .map(([code, n]) => `${REASON_LABELS[code]} (${n}/${candidates} slots)`);
    const teachers = new Set<string>();
    const groups = new Set<string>();
    for (const ai of pv.members) {
      for (const t of m.allocs[ai].teachers) teachers.add(m.teacherLabels[t]);
      for (const k of m.allocs[ai].studentKeys.slice(0, 2)) groups.add(m.keyLabels[k]);
    }
    return `No feasible slot. Blocked by: ${parts.join('; ')}. Teachers: ${[...teachers].join(', ')}. Groups: ${[...groups].join(', ')}.`;
  }
}

/* ========================================================================== */
/*  Hard phase: backtracking + MRV + forward checking                         */
/* ========================================================================== */

interface Frame {
  v: number;
  cands: number[];
  next: number;
  trailMark: number;
}

type StepResult = 'continue' | 'solved' | 'failed';

class HardSearch {
  private readonly e: Engine;
  private readonly m: Model;
  private rng: () => number;
  private readonly domFlag: Uint8Array;
  private readonly domSize: Int32Array;
  readonly skipped: Uint8Array;
  private readonly failWeight: Float64Array;
  private readonly neighborMark: Uint8Array;
  private readonly trail: number[] = [];
  private readonly frames: Frame[] = [];
  private needDescend = true;
  private assigned = 0;
  private toAssign = 0;
  nodes = 0;
  backtracks = 0;
  restarts = 0;
  private nodesSinceRestart = 0;
  private restartLimit: number;
  private bestAssigned = -1;
  bestSlots: Int32Array;
  bestRooms: Int32Array;

  constructor(engine: Engine, rng: () => number, restartNodeLimit: number) {
    this.e = engine;
    this.m = engine.m;
    this.rng = rng;
    const V = this.m.vars.length;
    this.domFlag = new Uint8Array(V * this.m.N);
    this.domSize = new Int32Array(V);
    this.skipped = new Uint8Array(V);
    this.failWeight = new Float64Array(V).fill(1);
    this.neighborMark = new Uint8Array(V);
    this.restartLimit = Math.max(200, restartNodeLimit);
    this.bestSlots = new Int32Array(V).fill(-1);
    this.bestRooms = new Int32Array(this.m.totalMembers).fill(-1);
  }

  /** Builds initial domains from the current (locked-only) state. */
  initDomains(): void {
    const m = this.m;
    for (let v = 0; v < m.vars.length; v++) {
      if (this.e.varSlot[v] >= 0) continue;
      const size = m.vars[v].size;
      for (let d = 0; d < m.D; d++) {
        for (const s of m.startList[size]) {
          if (this.e.check(v, d, s) === OK) {
            this.domFlag[v * m.N + d * m.P + s] = 1;
            this.domSize[v]++;
          }
        }
      }
      if (this.domSize[v] === 0) this.skipped[v] = 1; // can never be placed: reported as unplaced
      else this.toAssign++;
    }
    this.saveBest();
    this.bestAssigned = 0;
  }

  get remaining(): number {
    return this.toAssign - this.assigned;
  }

  private saveBest(): void {
    this.bestSlots.set(this.e.varSlot);
    this.bestRooms.set(this.e.varRooms);
    this.bestAssigned = this.assigned;
  }

  private pickVar(): number {
    const m = this.m;
    let best = -1;
    let bestKey = Infinity;
    let bestTie = -Infinity;
    for (let v = 0; v < m.vars.length; v++) {
      if (this.e.varSlot[v] >= 0 || this.skipped[v] !== 0) continue;
      // Constrained / blocked / concession sessions first, refined by MRV and failure weights.
      const prioBonus = 1 + m.vars[v].priority * 0.05;
      const key = (this.domSize[v] / this.failWeight[v]) / prioBonus;
      const pv = m.vars[v];
      const tie = pv.size * 100 + pv.members.length * 10 + this.rng();
      if (key < bestKey || (key === bestKey && tie > bestTie)) {
        best = v;
        bestKey = key;
        bestTie = tie;
      }
    }
    return best;
  }

  private orderedValues(v: number): number[] {
    const m = this.m;
    const scored: { slot: number; score: number }[] = [];
    const base = v * m.N;
    for (let slot = 0; slot < m.N; slot++) {
      if (this.domFlag[base + slot] !== 0) scored.push({ slot, score: this.e.valueHeuristic(v, slot) + this.rng() * 1.5 });
    }
    scored.sort((a, b) => a.score - b.score);
    return scored.map((s) => s.slot);
  }

  private removeValue(u: number, slot: number): void {
    this.domFlag[u * this.m.N + slot] = 0;
    this.domSize[u]--;
    this.trail.push(u * this.m.N + slot);
  }

  private restoreTrail(mark: number): void {
    const N = this.m.N;
    while (this.trail.length > mark) {
      const idx = this.trail.pop() as number;
      this.domFlag[idx] = 1;
      this.domSize[Math.floor(idx / N)]++;
    }
  }

  /** Re-checks every remaining value of u. Returns false when the domain becomes empty. */
  private refilterAll(u: number): boolean {
    const m = this.m;
    const size = m.vars[u].size;
    for (let d = 0; d < m.D; d++) {
      for (const s of m.startList[size]) {
        const slot = d * m.P + s;
        if (this.domFlag[u * m.N + slot] !== 0 && this.e.check(u, d, s) !== OK) this.removeValue(u, slot);
      }
    }
    return this.domSize[u] > 0;
  }

  /** Re-checks only values of u on `day` that overlap the periods [start, start + size). */
  private refilterWindow(u: number, day: number, start: number, size: number): boolean {
    const m = this.m;
    const uSize = m.vars[u].size;
    for (const s of m.startList[uSize]) {
      if (s > start + size - 1 || s + uSize - 1 < start) continue;
      const slot = day * m.P + s;
      if (this.domFlag[u * m.N + slot] !== 0 && this.e.check(u, day, s) !== OK) this.removeValue(u, slot);
    }
    return this.domSize[u] > 0;
  }

  /** Forward checking after `v` was placed. Returns false on a domain wipe-out. */
  private forwardCheck(v: number): boolean {
    const m = this.m;
    const pv = m.vars[v];
    const slot = this.e.varSlot[v];
    const day = Math.floor(slot / m.P);
    const start = slot - day * m.P;
    const mark = this.neighborMark;
    for (let i = 0; i < pv.neighbors.length; i++) mark[pv.neighbors[i]] = 1;
    let ok = true;
    for (let u = 0; u < m.vars.length; u++) {
      if (this.e.varSlot[u] >= 0 || this.skipped[u] !== 0) continue;
      const alive = mark[u] !== 0 ? this.refilterAll(u) : this.refilterWindow(u, day, start, pv.size);
      if (!alive) {
        this.failWeight[u] += 1;
        ok = false;
        break;
      }
    }
    for (let i = 0; i < pv.neighbors.length; i++) mark[pv.neighbors[i]] = 0;
    return ok;
  }

  step(): StepResult {
    if (this.assigned >= this.toAssign) return 'solved';
    const e = this.e;
    const m = this.m;
    if (this.needDescend) {
      const v = this.pickVar();
      if (v < 0) return 'solved';
      this.frames.push({ v, cands: this.orderedValues(v), next: 0, trailMark: this.trail.length });
      this.needDescend = false;
    }
    const top = this.frames[this.frames.length - 1];
    while (top.next < top.cands.length) {
      const slot = top.cands[top.next++];
      const day = Math.floor(slot / m.P);
      if (e.check(top.v, day, slot - day * m.P) !== OK) continue;
      e.place(top.v, slot);
      this.assigned++;
      this.nodes++;
      this.nodesSinceRestart++;
      if (this.forwardCheck(top.v)) {
        if (this.assigned > this.bestAssigned) this.saveBest();
        this.needDescend = true;
        return 'continue';
      }
      this.restoreTrail(top.trailMark);
      e.unplace(top.v);
      this.assigned--;
      this.backtracks++;
    }
    // All values of this variable failed: backtrack to the previous variable.
    this.frames.pop();
    if (this.frames.length === 0) return 'failed';
    const parent = this.frames[this.frames.length - 1];
    this.restoreTrail(parent.trailMark);
    e.unplace(parent.v);
    this.assigned--;
    this.backtracks++;
    return 'continue';
  }

  /** Randomised restart once the node budget is exhausted. Failure weights are kept. */
  maybeRestart(): boolean {
    if (this.nodesSinceRestart < this.restartLimit) return false;
    for (let i = this.frames.length - 1; i >= 0; i--) this.e.unplace(this.frames[i].v);
    this.frames.length = 0;
    this.restoreTrail(0);
    this.assigned = 0;
    this.needDescend = true;
    this.restarts++;
    this.nodesSinceRestart = 0;
    this.restartLimit = Math.ceil(this.restartLimit * 1.4);
    return true;
  }
}

/** Places still-unplaced sessions at their best feasible slot (no backtracking). */
function greedyInsert(engine: Engine, rng: () => number): number {
  const m = engine.m;
  const pending: number[] = [];
  for (let v = 0; v < m.vars.length; v++) if (engine.varSlot[v] < 0) pending.push(v);
  pending.sort((a, b) => m.vars[b].priority - m.vars[a].priority || m.vars[b].size - m.vars[a].size || m.vars[b].members.length - m.vars[a].members.length);
  let placed = 0;
  for (const v of pending) {
    let bestSlot = -1;
    let bestScore = Infinity;
    for (let d = 0; d < m.D; d++) {
      for (const s of m.startList[m.vars[v].size]) {
        if (engine.check(v, d, s) !== OK) continue;
        const slot = d * m.P + s;
        const score = engine.valueHeuristic(v, slot) + rng() * 0.5;
        if (score < bestScore) {
          bestScore = score;
          bestSlot = slot;
        }
      }
    }
    if (bestSlot >= 0) {
      const day = Math.floor(bestSlot / m.P);
      engine.check(v, day, bestSlot - day * m.P); // refresh scratch rooms for the winning slot
      engine.place(v, bestSlot);
      placed++;
    }
  }
  return placed;
}

/* ========================================================================== */
/*  Solve orchestration                                                       */
/* ========================================================================== */

let stopRequested = false;
let running = false;

function post(message: WorkerResponse): void {
  ctx.postMessage(message);
}

async function solve(req: SolveRequest): Promise<SolveResult> {
  const t0 = performance.now();
  const opts: SolverOptions = { ...DEFAULT_SOLVER_OPTIONS, ...(req.options ?? {}) };
  const rng = createRng(opts.seed);
  const elapsed = (): number => performance.now() - t0;

  let phase: SolverPhase = 'preparing';
  let lastEmit = 0;
  let bestSoft = Infinity;
  let temperature = opts.initialTemperature;
  let annealIterations = 0;
  let annealAccepted = 0;
  let search: HardSearch | null = null;

  const progress = (message: string, softCost: number): SolverProgress => ({
    phase,
    elapsedMs: Math.round(elapsed()),
    placedSessions: engine ? engine.placedCount() : 0,
    totalSessions: model.vars.length,
    placedPeriods: engine ? engine.placedPeriods() : 0,
    totalPeriods: model.totalPeriods,
    softCost,
    bestSoftCost: Number.isFinite(bestSoft) ? bestSoft : softCost,
    nodesVisited: search ? search.nodes : 0,
    backtracks: search ? search.backtracks : 0,
    restarts: search ? search.restarts : 0,
    annealIterations,
    temperature,
    message,
  });
  const emit = (message: string, force = false, softCost?: number): void => {
    const now = performance.now();
    if (!force && now - lastEmit < opts.progressIntervalMs) return;
    lastEmit = now;
    post({ type: 'progress', payload: progress(message, softCost ?? engine.totalCost()) });
  };

  /* ------------------------------- 1. prepare ------------------------------- */
  const built = buildModel(req.institution);
  if (built.model === null) throw new SolverInputError('The institution data is invalid.', built.errors);
  const model = built.model;
  const warnings = [...built.warnings];
  const engine = new Engine(model);
  const lockedVar = new Uint8Array(model.vars.length);
  emit('Preparing model', true, 0);

  // Pin locked slots.
  const roomIndex = new Map(model.roomIds.map((id, i) => [id, i]));
  const forced = new Int32Array(model.maxMembers);
  // The members of a parallel block are ONE variable, so their locked slots (same block,
  // day and period) must be pinned together, each with its own room.
  const pinGroups = new Map<string, TimetableSlot[]>();
  req.lockedSlots.forEach((slot, n) => {
    if (!slot.isLocked) return;
    const ai = model.allocIndexById.get(slot.allocationId);
    if (ai === undefined) {
      warnings.push(`Locked slot "${slot.id}" references unknown allocation "${slot.allocationId}"; ignored.`);
      return;
    }
    if (slot.day < 0 || slot.day >= model.D || slot.startPeriod < 0 || slot.startPeriod >= model.P) {
      warnings.push(`Locked slot "${slot.id}" is outside the school week; ignored.`);
      return;
    }
    if (slot.length !== model.allocs[ai].blockSize) {
      warnings.push(`Locked slot "${slot.id}" could not be honoured: length differs from the allocation block size.`);
      return;
    }
    const first = model.varsByAlloc[ai][0];
    const blockId = first === undefined ? null : model.vars[first].blockId;
    const key = blockId === null ? `slot:${n}` : `block:${blockId}@${slot.day}:${slot.startPeriod}`;
    const group = pinGroups.get(key);
    if (group) group.push(slot);
    else pinGroups.set(key, [slot]);
  });

  for (const group of pinGroups.values()) {
    const slot = group[0];
    const ai = model.allocIndexById.get(slot.allocationId) as number;
    const v = model.varsByAlloc[ai].find((u) => engine.varSlot[u] < 0);
    if (v === undefined) {
      warnings.push(`Locked slot "${slot.id}": all sessions of "${model.allocs[ai].id}" are already pinned; ignored.`);
      continue;
    }
    const pv = model.vars[v];
    forced.fill(-1);
    for (const member of group) {
      const mi = pv.members.indexOf(model.allocIndexById.get(member.allocationId) as number);
      const ri = roomIndex.get(member.roomId);
      if (ri !== undefined && mi >= 0) forced[mi] = ri;
    }
    const code = engine.check(v, slot.day, slot.startPeriod, forced);
    if (code !== OK) {
      warnings.push(`Locked slot "${slot.id}" could not be honoured: ${REASON_LABELS[code]}.`);
      continue;
    }
    engine.place(v, slot.day * model.P + slot.startPeriod);
    lockedVar[v] = 1;
  }

  /* ------------------------ 2. hard constraints (search) ---------------------- */
  phase = 'hard';
  const hardStart = performance.now();
  search = new HardSearch(engine, rng, opts.restartNodeLimit);
  search.initDomains();
  let solved = search.remaining === 0;
  let exhausted = false;
  const hardDeadline = hardStart + opts.hardTimeLimitMs;

  while (!solved && !exhausted && !stopRequested) {
    const sliceEnd = performance.now() + 30;
    let status: StepResult = 'continue';
    let steps = 0;
    while (status === 'continue') {
      status = search.step();
      if (status === 'continue') search.maybeRestart();
      if ((++steps & 15) === 0 && performance.now() >= sliceEnd) break;
    }
    if (status === 'solved') solved = true;
    else if (status === 'failed') exhausted = true;
    if (solved || exhausted) break;
    if (performance.now() >= hardDeadline) break;
    emit(`Backtracking: ${search.remaining} sessions left`);
    await yieldToEventLoop();
  }

  if (!solved) {
    // Over-constrained / out of time / stopped: keep the best partial assignment found.
    engine.loadSnapshot(search.bestSlots, search.bestRooms);
    warnings.push(
      exhausted
        ? 'The search proved that not every session can be placed with the current hard constraints; the best partial timetable is returned.'
        : stopRequested
          ? 'Stopped before every session was placed; the best partial timetable is returned.'
          : 'The hard-constraint search ran out of time; the best partial timetable is returned.',
    );
  }
  const hardPhaseMs = Math.round(performance.now() - hardStart);

  /* ------------------------------- 3. repair -------------------------------- */
  phase = 'repair';
  const repaired = greedyInsert(engine, rng);
  if (repaired > 0 && !solved) warnings.push(`Greedy repair placed ${repaired} additional session(s).`);
  emit('Repairing unplaced sessions', true);

  /* --------------------------- 4. simulated annealing ------------------------- */
  phase = 'soft';
  const softStart = performance.now();
  const movable: number[] = [];
  for (let v = 0; v < model.vars.length; v++) if (engine.varSlot[v] >= 0 && lockedVar[v] === 0) movable.push(v);

  let current = engine.totalCost();
  bestSoft = current;
  const bestSlots = new Int32Array(engine.varSlot);
  const bestRooms = new Int32Array(engine.varRooms);
  const oldRoomsA = new Int32Array(model.maxMembers);
  const oldRoomsB = new Int32Array(model.maxMembers);

  const saveRooms = (v: number, target: Int32Array): void => {
    const pv = model.vars[v];
    for (let i = 0; i < pv.members.length; i++) target[i] = engine.varRooms[pv.roomOffset + i];
  };

  const tryMove = (T: number): void => {
    const v = movable[Math.floor(rng() * movable.length)];
    const pv = model.vars[v];
    const starts = model.startList[pv.size];
    const nd = Math.floor(rng() * model.D);
    const ns = starts[Math.floor(rng() * starts.length)];
    const newSlot = nd * model.P + ns;
    const oldSlot = engine.varSlot[v];
    if (newSlot === oldSlot) return;
    annealIterations++;
    const oldDay = Math.floor(oldSlot / model.P);
    engine.collectRows([v], oldDay === nd ? [nd] : [oldDay, nd]);
    const before = engine.sumRows() + engine.placementCost(v, oldSlot);
    saveRooms(v, oldRoomsA);
    engine.unplace(v);
    if (engine.check(v, nd, ns) !== OK) {
      engine.placeWithRooms(v, oldSlot, oldRoomsA);
      return;
    }
    engine.place(v, newSlot);
    const delta = engine.sumRows() + engine.placementCost(v, newSlot) - before;
    if (delta <= 0 || rng() < Math.exp(-delta / T)) {
      current += delta;
      annealAccepted++;
    } else {
      engine.unplace(v);
      engine.placeWithRooms(v, oldSlot, oldRoomsA);
    }
  };

  const trySwap = (T: number): void => {
    const v1 = movable[Math.floor(rng() * movable.length)];
    const v2 = movable[Math.floor(rng() * movable.length)];
    if (v1 === v2 || model.vars[v1].size !== model.vars[v2].size) return;
    const s1 = engine.varSlot[v1];
    const s2 = engine.varSlot[v2];
    if (s1 === s2) return;
    annealIterations++;
    const d1 = Math.floor(s1 / model.P);
    const d2 = Math.floor(s2 / model.P);
    engine.collectRows([v1, v2], d1 === d2 ? [d1] : [d1, d2]);
    const before = engine.sumRows() + engine.placementCost(v1, s1) + engine.placementCost(v2, s2);
    saveRooms(v1, oldRoomsA);
    saveRooms(v2, oldRoomsB);
    engine.unplace(v1);
    engine.unplace(v2);
    if (engine.check(v1, d2, s2 - d2 * model.P) !== OK) {
      engine.placeWithRooms(v1, s1, oldRoomsA);
      engine.placeWithRooms(v2, s2, oldRoomsB);
      return;
    }
    engine.place(v1, s2);
    if (engine.check(v2, d1, s1 - d1 * model.P) !== OK) {
      engine.unplace(v1);
      engine.placeWithRooms(v1, s1, oldRoomsA);
      engine.placeWithRooms(v2, s2, oldRoomsB);
      return;
    }
    engine.place(v2, s1);
    const delta = engine.sumRows() + engine.placementCost(v1, s2) + engine.placementCost(v2, s1) - before;
    if (delta <= 0 || rng() < Math.exp(-delta / T)) {
      current += delta;
      annealAccepted++;
    } else {
      engine.unplace(v2);
      engine.unplace(v1);
      engine.placeWithRooms(v1, s1, oldRoomsA);
      engine.placeWithRooms(v2, s2, oldRoomsB);
    }
  };

  if (movable.length > 0 && opts.softTimeLimitMs > 0 && current > 0 && !stopRequested) {
    const softDeadline = softStart + opts.softTimeLimitMs;
    const ratio = Math.max(1e-9, opts.finalTemperature) / Math.max(1e-9, opts.initialTemperature);
    while (!stopRequested) {
      const now = performance.now();
      if (now >= softDeadline) break;
      const sliceEnd = now + 30;
      let iter = 0;
      while (true) {
        if ((iter & 127) === 0) {
          const frac = Math.min(1, (performance.now() - softStart) / opts.softTimeLimitMs);
          temperature = opts.initialTemperature * Math.pow(ratio, frac);
        }
        if (movable.length >= 2 && rng() < 0.35) trySwap(temperature);
        else tryMove(temperature);
        if (current < bestSoft - 1e-9) {
          bestSoft = current;
          bestSlots.set(engine.varSlot);
          bestRooms.set(engine.varRooms);
        }
        if ((++iter & 127) === 0 && performance.now() >= sliceEnd) break;
      }
      emit('Optimising soft constraints', false, current);
      await yieldToEventLoop();
    }
    // Restore the best state seen (annealing may end slightly above it).
    engine.loadSnapshot(bestSlots, bestRooms);
  }
  const softPhaseMs = Math.round(performance.now() - softStart);

  /* ----------------------------- 5. finalise result --------------------------- */
  phase = 'finalizing';
  const repairedAfter = greedyInsert(engine, rng);
  if (repairedAfter > 0) warnings.push(`${repairedAfter} previously unplaced session(s) fit after optimisation and were added.`);

  const breakdown = engine.computeBreakdown();
  bestSoft = breakdown.total;
  const slots: TimetableSlot[] = [];
  const unplaced: UnplacedLesson[] = [];
  const allocationById = new Map(req.institution.allocations.map((a) => [a.id, a]));
  for (let v = 0; v < model.vars.length; v++) {
    const pv = model.vars[v];
    const slot = engine.varSlot[v];
    if (slot < 0) {
      const reason = engine.diagnose(v);
      for (const ai of pv.members) {
        unplaced.push({ allocationId: model.allocs[ai].id, sessionIndex: pv.sessionIndex, blockSize: pv.size, reason });
      }
      continue;
    }
    const day = Math.floor(slot / model.P);
    const start = slot - day * model.P;
    for (let i = 0; i < pv.members.length; i++) {
      const alloc = allocationById.get(model.allocs[pv.members[i]].id) as LessonAllocation;
      slots.push({
        id: `${alloc.id}#${pv.sessionIndex}`,
        allocationId: alloc.id,
        subjectId: alloc.subjectId,
        day,
        startPeriod: start,
        length: pv.size,
        roomId: engine.varRooms[pv.roomOffset + i] >= 0 ? model.roomIds[engine.varRooms[pv.roomOffset + i]] : '',
        teacherIds: [...alloc.teacherIds],
        classIds: [...alloc.target.classIds],
        subBatchIds: [...alloc.target.subBatchIds],
        parallelBlockId: alloc.parallelBlockId,
        isLocked: lockedVar[v] === 1,
      });
    }
  }

  const placedSessions = engine.placedCount();
  const result: SolveResult = {
    status: unplaced.length === 0 ? 'complete' : 'partial',
    stoppedByUser: stopRequested,
    slots,
    unplaced,
    softScore: breakdown,
    stats: {
      totalSessions: model.vars.length,
      placedSessions,
      totalPeriods: model.totalPeriods,
      placedPeriods: engine.placedPeriods(),
      nodesVisited: search.nodes,
      backtracks: search.backtracks,
      restarts: search.restarts,
      annealIterations,
      annealAccepted,
      hardPhaseMs,
      softPhaseMs,
    },
    warnings,
    elapsedMs: Math.round(elapsed()),
  };
  return result;
}

/* ========================================================================== */
/*  Message handling                                                          */
/* ========================================================================== */

ctx.onmessage = (event: MessageEvent<WorkerRequest>): void => {
  const msg = event.data;
  if (msg.type === 'stop') {
    stopRequested = true;
    return;
  }
  if (msg.type === 'start') {
    if (running) {
      post({ type: 'error', payload: { message: 'The solver is already running.', details: [] } });
      return;
    }
    running = true;
    stopRequested = false;
    // Clear `running` BEFORE posting so a client may start the next run as soon as it
    // receives the response.
    solve(msg.payload)
      .then((result) => {
        running = false;
        post({ type: 'complete', payload: result });
      })
      .catch((err: unknown) => {
        running = false;
        if (err instanceof SolverInputError) {
          post({ type: 'error', payload: { message: err.message, details: err.details } });
        } else {
          const message = err instanceof Error ? err.message : String(err);
          post({ type: 'error', payload: { message: `Solver failed: ${message}`, details: [] } });
        }
      });
  }
};
