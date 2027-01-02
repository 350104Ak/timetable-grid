/**
 * Domain model for the timetable generator.
 *
 * Conventions
 * - Days and periods are 0-based indices. `periods` contains BOTH teaching periods
 *   and fixed breaks (assembly, recess, lunch), so a period index is a position in the
 *   school day. Breaks are never teachable.
 * - A "session" is one placement of a lesson (`blockSize` consecutive periods).
 *   A LessonAllocation with `periodsPerWeek = 6` and `blockSize = 2` has 3 sessions.
 * - Student groups: a lesson targets whole classes (`classIds`), sub-batches
 *   (`subBatchIds`) or both. A whole-class lesson occupies the class and every one of
 *   its sub-batches; a sub-batch lesson occupies only that sub-batch. Each class is
 *   assumed to have ONE split scheme (its sub-batches partition the class).
 */

export type ID = string;

export type RoomType = 'classroom' | 'science_lab' | 'computer_lab' | 'auditorium' | 'ground';
export type SubjectCategory = 'theory' | 'lab' | 'elective' | 'activity';
export type TimeWindow = 'morning' | 'afternoon' | 'any';
export type BlockSize = 1 | 2 | 3;
export type PeriodKind = 'teaching' | 'break';

/** How the allocations inside a ParallelBlock relate to each other. */
export type ParallelBlockKind =
  /** CBCS-style electives: students pick ONE of the parallel groups. */
  | 'elective'
  /** Batch rotation: batch 1 does lesson A while batch 2 does lesson B. */
  | 'split_rotation';

/* -------------------------------------------------------------------------- */
/*  Institution                                                               */
/* -------------------------------------------------------------------------- */

export interface PeriodDefinition {
  /** Position in the school day, 0..n-1, in order, breaks included. */
  index: number;
  label: string;
  /** "HH:mm" */
  startTime: string;
  /** "HH:mm" */
  endTime: string;
  kind: PeriodKind;
}

export interface InstitutionConfig {
  /** Names of working days, e.g. ["Monday", ... "Friday"]. */
  workingDays: string[];
  periods: PeriodDefinition[];
  /**
   * Index of the first period of the second half-day (normally the first period after
   * lunch). Multi-period blocks may not straddle this boundary.
   */
  halfDayStartPeriod: number;
}

export interface ClassGroup {
  id: ID;
  name: string;
  /** Grade / year, e.g. 8, 9, 10, 11. */
  level: number;
  stream?: string;
  studentCount: number;
  /** Preferred room for whole-class lessons. */
  homeRoomId?: ID;
}

/** A split of a class (lab batch, language group, elective group, ...). */
export interface SubBatch {
  id: ID;
  classId: ID;
  name: string;
  studentCount: number;
}

export interface Subject {
  id: ID;
  name: string;
  code: string;
  /** Any CSS colour / design token used by the UI. */
  color: string;
  category: SubjectCategory;
  requiredRoomType: RoomType;
  /** Soft preference: analytical subjects early, labs/activities later. */
  preferredWindow: TimeWindow;
}

export interface Teacher {
  id: ID;
  name: string;
  /** Short code shown in grids, e.g. "ANM". */
  code: string;
  /** Subjects the teacher is qualified for (used for validation warnings). */
  subjectIds: ID[];
  maxPeriodsPerDay: number;
  maxPeriodsPerWeek: number;
  /** Soft limit: longer back-to-back runs are penalised. */
  maxConsecutivePeriods: number;
  /** availability[day][period] === true when the teacher can be scheduled. */
  availability: boolean[][];
}

export interface Room {
  id: ID;
  name: string;
  capacity: number;
  type: RoomType;
}

/* -------------------------------------------------------------------------- */
/*  Lessons                                                                   */
/* -------------------------------------------------------------------------- */

export interface AllocationTarget {
  /** Whole classes. More than one entry = merged classes taught together. */
  classIds: ID[];
  /** Sub-batches (may span classes, e.g. a combined lab batch). */
  subBatchIds: ID[];
}

