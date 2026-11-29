/**
 * Demo institution: "Greenfield Public School" (Grades 8-11).
 *
 * What it exercises
 * - Split batches: every class of Grades 8-10 is split into two lab batches. The batches
 *   rotate between Science Lab and Computer Lab in two PARALLEL BLOCKS (split_rotation),
 *   so one batch is in each lab at the same time (double periods).
 * - Merged classes: PE is taught to merged groups (8A+8B, 9A+9B, 10A+10B+11S) on the
 *   ground; Art & Craft is merged for 8A+8B and 9A+9B in the auditorium (double period).
 * - Elective block (CBCS style): Grade 11 Science students pick Computer Science OR
 *   Biology; both run in parallel in the same periods.
 * - Teacher unavailability: part-time / visiting teachers and teachers with fixed
 *   commitments are blocked on specific days and periods.
 * - Fixed breaks: short break after P3 and lunch after P5; blocks never cross them.
 */

import { DEFAULT_CONSTRAINTS } from '../types/timetable';
import type {
  AllocationTarget,
  BlockSize,
  ClassGroup,
  Institution,
  LessonAllocation,
  ParallelBlock,
  PeriodDefinition,
  Room,
  SubBatch,
  Subject,
  Teacher,
} from '../types/timetable';

/* ------------------------------ time structure ----------------------------- */

const WORKING_DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday'];
const MON = 0;
const TUE = 1;
const WED = 2;
const FRI = 4;

const PERIODS: PeriodDefinition[] = [
  { index: 0, label: 'P1', startTime: '08:30', endTime: '09:15', kind: 'teaching' },
  { index: 1, label: 'P2', startTime: '09:15', endTime: '10:00', kind: 'teaching' },
  { index: 2, label: 'P3', startTime: '10:00', endTime: '10:45', kind: 'teaching' },
  { index: 3, label: 'Short Break', startTime: '10:45', endTime: '11:05', kind: 'break' },
  { index: 4, label: 'P4', startTime: '11:05', endTime: '11:50', kind: 'teaching' },
  { index: 5, label: 'P5', startTime: '11:50', endTime: '12:35', kind: 'teaching' },
  { index: 6, label: 'Lunch', startTime: '12:35', endTime: '13:15', kind: 'break' },
  { index: 7, label: 'P6', startTime: '13:15', endTime: '14:00', kind: 'teaching' },
  { index: 8, label: 'P7', startTime: '14:00', endTime: '14:45', kind: 'teaching' },
  { index: 9, label: 'P8', startTime: '14:45', endTime: '15:30', kind: 'teaching' },
];

const ALL_PERIODS = PERIODS.map((p) => p.index);
const AFTERNOON = [7, 8, 9];

interface Unavailable {
  day: number;
  periods: number[];
}

/** Builds the day x period availability matrix (true = available). */
function makeAvailability(unavailable: Unavailable[] = []): boolean[][] {
  const matrix = WORKING_DAYS.map(() => PERIODS.map(() => true));
  for (const u of unavailable) {
    for (const p of u.periods) matrix[u.day][p] = false;
  }
  return matrix;
}

/* --------------------------------- rooms ---------------------------------- */

const ROOMS: Room[] = [
  { id: 'room-8a', name: 'Room 8A', capacity: 40, type: 'classroom' },
  { id: 'room-8b', name: 'Room 8B', capacity: 40, type: 'classroom' },
  { id: 'room-9a', name: 'Room 9A', capacity: 40, type: 'classroom' },
  { id: 'room-9b', name: 'Room 9B', capacity: 40, type: 'classroom' },
  { id: 'room-10a', name: 'Room 10A', capacity: 40, type: 'classroom' },
  { id: 'room-10b', name: 'Room 10B', capacity: 40, type: 'classroom' },
  { id: 'room-11s', name: 'Room 11 Science', capacity: 30, type: 'classroom' },
  { id: 'room-spare', name: 'Spare Classroom', capacity: 40, type: 'classroom' },
  { id: 'lab-sci-1', name: 'Science Lab 1', capacity: 30, type: 'science_lab' },
  { id: 'lab-sci-2', name: 'Science Lab 2', capacity: 30, type: 'science_lab' },
  { id: 'lab-comp-1', name: 'Computer Lab 1', capacity: 30, type: 'computer_lab' },
  { id: 'lab-comp-2', name: 'Computer Lab 2', capacity: 30, type: 'computer_lab' },
  { id: 'ground', name: 'Playground', capacity: 200, type: 'ground' },
  { id: 'auditorium', name: 'Auditorium', capacity: 150, type: 'auditorium' },
];

/* -------------------------------- subjects -------------------------------- */

const SUBJECTS: Subject[] = [
  { id: 'eng', name: 'English', code: 'ENG', color: '#3b82f6', category: 'theory', requiredRoomType: 'classroom', preferredWindow: 'any' },
  { id: 'mat', name: 'Mathematics', code: 'MAT', color: '#ef4444', category: 'theory', requiredRoomType: 'classroom', preferredWindow: 'morning' },
  { id: 'sci', name: 'Science', code: 'SCI', color: '#10b981', category: 'theory', requiredRoomType: 'classroom', preferredWindow: 'morning' },
  { id: 'soc', name: 'Social Science', code: 'SOC', color: '#f59e0b', category: 'theory', requiredRoomType: 'classroom', preferredWindow: 'any' },
  { id: 'hin', name: 'Hindi', code: 'HIN', color: '#8b5cf6', category: 'theory', requiredRoomType: 'classroom', preferredWindow: 'any' },
  { id: 'phy', name: 'Physics', code: 'PHY', color: '#06b6d4', category: 'theory', requiredRoomType: 'classroom', preferredWindow: 'morning' },
  { id: 'che', name: 'Chemistry', code: 'CHE', color: '#84cc16', category: 'theory', requiredRoomType: 'classroom', preferredWindow: 'morning' },
  { id: 'scilab', name: 'Science Lab', code: 'S-LAB', color: '#14b8a6', category: 'lab', requiredRoomType: 'science_lab', preferredWindow: 'afternoon' },
  { id: 'cslab', name: 'Computer Lab', code: 'C-LAB', color: '#6366f1', category: 'lab', requiredRoomType: 'computer_lab', preferredWindow: 'afternoon' },
  { id: 'phylab', name: 'Physics Lab', code: 'P-LAB', color: '#0ea5e9', category: 'lab', requiredRoomType: 'science_lab', preferredWindow: 'afternoon' },
  { id: 'chelab', name: 'Chemistry Lab', code: 'CH-LAB', color: '#65a30d', category: 'lab', requiredRoomType: 'science_lab', preferredWindow: 'afternoon' },
  { id: 'cs-elec', name: 'Computer Science (Elective)', code: 'CS-E', color: '#4f46e5', category: 'elective', requiredRoomType: 'computer_lab', preferredWindow: 'any' },
  { id: 'bio-elec', name: 'Biology (Elective)', code: 'BIO-E', color: '#22c55e', category: 'elective', requiredRoomType: 'classroom', preferredWindow: 'any' },
  { id: 'pe', name: 'Physical Education', code: 'PE', color: '#f97316', category: 'activity', requiredRoomType: 'ground', preferredWindow: 'afternoon' },
  { id: 'art', name: 'Art & Craft', code: 'ART', color: '#ec4899', category: 'activity', requiredRoomType: 'classroom', preferredWindow: 'afternoon' },
];

/* -------------------------------- teachers -------------------------------- */

interface TeacherSeed {
  id: string;
  name: string;
  code: string;
  subjectIds: string[];
  maxPerDay?: number;
  maxPerWeek?: number;
  unavailable?: Unavailable[];
}