export interface LessonAllocation {
  id: ID;
  subjectId: ID;
  /** Co-teaching: every listed teacher is required for every session. */
  teacherIds: ID[];
  target: AllocationTarget;
  periodsPerWeek: number;
  /** Consecutive periods per session (1 = single, 2 = double, 3 = triple). */
  blockSize: BlockSize;
  /** Overrides the subject's room type (e.g. merged classes in an auditorium). */
  requiredRoomType?: RoomType;
  /** Forces one specific room. */
  fixedRoomId?: ID;
  /** Allocations sharing a block are scheduled at exactly the same time. */
  parallelBlockId?: ID;
  /** Hard cap on sessions of this allocation per day (default derived from load). */
  maxSessionsPerDay?: number;
}

/**
 * Synchronised group of allocations: elective (CBCS) groups or rotating lab batches.
 * Session k of every member is placed at the same day/period.
 * Members must have equal sessions/blockSize and must not share teachers or students.
 */
export interface ParallelBlock {
  id: ID;
  name: string;
  kind: ParallelBlockKind;
  allocationIds: ID[];
}

/* -------------------------------------------------------------------------- */
/*  Constraints                                                               */
/* -------------------------------------------------------------------------- */

/**
 * Toggleable hard constraints. Always enforced (not toggleable): no double-booking of
 * teachers/students/rooms, fixed breaks, contiguous half-day blocks, parallel-block
 * synchronisation.
 */
export interface HardConstraintSettings {
  teacherAvailability: boolean;
  /** Max periods per day / per week for teachers. */
  teacherLoadLimits: boolean;
  /** Room type must match the lesson. */
  roomTypeMatch: boolean;
  /** Room capacity must fit the student group. */
  roomCapacity: boolean;
  /** Cap on sessions of one allocation per day. */
  sessionsPerDayLimit: boolean;
}

/** Priority weights, 0 (ignore) .. 100 (very important). */
export interface SoftConstraintWeights {
  evenDistribution: number;
  gapMinimization: number;
  fatigueConsecutive: number;
  timeOfDayAlignment: number;
}

export interface ConstraintSettings {
  hard: HardConstraintSettings;
  soft: SoftConstraintWeights;
  /** Soft limit on back-to-back periods for student groups. */
  maxConsecutiveStudentPeriods: number;
}

export const DEFAULT_CONSTRAINTS: ConstraintSettings = {
  hard: {
    teacherAvailability: true,
    teacherLoadLimits: true,
    roomTypeMatch: true,
    roomCapacity: true,
    sessionsPerDayLimit: true,
  },
  soft: {
    evenDistribution: 70,
    gapMinimization: 60,
    fatigueConsecutive: 50,
    timeOfDayAlignment: 40,
  },
  maxConsecutiveStudentPeriods: 5,
};

/* -------------------------------------------------------------------------- */
/*  Institution aggregate + output                                            */
/* -------------------------------------------------------------------------- */

export interface Institution {
  id: ID;
  name: string;
  config: InstitutionConfig;
  classes: ClassGroup[];
  subBatches: SubBatch[];
  subjects: Subject[];
  teachers: Teacher[];
  rooms: Room[];
  allocations: LessonAllocation[];
  parallelBlocks: ParallelBlock[];
  constraints: ConstraintSettings;
}

/** One placed (or pinned) session of one allocation. */
export interface TimetableSlot {
  /** Stable id: `${allocationId}#${sessionIndex}` for solver output. */
  id: ID;
  allocationId: ID;
  subjectId: ID;
  day: number;
  /** First period index of the block. */
  startPeriod: number;
  /** Number of consecutive periods (= allocation.blockSize). */
  length: number;
  roomId: ID;
  teacherIds: ID[];
  classIds: ID[];
  subBatchIds: ID[];
  parallelBlockId?: ID;
  /** Pinned slots are honoured by the solver and never moved. */
  isLocked: boolean;
}

/* -------------------------------------------------------------------------- */
/*  Solver configuration, progress and results                                */
/* -------------------------------------------------------------------------- */