const TEACHER_SEEDS: TeacherSeed[] = [
  { id: 'tch-anita', name: 'Anita Menon', code: 'ANM', subjectIds: ['eng'] },
  { id: 'tch-joseph', name: 'Joseph Mathew', code: 'JSM', subjectIds: ['eng'] },
  { id: 'tch-rajesh', name: 'Rajesh Nair', code: 'RJN', subjectIds: ['mat'] },
  { id: 'tch-suresh', name: 'Suresh Babu', code: 'SRB', subjectIds: ['mat'] },
  { id: 'tch-priya', name: 'Priya Varma', code: 'PRV', subjectIds: ['sci', 'scilab'] },
  { id: 'tch-hari', name: 'Hari Krishnan', code: 'HRK', subjectIds: ['sci', 'scilab'] },
  { id: 'tch-vinod', name: 'Vinod Kurup', code: 'VNK', subjectIds: ['sci', 'scilab', 'phy', 'phylab'], maxPerWeek: 28 },
  { id: 'tch-lakshmi', name: 'Dr. Lakshmi Pillai', code: 'LKP', subjectIds: ['che', 'chelab', 'bio-elec'], unavailable: [{ day: MON, periods: AFTERNOON }] },
  { id: 'tch-george', name: 'George Thomas', code: 'GRT', subjectIds: ['soc'] },
  { id: 'tch-fathima', name: 'Fathima Beevi', code: 'FTB', subjectIds: ['soc'] },
  // Part-time: first period on Wednesday and every Friday afternoon are blocked.
  { id: 'tch-sarala', name: 'Sarala Devi', code: 'SRD', subjectIds: ['hin'], unavailable: [{ day: WED, periods: [0] }, { day: FRI, periods: AFTERNOON }] },
  { id: 'tch-manoj', name: 'Manoj Kumar', code: 'MNK', subjectIds: ['hin'] },
  { id: 'tch-divya', name: 'Divya Ramesh', code: 'DVR', subjectIds: ['cslab'] },
  // Teaches a university course on Tuesday mornings.
  { id: 'tch-faisal', name: 'Faisal Rahman', code: 'FSR', subjectIds: ['cslab', 'cs-elec'], unavailable: [{ day: TUE, periods: [0, 1, 2] }] },
  // Coaches inter-school teams on Wednesday afternoons.
  { id: 'tch-sunil', name: 'Sunil Kumar', code: 'SNK', subjectIds: ['pe'], maxPerWeek: 20, unavailable: [{ day: WED, periods: AFTERNOON }] },
  // Visiting faculty: only Monday, Wednesday and Thursday.
  { id: 'tch-anand', name: 'Anand Raj', code: 'ANR', subjectIds: ['art'], maxPerWeek: 12, unavailable: [{ day: TUE, periods: ALL_PERIODS }, { day: FRI, periods: ALL_PERIODS }] },
];

const TEACHERS: Teacher[] = TEACHER_SEEDS.map((s) => ({
  id: s.id,
  name: s.name,
  code: s.code,
  subjectIds: s.subjectIds,
  maxPeriodsPerDay: s.maxPerDay ?? 6,
  maxPeriodsPerWeek: s.maxPerWeek ?? 30,
  maxConsecutivePeriods: 3,
  availability: makeAvailability(s.unavailable ?? []),
}));

/* ------------------------- classes, batches, lessons ------------------------ */

interface ClassSeed {
  id: string;
  name: string;
  level: number;
  students: number;
  batchSizes: [number, number];
  teachers: { eng: string; mat: string; sci: string; soc: string; hin: string; cs: string };
}

const T_GROUP_1 = { eng: 'tch-anita', mat: 'tch-rajesh', soc: 'tch-george', hin: 'tch-sarala', cs: 'tch-divya' };
const T_GROUP_2 = { mat: 'tch-suresh', soc: 'tch-fathima', hin: 'tch-manoj', cs: 'tch-faisal' };