export interface SolverOptions {
  /** Seed for the deterministic PRNG (same seed + same input = same output). */
  seed: number;
  /** Wall-clock budget for the backtracking phase. */
  hardTimeLimitMs: number;
  /** Wall-clock budget for simulated annealing. */
  softTimeLimitMs: number;
  /** Minimum interval between progress messages. */
  progressIntervalMs: number;
  initialTemperature: number;
  finalTemperature: number;
  /** Backtracking nodes before the first randomised restart (grows 1.4x each time). */
  restartNodeLimit: number;
}

export const DEFAULT_SOLVER_OPTIONS: SolverOptions = {
  seed: 20260101,
  hardTimeLimitMs: 20_000,
  softTimeLimitMs: 8_000,
  progressIntervalMs: 250,
  initialTemperature: 8,
  finalTemperature: 0.1,
  restartNodeLimit: 4_000,
};

export type SolverPhase = 'preparing' | 'hard' | 'repair' | 'soft' | 'finalizing';

export interface SolverProgress {
  phase: SolverPhase;
  elapsedMs: number;
  placedSessions: number;
  totalSessions: number;
  placedPeriods: number;
  totalPeriods: number;
  /** Weighted soft-constraint cost of the current state (lower is better). */
  softCost: number;
  /** Best soft cost seen so far (equals softCost until annealing starts). */
  bestSoftCost: number;
  nodesVisited: number;
  backtracks: number;
  restarts: number;
  annealIterations: number;
  temperature: number;
  message: string;
}

export interface UnplacedLesson {
  allocationId: ID;
  sessionIndex: number;
  blockSize: number;
  reason: string;
}

export interface SoftScoreBreakdown {
  /** Weighted costs (raw count x weight / 10). */
  evenDistribution: number;
  gaps: number;
  fatigue: number;
  timeOfDay: number;
  total: number;
  raw: {
    /** Extra same-day sessions of an allocation beyond what is unavoidable. */
    duplicateDaySessions: number;
    /** Free teaching periods between first and last lesson (teachers + student groups). */
    gapPeriods: number;
    /** Periods beyond the max-consecutive limit (teachers + student groups). */
    consecutiveOverflow: number;
    /** Periods placed outside a subject's preferred half-day. */
    windowMismatchPeriods: number;
  };
}

export interface SolveStats {
  totalSessions: number;
  placedSessions: number;
  totalPeriods: number;
  placedPeriods: number;
  nodesVisited: number;
  backtracks: number;
  restarts: number;
  annealIterations: number;
  annealAccepted: number;
  hardPhaseMs: number;
  softPhaseMs: number;
}

/** Plain-language account of what is still wrong and what would fix it. */
export interface SolveReport {
  errorCount: number;
  errors: string[];
  /** Making all of these changes removes every error. */
  solutions: string[];
  /** Places where flexible mode went slightly past a teacher rule. */
  loosened: string[];
  /**
   * The error-free timetable behind `solutions`. Passed back on the next Generate, so making
   * the suggested changes is certain to work.
   */
  hint: PlacementHint[];
}

export interface PlacementHint {
  allocationId: ID;
  day: number;
  startPeriod: number;
}

export interface SolveResult {
  /** `complete` = every session placed with zero hard violations. */
  status: 'complete' | 'partial';
  /** True when the user pressed "Stop & Keep Best". */
  stoppedByUser: boolean;
  slots: TimetableSlot[];
  unplaced: UnplacedLesson[];
  softScore: SoftScoreBreakdown;
  stats: SolveStats;
  warnings: string[];
  elapsedMs: number;
  report?: SolveReport;
}

export interface SolveRequest {
  institution: Institution;
  /** Slots with isLocked=true are pinned; unlocked slots are ignored. */
  lockedSlots: TimetableSlot[];
  options?: Partial<SolverOptions>;
}

/* -------------------------------------------------------------------------- */
/*  Web Worker messages                                                       */
/* -------------------------------------------------------------------------- */

export type WorkerRequest =
  | { type: 'start'; payload: SolveRequest }
  /** Stop & Keep Best: finish the current phase quickly and return the best state. */
  | { type: 'stop' };

export type WorkerResponse =
  | { type: 'progress'; payload: SolverProgress }
  | { type: 'complete'; payload: SolveResult }
  | { type: 'error'; payload: { message: string; details: string[] } };