const CLASS_SEEDS: ClassSeed[] = [
  { id: '8a', name: '8A', level: 8, students: 36, batchSizes: [18, 18], teachers: { ...T_GROUP_1, sci: 'tch-priya' } },
  { id: '8b', name: '8B', level: 8, students: 35, batchSizes: [18, 17], teachers: { ...T_GROUP_1, sci: 'tch-priya' } },
  { id: '9a', name: '9A', level: 9, students: 36, batchSizes: [18, 18], teachers: { ...T_GROUP_1, sci: 'tch-hari' } },
  { id: '9b', name: '9B', level: 9, students: 34, batchSizes: [17, 17], teachers: { ...T_GROUP_2, eng: 'tch-anita', sci: 'tch-hari' } },
  { id: '10a', name: '10A', level: 10, students: 35, batchSizes: [18, 17], teachers: { ...T_GROUP_2, eng: 'tch-joseph', sci: 'tch-vinod' } },
  { id: '10b', name: '10B', level: 10, students: 33, batchSizes: [17, 16], teachers: { ...T_GROUP_2, eng: 'tch-joseph', sci: 'tch-vinod' } },
];

const CLASSES: ClassGroup[] = [
  ...CLASS_SEEDS.map((c) => ({
    id: c.id,
    name: `Grade ${c.name}`,
    level: c.level,
    studentCount: c.students,
    homeRoomId: `room-${c.id}`,
  })),
  { id: '11s', name: 'Grade 11 Science', level: 11, stream: 'Science', studentCount: 24, homeRoomId: 'room-11s' },
];

const SUB_BATCHES: SubBatch[] = [
  ...CLASS_SEEDS.flatMap((c) => [
    { id: `${c.id}-b1`, classId: c.id, name: `${c.name} Batch 1`, studentCount: c.batchSizes[0] },
    { id: `${c.id}-b2`, classId: c.id, name: `${c.name} Batch 2`, studentCount: c.batchSizes[1] },
  ]),
  // Elective groups of Grade 11 Science (students choose one).
  { id: '11s-cs', classId: '11s', name: '11 Science - Computer Science group', studentCount: 10 },
  { id: '11s-bio', classId: '11s', name: '11 Science - Biology group', studentCount: 14 },
];

const ALLOCATIONS: LessonAllocation[] = [];
const PARALLEL_BLOCKS: ParallelBlock[] = [];

function addAllocation(
  id: string,
  subjectId: string,
  teacherIds: string[],
  target: Partial<AllocationTarget>,
  periodsPerWeek: number,
  extra: Partial<Pick<LessonAllocation, 'blockSize' | 'requiredRoomType' | 'parallelBlockId' | 'fixedRoomId'>> = {},
): void {
  ALLOCATIONS.push({
    id,
    subjectId,
    teacherIds,
    target: { classIds: target.classIds ?? [], subBatchIds: target.subBatchIds ?? [] },
    periodsPerWeek,
    blockSize: extra.blockSize ?? (1 as BlockSize),
    requiredRoomType: extra.requiredRoomType,
    fixedRoomId: extra.fixedRoomId,
    parallelBlockId: extra.parallelBlockId,
  });
}

function addParallelBlock(block: ParallelBlock): void {
  PARALLEL_BLOCKS.push(block);
}

// Grades 8-10: core subjects (whole class) + rotating lab batches.
for (const c of CLASS_SEEDS) {
  const whole = { classIds: [c.id] };
  addAllocation(`${c.id}-eng`, 'eng', [c.teachers.eng], whole, 5);
  addAllocation(`${c.id}-mat`, 'mat', [c.teachers.mat], whole, 6);
  addAllocation(`${c.id}-sci`, 'sci', [c.teachers.sci], whole, 5);
  addAllocation(`${c.id}-soc`, 'soc', [c.teachers.soc], whole, 5);
  addAllocation(`${c.id}-hin`, 'hin', [c.teachers.hin], whole, 4);

  const b1 = { subBatchIds: [`${c.id}-b1`] };
  const b2 = { subBatchIds: [`${c.id}-b2`] };
  const rot1 = `pb-${c.id}-lab-1`;
  const rot2 = `pb-${c.id}-lab-2`;
  const lab = { blockSize: 2 as BlockSize };

  // Rotation 1: Batch 1 in Science Lab while Batch 2 is in Computer Lab.
  addAllocation(`${c.id}-scilab-b1`, 'scilab', [c.teachers.sci], b1, 2, { ...lab, parallelBlockId: rot1 });
  addAllocation(`${c.id}-cslab-b2`, 'cslab', [c.teachers.cs], b2, 2, { ...lab, parallelBlockId: rot1 });
  addParallelBlock({
    id: rot1,
    name: `${c.name} lab rotation 1`,
    kind: 'split_rotation',
    allocationIds: [`${c.id}-scilab-b1`, `${c.id}-cslab-b2`],
  });

  // Rotation 2: the batches swap labs.
  addAllocation(`${c.id}-scilab-b2`, 'scilab', [c.teachers.sci], b2, 2, { ...lab, parallelBlockId: rot2 });
  addAllocation(`${c.id}-cslab-b1`, 'cslab', [c.teachers.cs], b1, 2, { ...lab, parallelBlockId: rot2 });
  addParallelBlock({
    id: rot2,
    name: `${c.name} lab rotation 2`,
    kind: 'split_rotation',
    allocationIds: [`${c.id}-scilab-b2`, `${c.id}-cslab-b1`],
  });
}

// Grade 11 Science: whole-class subjects, whole-class labs and the elective block.
{
  const whole = { classIds: ['11s'] };
  addAllocation('11s-eng', 'eng', ['tch-joseph'], whole, 5);
  addAllocation('11s-mat', 'mat', ['tch-suresh'], whole, 6);
  addAllocation('11s-phy', 'phy', ['tch-vinod'], whole, 5);
  addAllocation('11s-che', 'che', ['tch-lakshmi'], whole, 5);
  addAllocation('11s-phylab', 'phylab', ['tch-vinod'], whole, 2, { blockSize: 2 });
  addAllocation('11s-chelab', 'chelab', ['tch-lakshmi'], whole, 2, { blockSize: 2 });

  addAllocation('11s-cs-elec', 'cs-elec', ['tch-faisal'], { subBatchIds: ['11s-cs'] }, 5, { parallelBlockId: 'pb-11s-elective' });
  addAllocation('11s-bio-elec', 'bio-elec', ['tch-lakshmi'], { subBatchIds: ['11s-bio'] }, 5, { parallelBlockId: 'pb-11s-elective' });
  addParallelBlock({
    id: 'pb-11s-elective',
    name: 'Grade 11 Science elective block',
    kind: 'elective',
    allocationIds: ['11s-cs-elec', '11s-bio-elec'],
  });
}

// Merged classes: PE on the ground (2 periods/week for each merged group).
addAllocation('pe-8', 'pe', ['tch-sunil'], { classIds: ['8a', '8b'] }, 2);
addAllocation('pe-9', 'pe', ['tch-sunil'], { classIds: ['9a', '9b'] }, 2);
addAllocation('pe-10-11', 'pe', ['tch-sunil'], { classIds: ['10a', '10b', '11s'] }, 2);

// Merged classes: Art & Craft as one double period in the auditorium (70 students).
addAllocation('art-8', 'art', ['tch-anand'], { classIds: ['8a', '8b'] }, 2, { blockSize: 2, requiredRoomType: 'auditorium' });
addAllocation('art-9', 'art', ['tch-anand'], { classIds: ['9a', '9b'] }, 2, { blockSize: 2, requiredRoomType: 'auditorium' });

/* -------------------------------- aggregate -------------------------------- */

export const demoInstitution: Institution = {
  id: 'inst-greenfield',
  name: 'Greenfield Public School',
  config: {
    workingDays: WORKING_DAYS,
    periods: PERIODS,
    halfDayStartPeriod: 7,
  },
  classes: CLASSES,
  subBatches: SUB_BATCHES,
  subjects: SUBJECTS,
  teachers: TEACHERS,
  rooms: ROOMS,
  allocations: ALLOCATIONS,
  parallelBlocks: PARALLEL_BLOCKS,
  constraints: DEFAULT_CONSTRAINTS,
};

/** Returns an independent deep copy, safe to edit in the UI or post to a worker. */
export function createDemoInstitution(): Institution {
  return structuredClone(demoInstitution);
}
