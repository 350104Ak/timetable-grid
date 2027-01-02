import { ActionTeacherAssignmentPanel, type TeacherPeriodAssignment } from './components/ActionTeacherAssignmentPanel';
import PeriodClassSelect from './periods/PeriodClassSelect';
import { formatTime12h, formatTimeRange12h } from './periods/periodClassRules';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import * as XLSX from 'xlsx';
import { DEFAULT_CONSTRAINTS } from './types/timetable';
import type {
  ClassGroup,
  ConstraintSettings,
  Institution,
  LessonAllocation,
  PeriodDefinition,
  PeriodKind,
  Subject,
  Teacher,
  SolveResult,
  TimetableSlot,
} from './types/timetable';
import { useTimetableSolver } from './hooks/useTimetableSolver';
import {
  downloadColorCodedTimetableExcel,
  exportTimetableToPdfView,
  type ExportClassTimetable,
  type ExportSlot,
  type ExportTimetablePayload,
} from './professionalTimetableExport';
import { ExcelPreviewModal, PdfPreviewModal } from './components/TimetablePreviewModal';

type WorkingDay = Institution['config']['workingDays'][number];
type BlockSizeValue = LessonAllocation['blockSize'];

const ALL_DAYS: WorkingDay[] = [
  'Monday',
  'Tuesday',
  'Wednesday',
  'Thursday',
  'Friday',
  'Saturday',
  'Sunday',
];

const DEFAULT_SUBJECT_PERIODS = 4;
const DEFAULT_MAX_CONSECUTIVE = 3;

const STORAGE_INSTITUTION_KEY = 'timetable_grid_institution_v1';
const STORAGE_LOCKED_SLOTS_KEY = 'timetable_grid_locked_slots_v1';

type ListTab = 'classes' | 'teachers' | 'subjects' | 'days' | 'periods' | 'assigned';
type ActionTab = 'classes' | 'teachers' | 'subjects' | 'days' | 'periods' | 'assign';
type ActionMode = 'add' | 'remove' | 'edit';
type AdvancedTab = 'concessions' | 'blocking' | 'reserve' | 'pattern';
type BlockingScope = 'teacher' | 'subject';

type PeriodDisabledMap = Record<string, WorkingDay[]>;

interface PeriodAssignmentRule {
  id: string;
  scope: BlockingScope;
  targetId: string;
  day: WorkingDay | 'ALL';
  periodIndex: number;
}

function getPeriodKey(p: PeriodDefinition, idx: number): string {
  const rec = p as unknown as Record<string, unknown>;
  if (typeof rec.id === 'string' && rec.id.trim()) return rec.id;
  return `period_${idx}_${p.label}`;
}

function readDisabledDaysByPeriod(inst: Institution): PeriodDisabledMap {
  const rec = inst.config as unknown as Record<string, unknown>;
  const raw = rec.disabledDaysByPeriod;
  if (!raw || typeof raw !== 'object') return {};
  const result: PeriodDisabledMap = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (Array.isArray(v)) {
      result[k] = v.filter((d): d is WorkingDay =>
        ALL_DAYS.includes(d as WorkingDay),
      );
    }
  }
  return result;
}

function writeDisabledDaysByPeriod(
  inst: Institution,
  map: PeriodDisabledMap,
): Institution {
  return {
    ...inst,
    config: {
      ...inst.config,
      disabledDaysByPeriod: map,
    } as Institution['config'],
  };
}

function readPeriodAssignmentRules(inst: Institution): PeriodAssignmentRule[] {
  const rec = inst.config as unknown as Record<string, unknown>;
  const raw = rec.periodAssignmentRules;
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
    .map((item, idx) => {
      const scope: BlockingScope = item.scope === 'subject' ? 'subject' : 'teacher';
      const rawDay = String(item.day ?? 'ALL');
      const day: WorkingDay | 'ALL' =
        rawDay === 'ALL' || !ALL_DAYS.includes(rawDay as WorkingDay)
          ? 'ALL'
          : (rawDay as WorkingDay);
      const periodIndex =
        typeof item.periodIndex === 'number' && Number.isInteger(item.periodIndex)
          ? item.periodIndex
          : 0;
      return {
        id: typeof item.id === 'string' && item.id ? item.id : `rule_${idx}`,
        scope,
        targetId: String(item.targetId ?? ''),
        day,
        periodIndex,
      };
    })
    .filter((r) => Boolean(r.targetId));
}

function writePeriodAssignmentRules(
  inst: Institution,
  rules: PeriodAssignmentRule[],
): Institution {
  return {
    ...inst,
    config: {
      ...inst.config,
      periodAssignmentRules: rules,
    } as Institution['config'],
  };
}

function parseTimeToMinutes(timeStr: string): number | null {
  const match = /^(\d{1,2}):(\d{2})$/.exec(timeStr.trim());
  if (!match) return null;
  const h = Number(match[1]);
  const m = Number(match[2]);
  if (h < 0 || h > 23 || m < 0 || m > 59) return null;
  return h * 60 + m;
}

function formatMinutesToTime(totalMinutes: number): string {
  const wrapped = ((totalMinutes % 1440) + 1440) % 1440;
  const h = Math.floor(wrapped / 60);
  const m = wrapped % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

function getDurationMinutes(startStr: string, endStr: string, fallback = 45): number {
  const startMin = parseTimeToMinutes(startStr);
  const endMin = parseTimeToMinutes(endStr);
  if (startMin === null || endMin === null) return fallback;
  const diff = endMin - startMin;
  if (diff > 0 && diff <= 360) return diff;
  return fallback;
}

function computeNextEndTime(startStr: string, gapMinutes: number): string {
  const startMin = parseTimeToMinutes(startStr);
  if (startMin === null) return '09:45';
  const safeGap = gapMinutes > 0 && gapMinutes <= 360 ? gapMinutes : 45;
  return formatMinutesToTime(startMin + safeGap);
}

/* ------------------------------------------------------------------ */
/*  Period ids, class scopes, assignments and diagnostics (helpers)    */
/* ------------------------------------------------------------------ */

type PeriodWithId = PeriodDefinition & { id?: string };
type PeriodClassScopeMap = Record<string, string[]>;

const LEGACY_TEACHER_ASSIGNMENTS_KEY = 'timetable_grid_teacher_assignments_v1';

function remapRecordKeys<T>(
  rec: Record<string, T>,
  mapping: Map<string, string>,
): Record<string, T> {
  const out: Record<string, T> = {};
  for (const [k, v] of Object.entries(rec)) out[mapping.get(k) ?? k] = v;
  return out;
}

function getAcademicYearLabel(now: Date = new Date()): string {
  const startYear = now.getMonth() >= 5 ? now.getFullYear() : now.getFullYear() - 1;
  return `${startYear}-${String((startYear + 1) % 100).padStart(2, '0')}`;
}

function readPeriodClassScopes(inst: Institution): PeriodClassScopeMap {
  const raw = (inst.config as unknown as Record<string, unknown>).periodClassScopes;
  if (!raw || typeof raw !== 'object') return {};
  const out: PeriodClassScopeMap = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (!Array.isArray(v)) continue;
    const ids = v.map(String).filter(Boolean);
    if (ids.length > 0) out[k] = ids;
  }
  return out;
}

function writePeriodClassScopes(inst: Institution, map: PeriodClassScopeMap): Institution {
  return {
    ...inst,
    config: { ...inst.config, periodClassScopes: map } as Institution['config'],
  };
}

type PeriodClassDaysMap = Record<string, Record<string, WorkingDay[]>>;

function readPeriodClassDays(inst: Institution): PeriodClassDaysMap {
  const raw = (inst.config as unknown as Record<string, unknown>).periodClassDays;
  if (!raw || typeof raw !== 'object') return {};
  const out: PeriodClassDaysMap = {};
  for (const [key, perClass] of Object.entries(raw as Record<string, unknown>)) {
    if (!perClass || typeof perClass !== 'object') continue;
    const inner: Record<string, WorkingDay[]> = {};
    for (const [cid, days] of Object.entries(perClass as Record<string, unknown>)) {
      if (Array.isArray(days)) inner[cid] = days.filter((d): d is WorkingDay => ALL_DAYS.includes(d as WorkingDay));
    }
    if (Object.keys(inner).length > 0) out[key] = inner;
  }
  return out;
}

function writePeriodClassDays(inst: Institution, map: PeriodClassDaysMap): Institution {
  return {
    ...inst,
    config: { ...inst.config, periodClassDays: map } as Institution['config'],
  };
}

function makeCellOpenChecker(inst: Institution): (periodKey: string, classId: string, day: string) => boolean {
  const disabled = readDisabledDaysByPeriod(inst);
  const scopes = readPeriodClassScopes(inst);
  const classDays = readPeriodClassDays(inst);
  return (periodKey, classId, day) => {
    const scope = scopes[periodKey];
    if (scope && !scope.includes(classId)) return false;
    if ((disabled[periodKey] ?? []).includes(day as WorkingDay)) return false;
    const on = classDays[periodKey]?.[classId];
    if (on && !on.includes(day as WorkingDay)) return false;
    return true;
  };
}

function readTeacherAssignments(inst: Institution): TeacherPeriodAssignment[] {
  const raw = (inst.config as unknown as Record<string, unknown>).teacherPeriodAssignments;
  return Array.isArray(raw) ? (raw as TeacherPeriodAssignment[]) : [];
}

function writeTeacherAssignments(
  inst: Institution,
  list: TeacherPeriodAssignment[],
): Institution {
  return {
    ...inst,
    config: { ...inst.config, teacherPeriodAssignments: list } as Institution['config'],
  };
}

interface LooseAssignment {
  teacherId?: unknown;
  classId?: unknown;
  scopeMode?: unknown;
  subjects?: Record<string, { selected?: boolean; periods?: unknown } | undefined>;
}

function asLoose(a: TeacherPeriodAssignment): LooseAssignment {
  return a as unknown as LooseAssignment;
}

function getSlotClassIds(slot: TimetableSlot, inst: Institution): string[] {
  const ids = new Set<string>(Array.isArray(slot.classIds) ? slot.classIds : []);
  const legacy = (slot as unknown as { classId?: string }).classId;
  if (legacy) ids.add(legacy);
  for (const sbId of Array.isArray(slot.subBatchIds) ? slot.subBatchIds : []) {
    const sb = inst.subBatches.find((s) => s.id === sbId);
    if (sb) ids.add(sb.classId);
  }
  return Array.from(ids);
}

function getSlotCells(
  slot: TimetableSlot,
  workingDays: WorkingDay[],
  periods: PeriodDefinition[],
): { day: WorkingDay; periodIndexes: number[] } | null {
  const { day, periodIndex } = getSlotDayAndPeriod(slot, workingDays, periods);
  if (!day || periodIndex < 0) return null;
  const rec = slot as unknown as Record<string, unknown>;
  const len =
    typeof rec.length === 'number' && rec.length >= 1 ? Math.floor(rec.length) : 1;
  const periodIndexes: number[] = [];
  for (let i = 0; i < len; i++) {
    if (periodIndex + i < periods.length) periodIndexes.push(periodIndex + i);
  }
  return { day, periodIndexes };
}

interface ClassCapacity {
  open: number;
  regular: number;
  extra: number;
  offCells: number;
  foreignPeriods: number;
}

function getClassCapacity(inst: Institution, classId: string): ClassCapacity {
  const scopes = readPeriodClassScopes(inst);
  const isOpen = makeCellOpenChecker(inst);
  const out: ClassCapacity = { open: 0, regular: 0, extra: 0, offCells: 0, foreignPeriods: 0 };
  inst.config.periods.forEach((p, pIdx) => {
    if (p.kind === 'break') return;
    const key = getPeriodKey(p, pIdx);
    const scope = scopes[key];
    if (scope && !scope.includes(classId)) {
      out.foreignPeriods += 1;
      return;
    }
    for (const day of inst.config.workingDays) {
      if (!isOpen(key, classId, day)) out.offCells += 1;
      else if (scope) out.extra += 1;
      else out.regular += 1;
    }
  });
  out.open = out.regular + out.extra;
  return out;
}

function getOpenCellsForClass(inst: Institution, classId: string): number {
  return getClassCapacity(inst, classId).open;
}

function getSubjectClassIds(inst: Institution, subject: Subject): string[] {
  const valid = new Set(inst.classes.map((c) => c.id));
  const ids = new Set<string>();
  for (const a of inst.allocations) {
    if (a.subjectId !== subject.id) continue;
    for (const cid of a.target.classIds) ids.add(cid);
    for (const bid of a.target.subBatchIds) {
      const sb = inst.subBatches.find((b) => b.id === bid);
      if (sb) ids.add(sb.classId);
    }
  }
  const direct = (subject as { classId?: string }).classId;
  if (direct) ids.add(direct);
  return Array.from(ids).filter((id) => valid.has(id));
}

function subjectMatchesClass(inst: Institution, subject: Subject, classId: string): boolean {
  if (!classId || classId === 'ALL') return true;
  const ids = getSubjectClassIds(inst, subject);
  return ids.length === 0 || ids.includes(classId);
}

function getTeacherMinPerDay(teacher: Teacher): number {
  const rec = teacher as unknown as Record<string, unknown>;
  const raw = rec.minPeriodsPerDay ?? rec.minPerDay ?? 0;
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Math.min(20, Math.round(n));
}

function getTeacherCapacity(inst: Institution, teacher: Teacher): number {
  const isOpen = makeCellOpenChecker(inst);
  let total = 0;
  inst.config.workingDays.forEach((day, dIdx) => {
    const flags: boolean[] = [];
    inst.config.periods.forEach((p, pIdx) => {
      if (p.kind === 'break') return;
      const key = getPeriodKey(p, pIdx);
      const closed =
        (inst.classes.length > 0 && !inst.classes.some((c) => isOpen(key, c.id, day))) ||
        teacher.availability?.[dIdx]?.[pIdx] === false;
      flags.push(!closed);
    });
    let open = flags.filter(Boolean).length;
    if (teacher.maxConsecutivePeriods === 1) {
      open = 0;
      let run = 0;
      for (const f of [...flags, false]) {
        if (f) run += 1;
        else {
          open += Math.ceil(run / 2);
          run = 0;
        }
      }
    }
    total += teacher.maxPeriodsPerDay > 0 ? Math.min(open, teacher.maxPeriodsPerDay) : open;
  });
  return teacher.maxPeriodsPerWeek > 0 ? Math.min(total, teacher.maxPeriodsPerWeek) : total;
}

function syncAllocationsFromAssignments(inst: Institution): {
  allocations: LessonAllocation[];
  notes: string[];
} {
  const notes: string[] = [];
  const allocations: LessonAllocation[] = inst.allocations.map((a) => ({
    ...a,
    teacherIds: [...a.teacherIds],
    target: { classIds: [...a.target.classIds], subBatchIds: [...a.target.subBatchIds] },
  }));
  const teacherIds = new Set(inst.teachers.map((t) => t.id));
  const classIds = new Set(inst.classes.map((c) => c.id));
  const subjectIds = new Set(inst.subjects.map((s) => s.id));
  const assignedBy = new Map<string, { teacherId: string; specific: boolean }>();

  const ordered = [...readTeacherAssignments(inst)].sort(
    (x, y) =>
      Number(asLoose(x).scopeMode === 'classwise') - Number(asLoose(y).scopeMode === 'classwise'),
  );

  for (const raw of ordered) {
    const a = asLoose(raw);
    const teacherId = String(a.teacherId ?? '');
    if (!teacherIds.has(teacherId)) continue;
    const specific = a.scopeMode === 'classwise';

    for (const [subId, sel] of Object.entries(a.subjects ?? {})) {
      if (!sel?.selected || !subjectIds.has(subId)) continue;
      const parsed = parseInt(String(sel.periods ?? '0'), 10);
      const snapshotPeriods = Number.isNaN(parsed) ? 0 : clampPeriods(parsed, 0);

      const targetClassIds = specific
        ? classIds.has(String(a.classId ?? ''))
          ? [String(a.classId)]
          : []
        : Array.from(
            new Set(
              allocations.filter((x) => x.subjectId === subId).flatMap((x) => x.target.classIds),
            ),
          ).filter((id) => classIds.has(id));

      for (const classId of targetClassIds) {
        const key = `${classId}|${subId}`;
        const previous = assignedBy.get(key);
        if (previous && previous.teacherId !== teacherId && previous.specific === specific) {
          const clsName = inst.classes.find((c) => c.id === classId)?.name ?? classId;
          const subName = inst.subjects.find((s) => s.id === subId)?.name ?? subId;
          notes.push(
            `"${subName}" in ${clsName} is assigned to more than one teacher; the last assignment is used.`,
          );
        }
        assignedBy.set(key, { teacherId, specific });

        const idx = allocations.findIndex(
          (x) =>
            x.subjectId === subId &&
            x.target.subBatchIds.length === 0 &&
            x.target.classIds.length === 1 &&
            x.target.classIds[0] === classId,
        );
        if (idx >= 0) {
          allocations[idx] = { ...allocations[idx], teacherIds: [teacherId] };
        } else if (specific && snapshotPeriods > 0) {
          allocations.push({
            id: `alloc_${classId}_${subId}_asg`,
            subjectId: subId,
            teacherIds: [teacherId],
            target: { classIds: [classId], subBatchIds: [] },
            periodsPerWeek: snapshotPeriods,
            blockSize: toBlockSize(1),
          });
        }
      }
    }
  }
  return { allocations, notes };
}

function buildSolverInstitution(inst: Institution): {
  institution: Institution;
  notes: string[];
} {
  const clone = structuredClone(inst);
  const { allocations, notes } = syncAllocationsFromAssignments(inst);
  clone.allocations = allocations;

  const days = inst.config.workingDays;
  const periods = inst.config.periods;
  const pCount = periods.length;
  const disabled = readDisabledDaysByPeriod(inst);
  const isCellOpen = makeCellOpenChecker(inst);
  const allRules = readPeriodAssignmentRules(inst);

  const isUsableRule = (r: PeriodAssignmentRule): boolean => {
    const per = periods[r.periodIndex];
    return Boolean(per) && per.kind !== 'break';
  };
  const ignoredRules = allRules.filter((r) => !isUsableRule(r));
  if (ignoredRules.length > 0) {
    notes.push(
      `${ignoredRules.length} period assignment(s) point at a break or a missing period and were ignored.`,
    );
  }
  const teacherRules = allRules.filter((r) => r.scope === 'teacher' && isUsableRule(r));
  const subjectRules = allRules.filter((r) => r.scope === 'subject' && isUsableRule(r));

  clone.teachers = clone.teachers.map((t) => {
    const avail = resizeAvailability(t.availability, days.length, pCount);
    periods.forEach((p, pIdx) => {
      for (const day of disabled[getPeriodKey(p, pIdx)] ?? []) {
        const dIdx = days.indexOf(day);
        if (dIdx >= 0) avail[dIdx][pIdx] = false;
      }
    });
    days.forEach((day, dIdx) => {
      const allowed = new Set<number>();
      let restricted = false;
      for (const rule of teacherRules) {
        if (rule.targetId !== t.id) continue;
        if (rule.day !== 'ALL' && rule.day !== day) continue;
        restricted = true;
        allowed.add(rule.periodIndex);
      }
      if (!restricted) return;
      for (let pIdx = 0; pIdx < pCount; pIdx++) {
        if (!allowed.has(pIdx)) avail[dIdx][pIdx] = false;
      }
      const stillOpen = periods.some((p, pIdx) => p.kind !== 'break' && avail[dIdx][pIdx]);
      if (!stillOpen) {
        notes.push(
          `"${t.name}" has period assignments on ${day} but those periods are disabled or unavailable, so the teacher cannot teach on ${day}.`,
        );
      }
    });
    return { ...t, availability: avail };
  });

  const classOff: Record<string, number[]> = {};
  for (const cls of inst.classes) {
    const cells: number[] = [];
    periods.forEach((p, pIdx) => {
      if (p.kind === 'break') return;
      const key = getPeriodKey(p, pIdx);
      days.forEach((day, dIdx) => {
        if (!isCellOpen(key, cls.id, day)) cells.push(dIdx * pCount + pIdx);
      });
    });
    if (cells.length > 0) classOff[cls.id] = cells;
  }

  const subjectOff: Record<string, number[]> = {};
  const usedSubjects = new Set(allocations.map((a) => a.subjectId));
  const ruleSubjectIds = Array.from(new Set(subjectRules.map((r) => r.targetId)));
  for (const subjectId of ruleSubjectIds) {
    if (!usedSubjects.has(subjectId)) {
      const name = inst.subjects.find((s) => s.id === subjectId)?.name ?? subjectId;
      notes.push(`Period assignment for "${name}" ignored: the subject is not allocated to any class.`);
      continue;
    }
    const cells: number[] = [];
    days.forEach((day, dIdx) => {
      const allowed = new Set<number>();
      for (const rule of subjectRules) {
        if (rule.targetId !== subjectId) continue;
        if (rule.day !== 'ALL' && rule.day !== day) continue;
        allowed.add(rule.periodIndex);
      }
      if (allowed.size === 0) return;
      periods.forEach((p, pIdx) => {
        if (p.kind !== 'break' && !allowed.has(pIdx)) cells.push(dIdx * pCount + pIdx);
      });
    });
    if (cells.length > 0) subjectOff[subjectId] = cells;
  }

  const minPerDayByTeacher: Record<string, number> = {};
  for (const t of clone.teachers) {
    const minVal = getTeacherMinPerDay(t);
    if (minVal > 0) {
      minPerDayByTeacher[t.id] = minVal;
    }
  }

  const cfgOut = clone.config as unknown as Record<string, unknown>;
  cfgOut.classOffCells = classOff;
  cfgOut.subjectOffCells = subjectOff;
  cfgOut.minPeriodsPerDayByTeacher = minPerDayByTeacher;

  const baseConstraints = clone.constraints ?? DEFAULT_CONSTRAINTS;
  clone.constraints = {
    ...baseConstraints,
    hard: { ...baseConstraints.hard, teacherAvailability: true },
  };

  return { institution: clone, notes };
}

interface DiagnosticResult {
  exactError: string;
  exactSolutions: string[];
  blocking: boolean;
}

function diagnoseInstitution(inst: Institution, rawReason: string): DiagnosticResult {
  const issues: string[] = [];
  const solutions: string[] = [];
  const className = (id: string): string => inst.classes.find((c) => c.id === id)?.name ?? id;
  const subjectName = (id: string): string =>
    inst.subjects.find((s) => s.id === id)?.name ?? id;

  if (inst.allocations.length === 0) {
    issues.push('No subject is allocated to any class.');
    solutions.push(
      'Add subjects (Actions -> Subjects) or assign them (Actions -> Assign Periods), then click Save.',
    );
  }

  const noTeacher = inst.allocations.filter((a) => a.teacherIds.length === 0);
  if (noTeacher.length > 0) {
    const sample = noTeacher
      .slice(0, 4)
      .map((a) => `${a.target.classIds.map(className).join('+')} · ${subjectName(a.subjectId)}`)
      .join(', ');
    issues.push(
      `${noTeacher.length} lesson(s) have no teacher (${sample}${noTeacher.length > 4 ? ', …' : ''}).`,
    );
    solutions.push('Give every lesson a teacher in Actions -> Assign Periods, then click Save.');
  }

  for (const cls of inst.classes) {
    const demand = inst.allocations
      .filter((a) => a.target.classIds.includes(cls.id))
      .reduce((sum, a) => sum + a.periodsPerWeek, 0);
    const open = getOpenCellsForClass(inst, cls.id);
    if (demand > open) {
      issues.push(
        `Class "${cls.name}" needs ${demand} periods/week but only ${open} teaching slots are open (short by ${demand - open}).`,
      );
      solutions.push(
        `Reduce "${cls.name}" subject periods by ${demand - open}, or add teaching periods / re-enable disabled period days for it.`,
      );
    }
  }

  {
    const cfgRec = inst.config as unknown as Record<string, unknown>;
    const classOff = (cfgRec.classOffCells ?? {}) as Record<string, number[]>;
    const subjectOff = (cfgRec.subjectOffCells ?? {}) as Record<string, number[]>;
    const pCount = inst.config.periods.length;
    const cellCount = pCount * inst.config.workingDays.length;
    for (const a of inst.allocations) {
      const offForSubject = subjectOff[a.subjectId];
      if (!offForSubject || offForSubject.length === 0) continue;
      for (const cid of a.target.classIds) {
        const blocked = new Set<number>([...offForSubject, ...(classOff[cid] ?? [])]);
        let usable = 0;
        for (let cell = 0; cell < cellCount; cell++) {
          if (inst.config.periods[cell % pCount]?.kind === 'break') continue;
          if (!blocked.has(cell)) usable += 1;
        }
        if (a.periodsPerWeek > usable) {
          issues.push(
            `"${subjectName(a.subjectId)}" in ${className(cid)} needs ${a.periodsPerWeek} periods/week but its period assignments leave only ${usable} usable slot(s).`,
          );
          solutions.push(
            `Remove or widen the Subject Wise period assignments for "${subjectName(a.subjectId)}" (Advanced -> Blocking), or reduce its periods.`,
          );
        }
      }
    }
  }

  let totalTeacherCapacity = 0;
  for (const teacher of inst.teachers) {
    const mine = inst.allocations.filter((a) => a.teacherIds.includes(teacher.id));
    const demand = mine.reduce((sum, a) => sum + a.periodsPerWeek, 0);
    const capacity = getTeacherCapacity(inst, teacher);
    const minPerDay = getTeacherMinPerDay(teacher);
    if (minPerDay > 0 && teacher.maxPeriodsPerDay > 0 && minPerDay > teacher.maxPeriodsPerDay) {
      issues.push(
        `Teacher "${teacher.name}" has Minimum / Day (${minPerDay}) higher than Max / Day (${teacher.maxPeriodsPerDay}).`,
      );
      solutions.push(
        `Lower Minimum / Day for "${teacher.name}" or set it to No Limit in Concessions.`,
      );
    }
    totalTeacherCapacity += capacity;
    if (demand > capacity) {
      const weekly = teacher.maxPeriodsPerWeek > 0 && demand > teacher.maxPeriodsPerWeek;
      issues.push(
        `Teacher "${teacher.name}" is given ${demand} periods/week but can take at most ${capacity} (Max/Week ${teacher.maxPeriodsPerWeek || 'No Limit'}, Max/Day ${teacher.maxPeriodsPerDay || 'No Limit'}, off-slots included).`,
      );
      solutions.push(
        weekly
          ? `Raise "${teacher.name}" Max/Week to at least ${demand} in Concessions, or move ${demand - capacity} period(s) to another teacher.`
          : `Re-enable off-slots / raise Max/Day for "${teacher.name}", or move ${demand - capacity} period(s) to another teacher.`,
      );
    }
  }

  const lessonSlots = inst.allocations.reduce(
    (sum, a) => sum + a.periodsPerWeek * Math.max(1, a.teacherIds.length),
    0,
  );
  if (
    inst.teachers.length > 0 &&
    inst.allocations.every((a) => a.teacherIds.length > 0) &&
    lessonSlots > totalTeacherCapacity
  ) {
    issues.push(
      `All lessons need ${lessonSlots} teacher-periods/week, but all teachers together can give only ${totalTeacherCapacity}.`,
    );
    solutions.push('Add more teachers or raise Max/Week / Max/Day limits in Concessions.');
  }

  const blocking = issues.length > 0;
  if (!blocking) {
    const constrained = inst.teachers
      .filter(
        (t) =>
          t.maxConsecutivePeriods === 1 ||
          (t.maxPeriodsPerDay > 0 && t.maxPeriodsPerDay <= 4) ||
          getTeacherMinPerDay(t) > 0 ||
          (t.availability ?? []).some((row) => row.some((v) => v === false)),
      )
      .map((t) => t.name);
    const hint =
      constrained.length > 0
        ? ` Teachers with tight limits or off-slots: ${constrained.slice(0, 6).join(', ')}.`
        : '';
    const roomHint =
      inst.rooms.length > 0
        ? ' Rooms are defined, so lessons that run at the same time also need enough compatible rooms.'
        : '';
    issues.push(
      `${rawReason} — weekly totals fit, so a daily/consecutive/minimum limit, an off-slot or a room constraint is blocking placement.${hint}${roomHint}`,
    );
    solutions.push(
      constrained.length > 0
        ? `Review Concessions for ${constrained.slice(0, 4).join(', ')}: adjust Max Continuous, Minimum / Day, Max / Day, or re-enable a blocked period.`
        : 'Adjust Max Continuous, Minimum / Day, or Max / Day in Concessions and check disabled periods/days.',
    );
    solutions.push('Click Save, then Generate again.');
  }

  return {
    exactError: issues.join(' | '),
    exactSolutions: Array.from(new Set(solutions)),
    blocking,
  };
}

function verifySolution(inst: Institution, result: SolveResult): string[] {
  const warnings: string[] = [];
  const disabled = readDisabledDaysByPeriod(inst);
  const isCellOpen = makeCellOpenChecker(inst);
  let inDisabledCell = 0;
  let outsideClassPeriods = 0;

  for (const slot of result.slots) {
    const cells = getSlotCells(slot, inst.config.workingDays, inst.config.periods);
    if (!cells) continue;
    const classIds = getSlotClassIds(slot, inst);
    for (const pIdx of cells.periodIndexes) {
      const period = inst.config.periods[pIdx];
      if (!period) continue;
      const key = getPeriodKey(period, pIdx);
      if ((disabled[key] ?? []).includes(cells.day)) inDisabledCell += 1;
      else for (const cid of classIds) if (!isCellOpen(key, cid, cells.day)) outsideClassPeriods += 1;
    }
  }
  if (inDisabledCell > 0) {
    warnings.push(`${inDisabledCell} lesson period(s) fall on a disabled period/day.`);
  }
  if (outsideClassPeriods > 0) {
    warnings.push(
      `${outsideClassPeriods} lesson period(s) were placed in a period (or on a day) that the class does not have. Please report this: the solver normally blocks such cells.`,
    );
  }
  return warnings;
}

const GENERATOR_STYLES = `
  @keyframes subtleShake {
    0%, 100% { transform: translateX(0); }
    20% { transform: translateX(-6px); }
    40% { transform: translateX(6px); }
    60% { transform: translateX(-4px); }
    80% { transform: translateX(4px); }
  }
  @keyframes ambientBgShift {
    0% { background-position: 0% 50%, 0 0, 0 0; }
    50% { background-position: 100% 50%, 12px 12px, -12px 8px; }
    100% { background-position: 0% 50%, 0 0, 0 0; }
  }
  @keyframes cardEntrance {
    from { opacity: 0; transform: translateY(8px); }
    to { opacity: 1; transform: translateY(0); }
  }
  @keyframes savedPop {
    0% { transform: scale(0.92); opacity: 0.4; }
    55% { transform: scale(1.06); opacity: 1; }
    100% { transform: scale(1); opacity: 1; }
  }
  @keyframes toastSlideIn {
    from { opacity: 0; transform: translateY(-8px) scale(0.97); }
    to { opacity: 1; transform: translateY(0) scale(1); }
  }
  .shake-alert {
    animation: subtleShake 0.36s ease-in-out;
  }
  .btn-save-anim {
    animation: savedPop 0.42s cubic-bezier(0.22, 1, 0.36, 1);
    box-shadow: 0 0 0 3px rgba(21, 128, 61, 0.25) !important;
  }
  .saved-pill-badge {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    padding: 5px 11px;
    border-radius: 999px;
    background: #dcfce7;
    border: 1px solid #86efac;
    color: #166534;
    font-size: 12px;
    font-weight: 700;
    animation: toastSlideIn 0.25s ease-out;
  }
  .generator-backdrop {
    min-height: 100vh;
    width: 100%;
    background-color: #f1f5f9;
    background-image:
      linear-gradient(135deg, #eef2ff 0%, #f8fafc 45%, #ecfeff 100%),
      radial-gradient(rgba(15, 23, 42, 0.08) 1px, transparent 1px),
      radial-gradient(rgba(37, 99, 235, 0.06) 1px, transparent 1px);
    background-size: 220% 220%, 24px 24px, 36px 36px;
    background-position: 0% 50%, 0 0, 12px 12px;
    animation: ambientBgShift 18s ease-in-out infinite;
  }
  @media (prefers-reduced-motion: reduce) {
    .generator-backdrop {
      animation: none;
      background-size: 100% 100%, 24px 24px, 36px 36px;
    }
  }
  .generator-shell {
    max-width: 1120px;
    margin: 0 auto;
    padding: 24px 18px 64px;
    font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
    color: #0f172a;
  }
  .generator-section {
    background: rgba(255, 255, 255, 0.94);
    backdrop-filter: blur(8px);
    -webkit-backdrop-filter: blur(8px);
    border: 1px solid #e2e8f0;
    border-radius: 12px;
    padding: 18px 20px;
    margin-bottom: 18px;
    box-shadow: 0 4px 16px rgba(15, 23, 42, 0.05);
    animation: cardEntrance 0.32s ease-out both;
    transition: border-color 0.2s ease, box-shadow 0.2s ease;
  }
  .generator-section:hover {
    border-color: #cbd5e1;
    box-shadow: 0 6px 20px rgba(15, 23, 42, 0.07);
  }
  .section-header-bar {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    padding-bottom: 12px;
    margin-bottom: 14px;
    border-bottom: 1px solid #e2e8f0;
  }
  .section-heading {
    margin: 0;
    font-size: 17px;
    font-weight: 700;
  }
  .tab-row {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
    align-items: center;
  }
  .action-form {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
    align-items: center;
  }
  .empty-action-notice {
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 11px 14px;
    border-radius: 8px;
    border: 1px dashed #cbd5e1;
    background: #f8fafc;
    color: #475569;
    font-size: 13px;
    font-weight: 500;
  }
  .empty-action-dot {
    width: 7px;
    height: 7px;
    border-radius: 999px;
    background: #94a3b8;
    flex-shrink: 0;
  }
  .btn-tab {
    padding: 7px 13px;
    min-height: 36px;
    border-radius: 6px;
    border: 1px solid #cbd5e1;
    background: #f8fafc;
    color: #1e293b;
    font-size: 13px;
    font-weight: 600;
    cursor: pointer;
    transition: background-color 0.15s ease, color 0.15s ease, border-color 0.15s ease, transform 0.1s ease;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 4px;
  }
  .btn-tab:hover {
    background: #e2e8f0;
    color: #0f172a;
  }
  .btn-tab:active {
    transform: scale(0.98);
  }
  .btn-tab.active {
    background: #0f172a;
    color: #ffffff;
    border-color: #0f172a;
  }
  .btn-tab.active:hover {
    background: #1e293b;
    color: #ffffff;
  }
  .btn-generate {
    padding: 7px 16px;
    min-height: 36px;
    border-radius: 6px;
    border: 1px solid #1d4ed8;
    background: #2563eb;
    color: #ffffff;
    font-size: 13px;
    font-weight: 700;
    cursor: pointer;
    transition: background-color 0.15s ease, border-color 0.15s ease, transform 0.1s ease, box-shadow 0.15s ease;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    box-shadow: 0 2px 6px rgba(37, 99, 235, 0.25);
  }
  .btn-generate:hover {
    background: #1d4ed8;
    border-color: #1e40af;
    color: #ffffff;
  }
  .btn-generate:active {
    transform: scale(0.98);
  }
  .btn-mode {
    padding: 7px 14px;
    min-height: 36px;
    border-radius: 6px;
    border: 1px solid #cbd5e1;
    background: #ffffff;
    color: #1e293b;
    font-size: 13px;
    font-weight: 600;
    cursor: pointer;
    transition: background-color 0.15s ease, color 0.15s ease, border-color 0.15s ease, transform 0.1s ease;
    display: inline-flex;
    align-items: center;
    justify-content: center;
  }
  .btn-mode:hover {
    background: #f1f5f9;
    color: #0f172a;
  }
  .btn-mode:active {
    transform: scale(0.98);
  }
  .btn-mode.active-add {
    background: #15803d;
    color: #ffffff;
    border-color: #15803d;
  }
  .btn-mode.active-add:hover {
    background: #166534;
    color: #ffffff;
  }
  .btn-mode.active-remove {
    background: #b91c1c;
    color: #ffffff;
    border-color: #b91c1c;
  }
  .btn-mode.active-remove:hover {
    background: #991b1b;
    color: #ffffff;
  }
  .btn-mode.active-edit {
    background: #1d4ed8;
    color: #ffffff;
    border-color: #1d4ed8;
  }
  .btn-mode.active-edit:hover {
    background: #1e40af;
    color: #ffffff;
  }
  .btn-remove-item {
    padding: 6px 11px;
    min-height: 34px;
    border-radius: 6px;
    border: 1px solid #fecaca;
    background: #fef2f2;
    color: #b91c1c;
    font-size: 12px;
    font-weight: 600;
    cursor: pointer;
    transition: background-color 0.15s ease, color 0.15s ease;
  }
  .btn-remove-item:hover {
    background: #fee2e2;
    color: #991b1b;
  }
  .btn-clear-time {
    padding: 6px 10px;
    min-height: 36px;
    border-radius: 6px;
    border: 1px solid #cbd5e1;
    background: #f1f5f9;
    color: #334155;
    font-size: 12px;
    font-weight: 600;
    cursor: pointer;
    transition: background-color 0.15s ease, color 0.15s ease;
  }
  .btn-clear-time:hover {
    background: #e2e8f0;
    color: #0f172a;
  }
  .time-control-group {
    display: flex;
    align-items: center;
    gap: 6px;
  }
  .mode-bar {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
    margin-bottom: 14px;
  }
  .card-grid {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(220px, 1fr));
    gap: 10px;
  }
  .item-card {
    border: 1px solid #e2e8f0;
    border-radius: 8px;
    padding: 10px 12px;
    background: #f8fafc;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    transition: border-color 0.15s ease, background-color 0.15s ease;
  }
  .item-card:hover {
    border-color: #cbd5e1;
    background: #f1f5f9;
  }
  .days-grid {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(150px, 1fr));
    gap: 8px;
  }
  .day-toggle-btn {
    padding: 9px 12px;
    min-height: 40px;
    border-radius: 8px;
    border: 1px solid #cbd5e1;
    display: flex;
    justify-content: space-between;
    align-items: center;
    font-size: 13px;
    font-weight: 600;
    cursor: pointer;
    background: #ffffff;
    color: #1e293b;
    transition: background-color 0.15s ease, border-color 0.15s ease;
  }
  .day-toggle-btn.active-day {
    background: #ecfdf5;
    border-color: #6ee7b7;
    color: #065f46;
  }
  .day-toggle-btn.leave-day {
    background: #fef2f2;
    border-color: #fecaca;
    color: #991b1b;
  }
  .period-day-unselect-box {
    border-top: 1px dashed #cbd5e1;
    padding-top: 8px;
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  .period-day-unselect-title {
    font-size: 11px;
    font-weight: 700;
    color: #475569;
  }
  .period-day-chips {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
  }
  .period-day-chip {
    padding: 4px 9px;
    border-radius: 999px;
    border: 1px solid #cbd5e1;
    background: #ffffff;
    color: #0f172a;
    font-size: 11px;
    font-weight: 600;
    cursor: pointer;
    transition: background-color 0.15s ease, color 0.15s ease, border-color 0.15s ease;
  }
  .period-day-chip.unselected {
    background: #fef2f2;
    border-color: #fca5a5;
    color: #b91c1c;
    text-decoration: line-through;
  }
  .field-input, .field-select {
    padding: 7px 10px;
    min-height: 36px;
    border: 1px solid #cbd5e1;
    border-radius: 6px;
    font-size: 13px;
    background: #ffffff;
    color: #0f172a;
    box-sizing: border-box;
    transition: border-color 0.15s ease, box-shadow 0.15s ease;
  }
  .field-input:focus, .field-select:focus {
    outline: none;
    border-color: #2563eb;
    box-shadow: 0 0 0 3px rgba(37, 99, 235, 0.14);
  }
  .confirm-reset-box {
    border: 1px solid #fca5a5;
    background: rgba(254, 242, 242, 0.95);
    color: #7f1d1d;
    border-radius: 8px;
    padding: 12px 16px;
    margin-bottom: 16px;
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    font-size: 13px;
    font-weight: 600;
  }
  .unsaved-note {
    margin-bottom: 12px;
    padding: 8px 12px;
    border-radius: 6px;
    background: rgba(255, 251, 235, 0.95);
    border: 1px solid #fde68a;
    color: #92400e;
    font-size: 12px;
    font-weight: 600;
  }
  .alert-error {
    margin-bottom: 14px;
    padding: 10px 14px;
    border-radius: 8px;
    background: rgba(254, 242, 242, 0.95);
    border: 1px solid #fca5a5;
    color: #991b1b;
    font-size: 13px;
    font-weight: 600;
  }
  .alert-info {
    margin-bottom: 14px;
    padding: 10px 14px;
    border-radius: 8px;
    background: rgba(240, 253, 244, 0.95);
    border: 1px solid #86efac;
    color: #166534;
    font-size: 13px;
    font-weight: 500;
  }
  .grid-preview-table {
    width: 100%;
    border-collapse: collapse;
    font-size: 12px;
  }
  .grid-preview-table th, .grid-preview-table td {
    border: 1px solid #cbd5e1;
    padding: 7px 9px;
    text-align: left;
    vertical-align: top;
  }
  .grid-preview-table th {
    background: #f1f5f9;
    font-weight: 700;
  }
  .adv-grid {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(260px, 1fr));
    gap: 12px;
  }
  .adv-card {
    border: 1px solid #e2e8f0;
    border-radius: 8px;
    padding: 12px;
    background: #f8fafc;
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  .concession-editor-panel {
    border: 1px solid #cbd5e1;
    background: #f8fafc;
    border-radius: 10px;
    padding: 14px 16px;
    margin-bottom: 16px;
    display: flex;
    flex-direction: column;
    gap: 14px;
  }
  .concession-limits-row {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(210px, 1fr));
    gap: 12px;
  }
  .concession-field-box {
    display: flex;
    flex-direction: column;
    gap: 6px;
    font-size: 12px;
    font-weight: 600;
    color: #334155;
    background: #ffffff;
    border: 1px solid #e2e8f0;
    border-radius: 8px;
    padding: 10px;
  }
  .concession-sub-block {
    border-top: 1px solid #e2e8f0;
    padding-top: 12px;
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  .concession-sub-title {
    font-size: 12px;
    font-weight: 700;
    color: #0f172a;
  }
  .disabled-rule-pill {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    padding: 4px 10px;
    border-radius: 999px;
    background: #fef2f2;
    border: 1px solid #fecaca;
    color: #991b1b;
    font-size: 11px;
    font-weight: 600;
  }
  .assigned-rule-pill {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    padding: 5px 11px;
    border-radius: 999px;
    background: #eff6ff;
    border: 1px solid #bfdbfe;
    color: #1e3a8a;
    font-size: 11px;
    font-weight: 600;
  }
  .reserved-info-pill {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    padding: 5px 11px;
    border-radius: 999px;
    background: #ecfdf5;
    border: 1px solid #86efac;
    color: #166534;
    font-size: 11px;
    font-weight: 700;
  }
  .disabled-rule-remove {
    border: none;
    background: transparent;
    color: inherit;
    font-weight: 700;
    cursor: pointer;
    padding: 0 2px;
    font-size: 12px;
  }

  @media (max-width: 640px) {
    .generator-shell { padding: 14px 12px 56px; }
    .generator-section { padding: 14px; }
    .action-form { flex-direction: column; align-items: stretch; gap: 10px; }
    .action-form .field-input,
    .action-form .field-select,
    .action-form .btn-mode,
    .action-form .btn-tab { width: 100% !important; min-height: 42px; }
    .time-control-group { width: 100%; }
    .time-control-group .field-input { flex: 1; min-height: 42px; }
    .tab-row .btn-tab,
    .tab-row .btn-mode,
    .tab-row .btn-generate,
    .mode-bar .btn-mode { min-height: 40px; }
    .card-grid, .adv-grid { grid-template-columns: 1fr; }
  }
`;

function clampPeriods(val: unknown, fallback = DEFAULT_SUBJECT_PERIODS): number {
  const n = Number(val);
  if (!Number.isFinite(n) || n <= 0) return fallback;
  return Math.min(40, Math.max(1, Math.round(n)));
}

function clampLimit(val: unknown, min: number, max: number, fallback: number): number {
  const n = Number(val);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.round(n)));
}

function toBlockSize(val: unknown): BlockSizeValue {
  const clamped = clampLimit(val, 1, 3, 1);
  return clamped as BlockSizeValue;
}

function makeAvailability(daysCount: number, periodsCount: number, value = true): boolean[][] {
  return Array.from({ length: Math.max(1, daysCount) }, () =>
    Array.from({ length: periodsCount }, () => value),
  );
}

function resizeAvailability(
  existing: boolean[][] | undefined,
  daysCount: number,
  periodsCount: number,
): boolean[][] {
  return Array.from({ length: Math.max(1, daysCount) }, (_, d) =>
    Array.from({ length: periodsCount }, (_, p) =>
      existing && existing[d] && typeof existing[d][p] === 'boolean' ? existing[d][p] : true,
    ),
  );
}

function reindexPeriods(periods: PeriodDefinition[]): PeriodDefinition[] {
  return periods.map((p, idx) => ({ ...p, index: idx }));
}

function sortPeriodOrder(periods: PeriodDefinition[]): number[] {
  const keyed = periods.map((p, i) => ({
    i,
    t: parseTimeToMinutes(String((p as { startTime?: unknown }).startTime ?? '')) ?? Number.POSITIVE_INFINITY,
  }));
  keyed.sort((a, b) => (a.t === b.t ? a.i - b.i : a.t - b.t));
  return keyed.map((k) => k.i);
}

function relabelAutoPeriods(periods: PeriodDefinition[]): PeriodDefinition[] {
  let teaching = 0;
  let breaks = 0;
  return periods.map((p) => {
    const label = String(p.label ?? '').trim();
    if (p.kind === 'teaching' && /^P\d+$/i.test(label)) {
      teaching += 1;
      return { ...p, label: `P${teaching}` };
    }
    if (p.kind === 'break' && /^Break(?: \d+)?$/i.test(label)) {
      breaks += 1;
      return { ...p, label: breaks === 1 ? 'Break' : `Break ${breaks}` };
    }
    return p;
  });
}

interface PeriodReservation {
  id: string;
  scope: BlockingScope;
  targetId: string;
  classIds: string[];
  day: WorkingDay | 'ALL';
  periodIndex: number;
}

function readPeriodReservations(inst: Institution): PeriodReservation[] {
  const raw = (inst.config as unknown as Record<string, unknown>).periodReservations;
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
    .map((item, idx) => {
      const rawDay = String(item.day ?? 'ALL');
      return {
        id: typeof item.id === 'string' && item.id ? item.id : `reserve_${idx}`,
        scope: (item.scope === 'subject' ? 'subject' : 'teacher') as BlockingScope,
        targetId: String(item.targetId ?? ''),
        classIds: Array.isArray(item.classIds) ? item.classIds.map(String).filter(Boolean) : [],
        day: (rawDay !== 'ALL' && ALL_DAYS.includes(rawDay as WorkingDay) ? rawDay : 'ALL') as WorkingDay | 'ALL',
        periodIndex:
          typeof item.periodIndex === 'number' && Number.isInteger(item.periodIndex) ? item.periodIndex : 0,
      };
    })
    .filter((r) => Boolean(r.targetId));
}

function writePeriodReservations(inst: Institution, reservations: PeriodReservation[]): Institution {
  return {
    ...inst,
    config: { ...inst.config, periodReservations: reservations } as Institution['config'],
  };
}

function buildReservationLocks(
  inst: Institution,
  reservations: PeriodReservation[],
): { slots: TimetableSlot[]; notes: string[] } {
  const slots: TimetableSlot[] = [];
  const notes: string[] = [];
  if (reservations.length === 0) return { slots, notes };

  const days = inst.config.workingDays;
  const periods = inst.config.periods;
  const disabled = readDisabledDaysByPeriod(inst);
  const isCellOpen = makeCellOpenChecker(inst);
  const classNameById = new Map(inst.classes.map((c) => [c.id, c.name]));
  const subBatchClass = new Map(inst.subBatches.map((b) => [b.id, b.classId]));
  const teacherById = new Map(inst.teachers.map((t) => [t.id, t]));
  const classesOf = (a: LessonAllocation): string[] => {
    const set = new Set<string>(a.target.classIds);
    for (const b of a.target.subBatchIds) {
      const cid = subBatchClass.get(b);
      if (cid) set.add(cid);
    }
    return [...set];
  };
  const remaining = new Map<string, number>();
  for (const a of inst.allocations) {
    remaining.set(a.id, Math.floor(a.periodsPerWeek / Math.max(1, a.blockSize)));
  }
  const teacherBusy = new Set<string>();
  const classBusy = new Set<string>();
  const problems = new Set<string>();
  let counter = 0;

  for (const res of reservations) {
    const period = periods[res.periodIndex];
    const targetName =
      res.scope === 'teacher'
        ? teacherById.get(res.targetId)?.name ?? 'Teacher'
        : inst.subjects.find((s) => s.id === res.targetId)?.name ?? 'Subject';
    if (!period || period.kind !== 'teaching') {
      problems.add(`Reservation for ${targetName} skipped: the chosen period is not a teaching period.`);
      continue;
    }
    const pKey = getPeriodKey(period, res.periodIndex);
    const dayIdxs = res.day === 'ALL' ? days.map((_, i) => i) : [days.indexOf(res.day)].filter((i) => i >= 0);
    const wantedClasses = res.classIds.length > 0 ? res.classIds : inst.classes.map((c) => c.id);
    const explicitClasses = res.classIds.length > 0;

    for (const d of dayIdxs) {
      const where = `${days[d]} ${period.label}`;
      if ((disabled[pKey] ?? []).includes(days[d])) {
        problems.add(`${where} is switched off, so the reservation for ${targetName} was skipped on that day.`);
        continue;
      }
      const candidates: { a: LessonAllocation; cid: string }[] = [];
      for (const a of inst.allocations) {
        const matches = res.scope === 'teacher' ? a.teacherIds.includes(res.targetId) : a.subjectId === res.targetId;
        if (!matches) continue;
        for (const cid of classesOf(a)) if (wantedClasses.includes(cid)) candidates.push({ a, cid });
      }
      const byMostLeft = (x: { a: LessonAllocation }, y: { a: LessonAllocation }): number =>
        (remaining.get(y.a.id) ?? 0) - (remaining.get(x.a.id) ?? 0);

      const tryPin = (c: { a: LessonAllocation; cid: string }): string | null => {
        if (!isCellOpen(pKey, c.cid, days[d])) {
          return explicitClasses && res.day !== 'ALL'
            ? `${classNameById.get(c.cid) ?? c.cid} does not have ${period.label} on ${days[d]}.`
            : '';
        }
        if ((remaining.get(c.a.id) ?? 0) <= 0) return `${classNameById.get(c.cid) ?? c.cid}: no lessons of ${targetName} left to place (${where}).`;
        const len = Math.max(1, c.a.blockSize);
        for (let p = res.periodIndex; p < res.periodIndex + len; p++) {
          if (!periods[p] || periods[p].kind !== 'teaching') return `${where}: a block of ${len} periods does not fit there.`;
        }
        for (let p = res.periodIndex; p < res.periodIndex + len; p++) {
          if (classBusy.has(`${c.cid}|${d}|${p}`)) return `${classNameById.get(c.cid) ?? c.cid} already has a booked lesson on ${where}.`;
          for (const t of c.a.teacherIds) {
            if (teacherBusy.has(`${t}|${d}|${p}`)) return `${teacherById.get(t)?.name ?? t} is already booked on ${where}.`;
            if (teacherById.get(t)?.availability?.[d]?.[p] === false) {
              return `${teacherById.get(t)?.name ?? t} is switched off on ${where}.`;
            }
          }
        }
        for (let p = res.periodIndex; p < res.periodIndex + len; p++) {
          classBusy.add(`${c.cid}|${d}|${p}`);
          for (const t of c.a.teacherIds) teacherBusy.add(`${t}|${d}|${p}`);
        }
        remaining.set(c.a.id, (remaining.get(c.a.id) ?? 0) - 1);
        counter += 1;
        slots.push({
          id: `reserve_${counter}`,
          allocationId: c.a.id,
          subjectId: c.a.subjectId,
          day: d,
          startPeriod: res.periodIndex,
          length: len,
          roomId: '',
          teacherIds: [...c.a.teacherIds],
          classIds: [c.cid],
          subBatchIds: [...c.a.target.subBatchIds],
          isLocked: true,
        } as unknown as TimetableSlot);
        return null;
      };

      if (candidates.length === 0) {
        problems.add(`${targetName} has no lessons${explicitClasses ? ' in the chosen classes' : ''} to reserve on ${where}.`);
        continue;
      }
      if (res.scope === 'teacher' && !explicitClasses) {
        let placed = false;
        let why = '';
        for (const c of [...candidates].sort(byMostLeft)) {
          const r = tryPin(c);
          if (r === null) {
            placed = true;
            break;
          }
          if (r) why = r;
        }
        if (!placed && why) problems.add(why);
      } else {
        for (const cid of wantedClasses) {
          const mine = candidates.filter((c) => c.cid === cid).sort(byMostLeft);
          if (mine.length === 0) {
            if (explicitClasses) problems.add(`${classNameById.get(cid) ?? cid} has no lesson of ${targetName}; nothing to reserve on ${where}.`);
            continue;
          }
          let placed = false;
          let why = '';
          for (const c of mine) {
            const r = tryPin(c);
            if (r === null) {
              placed = true;
              break;
            }
            if (r) why = r;
          }
          if (!placed && why) problems.add(why);
        }
      }
    }
  }

  const list = [...problems];
  notes.push(...list.slice(0, 8).map((p) => `Reserve: ${p}`));
  if (list.length > 8) notes.push(`Reserve: ${list.length - 8} more reservation(s) could not be applied.`);
  if (slots.length > 0) notes.push(`Reserve: ${slots.length} slot(s) booked.`);
  return { slots, notes };
}

function ClassChips(props: {
  classes: { id: string; name: string }[];
  selected: string[];
  onToggle: (classId: string) => void;
}): React.ReactElement {
  return (
    <div className="period-day-chips">
      {props.classes.map((c) => {
        const on = props.selected.includes(c.id);
        return (
          <button
            key={c.id}
            type="button"
            onClick={() => props.onToggle(c.id)}
            className="period-day-chip"
            style={on ? { background: '#dbeafe', borderColor: '#2563eb', color: '#1e3a8a', fontWeight: 600 } : undefined}
          >
            {on ? `✓ ${c.name}` : c.name}
          </button>
        );
      })}
    </div>
  );
}

function LimitDropdownField(props: {
  label: string;
  value: number;
  minVal: number;
  maxVal: number;
  defaultCustom: number;
  onChange: (nextVal: number) => void;
}): React.ReactElement {
  const { label, value, minVal, maxVal, defaultCustom, onChange } = props;
  const presetNumbers = useMemo(() => {
    const list: number[] = [];
    const upper = Math.min(12, maxVal);
    for (let i = minVal; i <= upper; i++) list.push(i);
    return list;
  }, [minVal, maxVal]);

  const [customActive, setCustomActive] = useState<boolean>(
    () => value > 0 && !presetNumbers.includes(value),
  );
  const [customText, setCustomText] = useState<string>(() =>
    value > 0 && !presetNumbers.includes(value) ? String(value) : String(defaultCustom),
  );

  useEffect(() => {
    if (value === 0) {
      setCustomActive(false);
    } else if (!presetNumbers.includes(value)) {
      setCustomActive(true);
      setCustomText(String(value));
    } else if (customActive && presetNumbers.includes(value)) {
      setCustomActive(false);
    }
  }, [value, presetNumbers, customActive]);

  const selectValue: string =
    value === 0
      ? 'NO_LIMIT'
      : customActive || !presetNumbers.includes(value)
        ? 'CUSTOM'
        : String(value);

  return (
    <div className="concession-field-box">
      <span>{label}</span>
      <select
        aria-label={label}
        value={selectValue}
        onChange={(e) => {
          const picked = e.target.value;
          if (picked === 'NO_LIMIT') {
            setCustomActive(false);
            onChange(0);
          } else if (picked === 'CUSTOM') {
            setCustomActive(true);
            const parsed = clampLimit(customText, minVal, maxVal, defaultCustom);
            setCustomText(String(parsed));
            onChange(parsed);
          } else {
            setCustomActive(false);
            onChange(Number(picked));
          }
        }}
        className="field-select"
      >
        <option value="NO_LIMIT">No Limit</option>
        {presetNumbers.map((n) => (
          <option key={n} value={String(n)}>
            {n}
          </option>
        ))}
        <option value="CUSTOM">Custom…</option>
      </select>

      {selectValue === 'CUSTOM' && (
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginTop: 4 }}>
          <input
            type="number"
            min={minVal}
            max={maxVal}
            value={customText}
            aria-label={`${label} custom value`}
            placeholder={`Enter ${minVal}-${maxVal}`}
            onChange={(e) => {
              const raw = e.target.value;
              setCustomText(raw);
              if (raw === '') return;
              const num = clampLimit(raw, minVal, maxVal, defaultCustom);
              onChange(num);
            }}
            onBlur={() => {
              const num = clampLimit(customText, minVal, maxVal, defaultCustom);
              setCustomText(String(num));
              onChange(num);
            }}
            className="field-input"
            style={{ width: '100%' }}
          />
        </div>
      )}
    </div>
  );
}

type DayPatternMode = 'keep' | 'none' | 'off' | 'first' | 'last';
interface DayPattern {
  mode: DayPatternMode;
  n: number;
}

function teachingPeriodIndices(inst: Institution): number[] {
  const out: number[] = [];
  inst.config.periods.forEach((p, i) => {
    if (p.kind === 'teaching') out.push(i);
  });
  return out;
}

function patternPeriodIndices(inst: Institution, pattern: DayPattern): number[] {
  const teaching = teachingPeriodIndices(inst);
  const n = Math.max(1, Math.min(teaching.length, Math.floor(pattern.n) || 1));
  if (pattern.mode === 'first') return teaching.slice(0, n);
  if (pattern.mode === 'last') return teaching.slice(teaching.length - n);
  return [];
}

function applyTeacherDayPattern(
  inst: Institution,
  teacherId: string,
  pattern: Record<string, DayPattern>,
): Institution {
  const days = inst.config.workingDays;
  const periods = inst.config.periods;
  const allRules = readPeriodAssignmentRules(inst);
  const others = allRules.filter((r) => !(r.scope === 'teacher' && r.targetId === teacherId));
  let mine: PeriodAssignmentRule[] = [];
  for (const r of allRules) {
    if (!(r.scope === 'teacher' && r.targetId === teacherId)) continue;
    if (r.day === 'ALL') days.forEach((d) => mine.push({ ...r, day: d, id: `${r.id}_${d}` }));
    else mine.push(r);
  }
  const teachers = inst.teachers.map((t) => {
    if (t.id !== teacherId) return t;
    const avail = resizeAvailability(t.availability, days.length, periods.length).map((row) => [...row]);
    days.forEach((d, di) => {
      const pt = pattern[d];
      if (!pt || pt.mode === 'keep') return;
      mine = mine.filter((r) => r.day !== d);
      const wasOff = periods.every((p, pi) => p.kind === 'break' || avail[di][pi] === false);
      if (pt.mode === 'off') {
        for (let pi = 0; pi < periods.length; pi++) avail[di][pi] = false;
        return;
      }
      if (wasOff) for (let pi = 0; pi < periods.length; pi++) avail[di][pi] = true;
      for (const pIdx of patternPeriodIndices(inst, pt)) {
        mine.push({
          id: `rule_${Date.now()}_${Math.random().toString(36).slice(2, 6)}_${d}_${pIdx}`,
          scope: 'teacher',
          targetId: teacherId,
          day: d,
          periodIndex: pIdx,
        });
      }
    });
    return { ...t, availability: avail };
  });
  return writePeriodAssignmentRules({ ...inst, teachers }, [...others, ...mine]);
}

function TeacherPatternPanel(props: {
  draft: Institution;
  saved: Institution;
  selectedTeacherId: string;
  onSelectTeacher: (id: string) => void;
  onApply: (teacherId: string, pattern: Record<string, DayPattern>) => void;
  onError: (message: string) => void;
}): React.ReactElement {
  const { draft, saved, selectedTeacherId: teacherId, onSelectTeacher: setTeacherId, onApply, onError } = props;
  const days = draft.config.workingDays;
  const teachingCount = teachingPeriodIndices(draft).length;
  const blank = (): Record<string, DayPattern> =>
    Object.fromEntries(days.map((d) => [d, { mode: 'keep' as DayPatternMode, n: 5 }]));
  const [rows, setRows] = useState<Record<string, DayPattern>>(blank);
  const [allMode, setAllMode] = useState<DayPatternMode>('last');
  const [allN, setAllN] = useState<number>(6);

  const setRow = (day: string, patch: Partial<DayPattern>): void =>
    setRows((prev) => ({ ...prev, [day]: { ...(prev[day] ?? { mode: 'keep', n: 5 }), ...patch } }));

  const preview = (pt: DayPattern): string => {
    if (pt.mode === 'keep') return 'unchanged';
    if (pt.mode === 'none') return 'no limit';
    if (pt.mode === 'off') return 'day off';
    const idx = patternPeriodIndices(draft, pt);
    if (idx.length === 0) return '';
    const a = draft.config.periods[idx[0]];
    const b = draft.config.periods[idx[idx.length - 1]];
    return `${idx.length} periods: ${a.label} (${formatTime12h(a.startTime)}) → ${b.label} (${formatTime12h(b.startTime)})`;
  };

  const modeSelect = (value: DayPatternMode, onChange: (m: DayPatternMode) => void, withKeep: boolean): React.ReactElement => (
    <select value={value} onChange={(e) => onChange(e.target.value as DayPatternMode)} className="field-select">
      {withKeep && <option value="keep">Keep as it is</option>}
      <option value="none">No limit</option>
      <option value="off">Day off</option>
      <option value="first">Only the first N periods</option>
      <option value="last">Only the last N periods</option>
    </select>
  );

  const teacherSummary = useMemo(() => {
    if (!teacherId) return null;
    const draftRes = readPeriodReservations(draft).filter(
      (r) => r.scope === 'teacher' && r.targetId === teacherId,
    );
    const savedRes = readPeriodReservations(saved).filter(
      (r) => r.scope === 'teacher' && r.targetId === teacherId,
    );
    const rules = readPeriodAssignmentRules(draft).filter(
      (r) => r.scope === 'teacher' && r.targetId === teacherId,
    );
    const teacherObj = draft.teachers.find((t) => t.id === teacherId);
    const offSlots: { day: string; period: string }[] = [];
    if (teacherObj) {
      days.forEach((d, di) => {
        draft.config.periods.forEach((per, pi) => {
          if (teacherObj.availability?.[di]?.[pi] === false) {
            offSlots.push({ day: d, period: per.label });
          }
        });
      });
    }
    const className = (id: string) => draft.classes.find((c) => c.id === id)?.name ?? id;
    const periodName = (idx: number) => {
      const p = draft.config.periods[idx];
      return p ? `${p.label} (${formatTimeRange12h(p.startTime, p.endTime)})` : `P${idx + 1}`;
    };

    const formatRes = (r: PeriodReservation) => {
      const clsTxt = r.classIds.length === 0 ? 'All classes' : r.classIds.map(className).join(', ');
      const dayTxt = r.day === 'ALL' ? 'All Days' : r.day;
      return `${dayTxt} · ${periodName(r.periodIndex)} → ${clsTxt}`;
    };

    return {
      draftResFormatted: draftRes.map(formatRes),
      savedResFormatted: savedRes.map(formatRes),
      rulesFormatted: rules.map(
        (r) => `${r.day === 'ALL' ? 'All Days' : r.day} · ${periodName(r.periodIndex)}`,
      ),
      offSlots,
    };
  }, [teacherId, draft, saved, days]);

  return (
    <div className="concession-editor-panel" style={{ marginBottom: 0 }}>
      <div className="action-form">
        <select value={teacherId} onChange={(e) => setTeacherId(e.target.value)} className="field-select" style={{ minWidth: 220 }}>
          <option value="">Select teacher</option>
          {draft.teachers.map((t) => (
            <option key={t.id} value={t.id}>
              {t.name} ({t.code})
            </option>
          ))}
        </select>
      </div>

      {teacherId && teacherSummary && (
        <div
          style={{
            background: '#ffffff',
            border: '1px solid #cbd5e1',
            borderRadius: 8,
            padding: 12,
            display: 'flex',
            flexDirection: 'column',
            gap: 10,
          }}
        >
          <div style={{ fontSize: 12, fontWeight: 700, color: '#0f172a' }}>
            Existing Schedule &amp; Restrictions for Selected Teacher
          </div>

          <div>
            <div style={{ fontSize: 11, fontWeight: 700, color: '#166534', marginBottom: 4 }}>
              Reserved Slots (Draft / Saved):
            </div>
            {teacherSummary.draftResFormatted.length === 0 && teacherSummary.savedResFormatted.length === 0 ? (
              <div style={{ fontSize: 12, color: '#64748b' }}>No reserved slots for this teacher.</div>
            ) : (
              <div className="period-day-chips">
                {teacherSummary.draftResFormatted.map((txt, i) => (
                  <span key={`d_${i}`} className="reserved-info-pill">
                    📌 {txt}
                  </span>
                ))}
              </div>
            )}
          </div>

          {teacherSummary.rulesFormatted.length > 0 && (
            <div>
              <div style={{ fontSize: 11, fontWeight: 700, color: '#1e3a8a', marginBottom: 4 }}>
                Allowed / Pattern Period Rules:
              </div>
              <div className="period-day-chips">
                {teacherSummary.rulesFormatted.map((txt, i) => (
                  <span key={`r_${i}`} className="assigned-rule-pill">
                    {txt}
                  </span>
                ))}
              </div>
            </div>
          )}

          {teacherSummary.offSlots.length > 0 && (
            <div>
              <div style={{ fontSize: 11, fontWeight: 700, color: '#991b1b', marginBottom: 4 }}>
                Disabled / Off Slots:
              </div>
              <div className="period-day-chips">
                {teacherSummary.offSlots.map((s, i) => (
                  <span key={`o_${i}`} className="disabled-rule-pill">
                    {s.day} · {s.period}
                  </span>
                ))}
              </div>
            </div>
          )}
        </div>
      )}

      <div className="concession-sub-block">
        <span className="concession-sub-title">Same for every day (then change single days below)</span>
        <div className="action-form">
          {modeSelect(allMode, setAllMode, false)}
          {(allMode === 'first' || allMode === 'last') && (
            <input
              type="number"
              min={1}
              max={Math.max(1, teachingCount)}
              value={allN}
              onChange={(e) => setAllN(Number(e.target.value))}
              className="field-select"
              style={{ width: 80 }}
              aria-label="Number of periods"
            />
          )}
          <button
            type="button"
            className="btn-mode"
            onClick={() => setRows(Object.fromEntries(days.map((d) => [d, { mode: allMode, n: allN }])))}
          >
            Fill all days
          </button>
        </div>
      </div>

      <div className="concession-sub-block">
        <span className="concession-sub-title">Each day</span>
        {days.map((d) => {
          const pt = rows[d] ?? { mode: 'keep' as DayPatternMode, n: 5 };
          return (
            <div key={d} style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', margin: '6px 0' }}>
              <strong style={{ minWidth: 84 }}>{d}</strong>
              {modeSelect(pt.mode, (m) => setRow(d, { mode: m }), true)}
              {(pt.mode === 'first' || pt.mode === 'last') && (
                <input
                  type="number"
                  min={1}
                  max={Math.max(1, teachingCount)}
                  value={pt.n}
                  onChange={(e) => setRow(d, { n: Number(e.target.value) })}
                  className="field-select"
                  style={{ width: 80 }}
                  aria-label={`Number of periods on ${d}`}
                />
              )}
              <span style={{ fontSize: 12, color: '#475569' }}>{preview(pt)}</span>
            </div>
          );
        })}
      </div>

      <button
        type="button"
        className="btn-mode active-add"
        onClick={() => {
          if (!teacherId) {
            onError('Please select a teacher.');
            return;
          }
          if (!days.some((d) => (rows[d]?.mode ?? 'keep') !== 'keep')) {
            onError('Choose what to do on at least one day.');
            return;
          }
          onApply(teacherId, rows);
          setRows(blank());
        }}
      >
        Apply Pattern
      </button>

      <p style={{ fontSize: 12, color: '#475569', margin: '8px 0' }}>
        “First / last N periods” count teaching periods in time order (breaks are not counted), so the
        06:45 period is the first one. The pattern is stored as “Assign Period” rules (see Blocking →
        Assigned Periods) and “Day off” as Concessions → Disable Entire Day. Add all your periods
        (and merge same-time periods) before applying, because “last N” is fixed when you apply it.
      </p>
    </div>
  );
}

function ReservePanel(props: {
  draft: Institution;
  reservations: PeriodReservation[];
  onAdd: (r: Omit<PeriodReservation, 'id'>) => void;
  onRemove: (id: string) => void;
  onError: (message: string) => void;
}): React.ReactElement {
  const { draft, reservations, onAdd, onRemove, onError } = props;
  const [scope, setScope] = useState<BlockingScope>('teacher');
  const [targetId, setTargetId] = useState<string>('');
  const [classIds, setClassIds] = useState<string[]>([]);
  const [day, setDay] = useState<string>('ALL');
  const [periodIdx, setPeriodIdx] = useState<string>('');

  const prevIds = useRef<string[]>([]);
  useEffect(() => {
    const ids = (draft.config.periods as PeriodWithId[]).map((p) => p.id ?? '');
    const prev = prevIds.current;
    prevIds.current = ids;
    if (periodIdx === '' || prev.length === 0) return;
    const was = prev[Number(periodIdx)];
    const now = was ? ids.indexOf(was) : -1;
    if (now >= 0 && now !== Number(periodIdx)) setPeriodIdx(String(now));
  }, [draft.config.periods, periodIdx]);

  const targets =
    scope === 'teacher'
      ? draft.teachers.map((t) => ({ id: t.id, name: t.name }))
      : draft.subjects.map((s) => ({ id: s.id, name: s.name }));
  const teachingPeriods = draft.config.periods
    .map((p, idx) => ({ p, idx }))
    .filter(({ p }) => p.kind === 'teaching');

  const toggleClass = (id: string): void =>
    setClassIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));

  const submit = (): void => {
    const pIdx = Number(periodIdx);
    if (periodIdx === '' || !Number.isInteger(pIdx) || !draft.config.periods[pIdx]) {
      onError('Please select a period to reserve.');
      return;
    }
    if (!targetId) {
      onError(scope === 'teacher' ? 'Please select a teacher.' : 'Please select a subject.');
      return;
    }
    const chosenClasses = classIds.length >= draft.classes.length ? [] : classIds;
    onAdd({
      scope,
      targetId,
      classIds: chosenClasses,
      day: day === 'ALL' ? 'ALL' : (day as WorkingDay),
      periodIndex: pIdx,
    });
  };

  const className = (id: string): string => draft.classes.find((c) => c.id === id)?.name ?? id;

  return (
    <div className="concession-editor-panel" style={{ marginBottom: 0 }}>
      <div className="mode-bar" style={{ marginBottom: 0 }}>
        <button
          type="button"
          onClick={() => {
            setScope('teacher');
            setTargetId('');
          }}
          className={`btn-mode ${scope === 'teacher' ? 'active-edit' : ''}`}
        >
          Teacher Wise
        </button>
        <button
          type="button"
          onClick={() => {
            setScope('subject');
            setTargetId('');
          }}
          className={`btn-mode ${scope === 'subject' ? 'active-edit' : ''}`}
        >
          Subject Wise
        </button>
      </div>

      <div className="action-form">
        <select value={targetId} onChange={(e) => setTargetId(e.target.value)} className="field-select">
          <option value="">{scope === 'teacher' ? 'Select teacher' : 'Select subject'}</option>
          {targets.map((t) => (
            <option key={t.id} value={t.id}>
              {t.name}
            </option>
          ))}
        </select>
        <select value={day} onChange={(e) => setDay(e.target.value)} className="field-select">
          <option value="ALL">All Days</option>
          {draft.config.workingDays.map((d) => (
            <option key={d} value={d}>
              {d}
            </option>
          ))}
        </select>
        <select value={periodIdx} onChange={(e) => setPeriodIdx(e.target.value)} className="field-select">
          <option value="">Select period</option>
          {teachingPeriods.map(({ p, idx }) => (
            <option key={idx} value={String(idx)}>
              {p.label} ({formatTimeRange12h(p.startTime, p.endTime)})
            </option>
          ))}
        </select>
        <button type="button" onClick={submit} className="btn-mode active-add">
          Reserve Slot
        </button>
      </div>

      <div className="concession-sub-block">
        <span className="concession-sub-title">
          Classes (tick one or more; nothing ticked = all classes)
        </span>
        <ClassChips classes={draft.classes} selected={classIds} onToggle={toggleClass} />
      </div>

      <p style={{ fontSize: 12, color: '#475569', margin: '8px 0' }}>
        A reserved slot is booked: the teacher (or subject) is placed in that day and period and no
        other lesson can use it. Everything else stays free — unlike “Assign Period”, the teacher
        keeps all his other periods. Subject Wise books the subject in every ticked class (or all
        classes). Teacher Wise with all classes books him in one of his classes — the class with
        the most lessons left.
      </p>

      {reservations.length > 0 && (
        <div className="concession-sub-block">
          <span className="concession-sub-title">Reserved Slots</span>
          <div className="period-day-chips">
            {reservations.map((r) => {
              const period = draft.config.periods[r.periodIndex];
              const who =
                r.scope === 'teacher'
                  ? `Teacher: ${draft.teachers.find((t) => t.id === r.targetId)?.name ?? r.targetId}`
                  : `Subject: ${draft.subjects.find((s) => s.id === r.targetId)?.name ?? r.targetId}`;
              const classes = r.classIds.length === 0 ? 'All classes' : r.classIds.map(className).join(', ');
              return (
                <span key={r.id} className="assigned-rule-pill">
                  {r.day === 'ALL' ? 'All Days' : r.day} · {period?.label ?? `P${r.periodIndex + 1}`} → {who} · {classes}
                  <button
                    type="button"
                    onClick={() => onRemove(r.id)}
                    className="disabled-rule-remove"
                    title="Remove reservation"
                  >
                    ✕
                  </button>
                </span>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}

function mergeSameTimePeriods(inst: Institution): { inst: Institution; merged: number } {
  const periods = inst.config.periods;
  const groups = new Map<string, number[]>();
  periods.forEach((p, i) => {
    if (p.kind !== 'teaching') return;
    const k = `${p.startTime}|${p.endTime}`;
    groups.set(k, [...(groups.get(k) ?? []), i]);
  });
  const dup = [...groups.values()].filter((g) => g.length > 1);
  if (dup.length === 0) return { inst, merged: 0 };

  const days = inst.config.workingDays;
  const classIds = inst.classes.map((c) => c.id);
  const disabled: PeriodDisabledMap = { ...readDisabledDaysByPeriod(inst) };
  const scopes: PeriodClassScopeMap = { ...readPeriodClassScopes(inst) };
  const classDays: PeriodClassDaysMap = { ...readPeriodClassDays(inst) };
  const removed = new Set<number>();
  const keepOf = new Map<number, number>();

  for (const g of dup) {
    const keep = g[0];
    const keepKey = getPeriodKey(periods[keep], keep);
    const effective = new Map<string, Set<string>>();
    for (const i of g) {
      const key = getPeriodKey(periods[i], i);
      const base = days.filter((d) => !(disabled[key] ?? []).includes(d));
      for (const cid of scopes[key] ?? classIds) {
        if (!classIds.includes(cid)) continue;
        const on = classDays[key]?.[cid];
        const set = effective.get(cid) ?? new Set<string>();
        for (const d of on ? base.filter((x) => on.includes(x)) : base) set.add(d);
        effective.set(cid, set);
      }
    }
    const mergedClasses = classIds.filter((c) => (effective.get(c)?.size ?? 0) > 0);
    const per: Record<string, WorkingDay[]> = {};
    for (const cid of mergedClasses) {
      const dd = days.filter((d) => effective.get(cid)?.has(d));
      if (dd.length < days.length) per[cid] = dd;
    }
    delete disabled[keepKey];
    if (mergedClasses.length === classIds.length && Object.keys(per).length === 0) delete scopes[keepKey];
    else scopes[keepKey] = mergedClasses;
    if (Object.keys(per).length > 0) classDays[keepKey] = per;
    else delete classDays[keepKey];
    for (const i of g.slice(1)) {
      const k = getPeriodKey(periods[i], i);
      delete disabled[k];
      delete scopes[k];
      delete classDays[k];
      removed.add(i);
      keepOf.set(i, keep);
    }
  }

  const keptIdx: number[] = [];
  periods.forEach((_, i) => {
    if (!removed.has(i)) keptIdx.push(i);
  });
  const newIndex = (old: number): number => {
    const target = keepOf.get(old) ?? old;
    const at = keptIdx.indexOf(target);
    return at >= 0 ? at : old;
  };
  const teachers = inst.teachers.map((t) => ({
    ...t,
    availability: (t.availability ?? []).map((row) => {
      if (!Array.isArray(row)) return row;
      const copy = [...row];
      for (const g of dup) copy[g[0]] = g.every((i) => row[i] !== false);
      return copy.filter((_, i) => !removed.has(i));
    }),
  }));
  const merged: Institution = {
    ...inst,
    teachers,
    config: {
      ...inst.config,
      periods: reindexPeriods(periods.filter((_, i) => !removed.has(i))),
      disabledDaysByPeriod: disabled,
      periodClassScopes: scopes,
      periodClassDays: classDays,
      periodAssignmentRules: readPeriodAssignmentRules(inst).map((r) => ({ ...r, periodIndex: newIndex(r.periodIndex) })),
      periodReservations: readPeriodReservations(inst).map((r) => ({ ...r, periodIndex: newIndex(r.periodIndex) })),
    } as Institution['config'],
  };
  return { inst: merged, merged: removed.size };
}

function normalizeInstitution(raw: Institution): Institution {
  const pCount = raw.config?.periods?.length ?? 0;
  const workingDays = Array.isArray(raw.config?.workingDays) && raw.config.workingDays.length > 0
    ? raw.config.workingDays
    : (['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday'] as WorkingDay[]);
  const dCount = workingDays.length;
  const cloned = structuredClone(raw);

  const legacyToStable = new Map<string, string>();
  const rawPeriods = (Array.isArray(cloned.config?.periods)
    ? cloned.config.periods
    : []) as PeriodWithId[];
  const periodsWithIds: PeriodWithId[] = rawPeriods.map((p, idx) => {
    if (typeof p.id === 'string' && p.id.trim()) return p;
    const id = `per_${Date.now().toString(36)}_${idx}_${Math.random().toString(36).slice(2, 6)}`;
    legacyToStable.set(`period_${idx}_${p.label}`, id);
    return { ...p, id };
  });
  const sortedOrder = sortPeriodOrder(periodsWithIds);
  const oldToNew: number[] = new Array<number>(periodsWithIds.length).fill(0);
  sortedOrder.forEach((oldIdx, newIdx) => {
    oldToNew[oldIdx] = newIdx;
  });
  const reordered = sortedOrder.some((o, i) => o !== i);
  const periods = reindexPeriods(relabelAutoPeriods(sortedOrder.map((i) => periodsWithIds[i])));
  const validKeys = new Set(periods.map((p, idx) => getPeriodKey(p, idx)));

  const disabledDays = remapRecordKeys(readDisabledDaysByPeriod(cloned), legacyToStable);
  const classScopes = remapRecordKeys(readPeriodClassScopes(cloned), legacyToStable);
  for (const key of Object.keys(disabledDays)) if (!validKeys.has(key)) delete disabledDays[key];
  for (const key of Object.keys(classScopes)) if (!validKeys.has(key)) delete classScopes[key];
  const classDaysMap = remapRecordKeys(readPeriodClassDays(cloned), legacyToStable);
  for (const key of Object.keys(classDaysMap)) if (!validKeys.has(key)) delete classDaysMap[key];

  const teachers = (Array.isArray(cloned.teachers) ? cloned.teachers : []).map((t) => ({
    ...t,
    maxPeriodsPerDay: clampLimit(t.maxPeriodsPerDay, 0, 20, 6),
    maxPeriodsPerWeek: clampLimit(t.maxPeriodsPerWeek, 0, 80, 30),
    maxConsecutivePeriods: clampLimit(
      t.maxConsecutivePeriods,
      0,
      10,
      DEFAULT_MAX_CONSECUTIVE,
    ),
    availability: resizeAvailability(
      reordered
        ? (t.availability ?? []).map((row) => (Array.isArray(row) ? sortedOrder.map((o) => row[o]) : row))
        : t.availability,
      dCount,
      pCount,
    ),
  }));
  const classes = Array.isArray(cloned.classes) ? cloned.classes : [];
  const subjects = Array.isArray(cloned.subjects) ? cloned.subjects : [];
  const teacherIds = new Set(teachers.map((t) => t.id));
  const classIds = new Set(classes.map((c) => c.id));
  const subjectIds = new Set(subjects.map((s) => s.id));

  {
    const workingDaysList: string[] = Array.isArray(cloned.config?.workingDays) ? cloned.config.workingDays : [];
    for (const key of Object.keys(classDaysMap)) {
      const scope = classScopes[key];
      for (const cid of Object.keys(classDaysMap[key])) {
        const valid = classIds.has(cid) && (!scope || scope.includes(cid));
        const days = classDaysMap[key][cid].filter((d) => workingDaysList.includes(d));
        if (!valid || days.length === workingDaysList.length) delete classDaysMap[key][cid];
        else classDaysMap[key][cid] = days;
      }
      if (Object.keys(classDaysMap[key]).length === 0) delete classDaysMap[key];
    }
  }

  const rules = readPeriodAssignmentRules(cloned)
    .map((r) => ({ ...r, periodIndex: oldToNew[r.periodIndex] ?? r.periodIndex }))
    .filter(
    (r) =>
      r.periodIndex >= 0 &&
      r.periodIndex < pCount &&
      (r.scope === 'teacher' ? teacherIds.has(r.targetId) : subjectIds.has(r.targetId)),
  );
  const reservations = readPeriodReservations(cloned)
    .map((r) => ({ ...r, periodIndex: oldToNew[r.periodIndex] ?? r.periodIndex }))
    .filter((r) => {
      if (r.periodIndex < 0 || r.periodIndex >= pCount) return false;
      if (!(r.scope === 'teacher' ? teacherIds.has(r.targetId) : subjectIds.has(r.targetId))) return false;
      return true;
    })
    .map((r) => ({ ...r, classIds: r.classIds.filter((id) => classIds.has(id)) }))
    .filter((r) => {
      const original = readPeriodReservations(cloned).find((o) => o.id === r.id);
      return !(original && original.classIds.length > 0 && r.classIds.length === 0);
    });
  let halfDayStart = Math.min(cloned.config?.halfDayStartPeriod ?? 0, pCount);
  if (reordered && halfDayStart > 0 && halfDayStart < pCount) {
    const boundary = parseTimeToMinutes(String(periodsWithIds[halfDayStart].startTime ?? ''));
    if (boundary !== null) {
      const firstLater = periods.findIndex(
        (p) => (parseTimeToMinutes(String(p.startTime ?? '')) ?? Number.POSITIVE_INFINITY) >= boundary,
      );
      halfDayStart = firstLater < 0 ? periods.length : firstLater;
    }
  }
  const assignments = readTeacherAssignments(cloned)
    .filter((raw) => {
      const a = asLoose(raw);
      if (!teacherIds.has(String(a.teacherId ?? ''))) return false;
      if (a.scopeMode === 'classwise' && !classIds.has(String(a.classId ?? ''))) return false;
      return true;
    })
    .map((raw) => {
      const a = asLoose(raw);
      if (!a.subjects || typeof a.subjects !== 'object') return raw;
      const kept: NonNullable<LooseAssignment['subjects']> = {};
      for (const [subId, sel] of Object.entries(a.subjects)) {
        if (subjectIds.has(subId)) kept[subId] = sel;
      }
      return { ...(raw as object), subjects: kept } as unknown as TeacherPeriodAssignment;
    });

  return {
    ...cloned,
    config: {
      ...cloned.config,
      workingDays,
      periods,
      halfDayStartPeriod: halfDayStart,
      disabledDaysByPeriod: disabledDays,
      periodClassScopes: classScopes,
      periodClassDays: classDaysMap,
      periodAssignmentRules: rules,
      periodReservations: reservations,
      teacherPeriodAssignments: assignments,
    } as Institution['config'],
    classes,
    subBatches: Array.isArray(cloned.subBatches) ? cloned.subBatches : [],
    subjects,
    teachers,
    rooms: Array.isArray(cloned.rooms) ? cloned.rooms : [],
    allocations: Array.isArray(cloned.allocations) ? cloned.allocations : [],
    parallelBlocks: Array.isArray(cloned.parallelBlocks) ? cloned.parallelBlocks : [],
  };
}

function loadSavedInstitution(): Institution {
  try {
    const raw = window.localStorage.getItem(STORAGE_INSTITUTION_KEY);
    if (!raw) return createBlankInstitution();
    const parsed = JSON.parse(raw) as Institution;
    if (!parsed || typeof parsed !== 'object' || !parsed.config) {
      return createBlankInstitution();
    }
    const normalized = normalizeInstitution(parsed);
    if (readTeacherAssignments(normalized).length === 0) {
      try {
        const legacyRaw = window.localStorage.getItem(LEGACY_TEACHER_ASSIGNMENTS_KEY);
        const legacy: unknown = legacyRaw ? JSON.parse(legacyRaw) : null;
        if (Array.isArray(legacy) && legacy.length > 0) {
          const merged = normalizeInstitution(
            writeTeacherAssignments(normalized, legacy as TeacherPeriodAssignment[]),
          );
          saveInstitutionToStorage(merged);
          window.localStorage.removeItem(LEGACY_TEACHER_ASSIGNMENTS_KEY);
          return merged;
        }
      } catch {
        // ignore legacy migration problems
      }
    }
    return normalized;
  } catch {
    return createBlankInstitution();
  }
}

function saveInstitutionToStorage(inst: Institution): void {
  try {
    window.localStorage.setItem(STORAGE_INSTITUTION_KEY, JSON.stringify(inst));
  } catch {
    // Ignore storage quota or private-mode errors
  }
}

function loadSavedLockedSlots(): TimetableSlot[] {
  try {
    const raw = window.localStorage.getItem(STORAGE_LOCKED_SLOTS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as TimetableSlot[];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function saveLockedSlotsToStorage(slots: TimetableSlot[]): void {
  try {
    window.localStorage.setItem(STORAGE_LOCKED_SLOTS_KEY, JSON.stringify(slots));
  } catch {
    // Ignore storage quota or private-mode errors
  }
}

function clearSavedWorkspaceStorage(): void {
  try {
    window.localStorage.removeItem(STORAGE_INSTITUTION_KEY);
    window.localStorage.removeItem(STORAGE_LOCKED_SLOTS_KEY);
    window.localStorage.removeItem(LEGACY_TEACHER_ASSIGNMENTS_KEY);
  } catch {
    // Ignore storage errors
  }
}

function getSlotDayAndPeriod(
  slot: TimetableSlot,
  workingDays: WorkingDay[],
  periods: PeriodDefinition[],
): { day: WorkingDay | undefined; periodIndex: number } {
  const rec = slot as unknown as Record<string, unknown>;
  let periodIndex =
    typeof rec.startPeriod === 'number'
      ? rec.startPeriod
      : typeof rec.periodIndex === 'number'
        ? rec.periodIndex
        : -1;
  if (periodIndex < 0 && typeof rec.period === 'number') {
    periodIndex = rec.period;
  }
  if (periodIndex < 0 && typeof rec.periodId === 'string') {
    const foundIdx = periods.findIndex(
      (p) => String((p as unknown as Record<string, unknown>).id ?? p.label) === rec.periodId,
    );
    if (foundIdx >= 0) periodIndex = foundIdx;
  }

  let day: WorkingDay | undefined;
  if (typeof rec.day === 'number') {
    day = workingDays[rec.day];
  } else if (typeof rec.day === 'string') {
    day = workingDays.find((d) => d.toLowerCase() === String(rec.day).toLowerCase());
  } else if (typeof rec.dayIndex === 'number') {
    day = workingDays[rec.dayIndex];
  } else if (typeof rec.dayId === 'string') {
    day = workingDays.find((d) => d.toLowerCase() === String(rec.dayId).toLowerCase());
  }

  return { day, periodIndex };
}

export function createBlankInstitution(): Institution {
  const workingDays: WorkingDay[] = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday'];
  const periods: PeriodDefinition[] = [];
  return {
    id: 'inst-blank',
    name: 'Timetable Generator',
    config: {
      workingDays,
      periods,
      halfDayStartPeriod: 0,
      disabledDaysByPeriod: {},
      periodAssignmentRules: [],
    } as Institution['config'],
    classes: [],
    subBatches: [],
    subjects: [],
    teachers: [],
    rooms: [],
    allocations: [],
    parallelBlocks: [],
    constraints: DEFAULT_CONSTRAINTS as ConstraintSettings,
  };
}

function cloneInstitution(inst: Institution): Institution {
  return structuredClone(inst);
}

function parseSpreadsheetRows(textOrBuffer: ArrayBuffer): Record<string, string>[] {
  const wb = XLSX.read(textOrBuffer, { type: 'array' });
  const firstSheet = wb.SheetNames[0];
  if (!firstSheet) return [];
  const raw = XLSX.utils.sheet_to_json<Record<string, unknown>>(wb.Sheets[firstSheet], {
    defval: '',
  });
  return raw.map((row) => {
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(row)) {
      out[String(k).trim().toLowerCase()] = String(v ?? '').trim();
    }
    return out;
  });
}

function buildSubjectRecord(
  id: string,
  name: string,
  code: string,
  existing: Subject[],
): Subject {
  const prev = existing[0];
  return {
    id,
    name,
    code,
    color: prev?.color ?? '#2563eb',
    category: prev?.category ?? 'theory',
    requiredRoomType: prev?.requiredRoomType ?? 'classroom',
    preferredWindow: prev?.preferredWindow ?? 'any',
  };
}

function EmptyActionNotice({ message }: { message: string }): React.ReactElement {
  return (
    <div className="empty-action-notice" role="status">
      <span className="empty-action-dot" aria-hidden="true" />
      <span>{message}</span>
    </div>
  );
}

export default function App(): React.ReactElement {
  const [institution, setInstitution] = useState<Institution>(() => loadSavedInstitution());
  const [lockedSlots, setLockedSlots] = useState<TimetableSlot[]>(() => loadSavedLockedSlots());
  const [statusMessage, setStatusMessage] = useState<string>('');
  const [validationError, setValidationError] = useState<string>('');
  const [shakeValidation, setShakeValidation] = useState<boolean>(false);
  const [showErrorDetails, setShowErrorDetails] = useState<boolean>(false);
  const [solverSolutions, setSolverSolutions] = useState<string[]>([]);
  const [solverCauses, setSolverCauses] = useState<string[]>([]);
  const [viewClassId, setViewClassId] = useState<string>('');
  const [confirmResetOpen, setConfirmResetOpen] = useState<boolean>(false);
  const [previewPayload, setPreviewPayload] = useState<ExportTimetablePayload | null>(null);
  const [previewMode, setPreviewMode] = useState<'pdf' | 'excel' | null>(null);
  const uploadInputRef = useRef<HTMLInputElement | null>(null);

  const [savePulse, setSavePulse] = useState<boolean>(false);
  const [savedToastVisible, setSavedToastVisible] = useState<boolean>(false);
  const saveTimerRef = useRef<number | null>(null);

  const [draft, setDraft] = useState<Institution>(() => cloneInstitution(institution));
  const [hasDraftChanges, setHasDraftChanges] = useState<boolean>(false);
  const [listTab, setListTab] = useState<'classes' | 'teachers' | 'subjects' | 'days' | 'periods' | 'assigned'>('classes');
  const [listAssignedTeacherId, setListAssignedTeacherId] = useState<string>('');
  const [actionTab, setActionTab] = useState<ActionTab>('classes');
  const [actionMode, setActionMode] = useState<ActionMode>('add');
  const [advancedTab, setAdvancedTab] = useState<AdvancedTab>('concessions');
  const [patternTeacherId, setPatternTeacherId] = useState<string>(() => draft.teachers[0]?.id ?? '');
  const [selectedConcessionTeacherIds, setSelectedConcessionTeacherIds] = useState<string[]>(
    () => (draft.teachers[0] ? [draft.teachers[0].id] : []),
  );

  const [concessionEditOpen, setConcessionEditOpen] = useState<boolean>(false);
  const [concessionTeacherId, setConcessionTeacherId] = useState<string>('');
  const [concessionDaySelect, setConcessionDaySelect] = useState<string>('');
  const [concessionPeriodSelect, setConcessionPeriodSelect] = useState<string>('');

  const [blockingScope, setBlockingScope] = useState<BlockingScope>('teacher');
  const [blockingDaySelect, setBlockingDaySelect] = useState<string>('ALL');
  const [blockingPeriodSelect, setBlockingPeriodSelect] = useState<string>('');
  const [blockingTargetId, setBlockingTargetId] = useState<string>('');

  const [selectedTeacherId, setSelectedTeacherId] = useState<string>('');
  const [selectedEditClassId, setSelectedEditClassId] = useState<string>('');
  const [selectedRemoveClassId, setSelectedRemoveClassId] = useState<string>('');
  const [selectedRemoveTeacherId, setSelectedRemoveTeacherId] = useState<string>('');
  const [selectedEditSubjectId, setSelectedEditSubjectId] = useState<string>('');
  const [selectedRemoveSubjectId, setSelectedRemoveSubjectId] = useState<string>('');
  const [selectedEditPeriodIdx, setSelectedEditPeriodIdx] = useState<string>('');
  const [selectedRemovePeriodIdx, setSelectedRemovePeriodIdx] = useState<string>('');
  const [assignClassFilter, setAssignClassFilter] = useState<string>('ALL');
  const [subjectFilterClassId, setSubjectFilterClassId] = useState<string>('ALL');

  const [classNameInput, setClassNameInput] = useState<string>('');
  const [teacherNameInput, setTeacherNameInput] = useState<string>('');
  const [teacherCodeInput, setTeacherCodeInput] = useState<string>('');
  const [subjectNameInput, setSubjectNameInput] = useState<string>('');
  const [subjectCodeInput, setSubjectCodeInput] = useState<string>('');
  const [subjectPeriodsInput, setSubjectPeriodsInput] = useState<string>('');
  const [subjectClassIdInput, setSubjectClassIdInput] = useState<string>('');

  const [newPeriodLabel, setNewPeriodLabel] = useState<string>('');
  const [newPeriodStart, setNewPeriodStart] = useState<string>('09:00');
  const [newPeriodEnd, setNewPeriodEnd] = useState<string>('09:45');
  const [periodGapMinutes, setPeriodGapMinutes] = useState<number>(45);
  const [newPeriodKind, setNewPeriodKind] = useState<PeriodKind>('teaching');
  const [addPeriodClassSelection, setAddPeriodClassSelection] = useState<string>('ALL');
  const [addPeriodClassIds, setAddPeriodClassIds] = useState<string[]>([]);
  const [, setEditPeriodClassSelection] = useState<string>('ALL');
  const [newPeriodUnselectedDays, setNewPeriodUnselectedDays] = useState<WorkingDay[]>([]);
  const [shortDayName, setShortDayName] = useState<string>('');
  const [shortDayPeriods, setShortDayPeriods] = useState<string>('6');
  const [extraPeriodCount, setExtraPeriodCount] = useState<string>('2');
  const [extraPeriodClassIds, setExtraPeriodClassIds] = useState<string[]>([]);

  const solver = useTimetableSolver();
  const [flexibleMode, setFlexibleMode] = useState<boolean>(false);
  const [strictMode, setStrictMode] = useState<boolean>(false);
  const shakeTimerRef = useRef<number | null>(null);
  const generateNotesRef = useRef<string[]>([]);
  const institutionRef = useRef<Institution>(institution);
  institutionRef.current = institution;
  const handledResultRef = useRef<unknown>(null);

  const buildExactDiagnostic = (rawReason: string, inst: Institution): DiagnosticResult =>
    diagnoseInstitution(buildSolverInstitution(inst).institution, rawReason);

  useEffect(() => {
    saveInstitutionToStorage(institution);
  }, [institution]);

  useEffect(() => {
    saveLockedSlotsToStorage(lockedSlots);
  }, [lockedSlots]);

  useEffect(() => {
    return () => {
      if (shakeTimerRef.current !== null) window.clearTimeout(shakeTimerRef.current);
      if (saveTimerRef.current !== null) window.clearTimeout(saveTimerRef.current);
    };
  }, []);

  const triggerSavedAnimation = useCallback((): void => {
    setSavePulse(false);
    setSavedToastVisible(true);
    window.requestAnimationFrame(() => {
      setSavePulse(true);
    });
    if (saveTimerRef.current !== null) {
      window.clearTimeout(saveTimerRef.current);
    }
    saveTimerRef.current = window.setTimeout(() => {
      setSavePulse(false);
      setSavedToastVisible(false);
    }, 1800);
  }, []);

  const triggerShake = useCallback((msg: string): void => {
    setValidationError(msg);
    setShakeValidation(false);
    window.requestAnimationFrame(() => {
      setShakeValidation(true);
      if (shakeTimerRef.current !== null) {
        window.clearTimeout(shakeTimerRef.current);
      }
      shakeTimerRef.current = window.setTimeout(() => {
        setShakeValidation(false);
      }, 420);
    });
  }, []);

  const prevSolverRunningRef = useRef<boolean>(false);

  useEffect(() => {
    const wasRunning = prevSolverRunningRef.current;
    prevSolverRunningRef.current = Boolean(solver.isRunning);
    if (!wasRunning || solver.isRunning) return;

    const solverErr = solver.error;
    const solverDetailList = Array.isArray((solverErr as { details?: unknown })?.details)
      ? (solverErr as { details: unknown[] }).details.map(String).filter(Boolean)
      : [];
    if (solverDetailList.length > 0) {
      setStatusMessage('');
      setSolverCauses([]);
      setSolverSolutions(solverDetailList);
      setValidationError(String((solverErr as { message?: string })?.message || solverDetailList[0]));
      return;
    }
    if (solverErr) {
      const errMsg = [solverErr.message, ...(solverErr.details ?? []).slice(0, 4)]
        .filter(Boolean)
        .join(' — ') || 'Unable to solve timetable constraints.';
      setStatusMessage('');
      triggerShake(
        strictMode
          ? `Error occurred in Strict Mode: ${errMsg}`
          : `Generation Error (Solver Engine): ${errMsg}`,
      );
    }
  }, [solver.isRunning, solver, strictMode, triggerShake]);

  useEffect(() => {
    const res = solver.result as SolveResult | null | undefined;
    if (!res || handledResultRef.current === res) return;
    handledResultRef.current = res;

    const inst = institutionRef.current;
    const notes = generateNotesRef.current;
    const report = res.report;

    if (report && report.errorCount > 0) {
      const stats = res.stats;
      setSolverCauses(report.errors);
      setSolverSolutions(report.solutions);
      setStatusMessage([...notes, ...(res.warnings ?? [])].join(' '));
      triggerShake(
        `${strictMode ? 'Strict Mode: ' : flexibleMode ? 'Flexible mode: ' : ''}` +
          `${stats.placedPeriods}/${stats.totalPeriods} period വെച്ച ഏറ്റവും നല്ല ടൈംടേബിൾ താഴെ ഉണ്ട്. ` +
          `ബാക്കി ${report.errorCount} എറർ. ${report.solutions.length} മാറ്റം വരുത്തിയാൽ എറർ പൂർണ്ണമായി മാറും.`,
      );
      return;
    }

    setValidationError('');
    setSolverCauses([]);
    setSolverSolutions([]);
    setStatusMessage(
      [
        'Timetable generated successfully.',
        ...(report && report.loosened.length > 0
          ? [`Flexible mode അയവ് വരുത്തിയത്: ${report.loosened.slice(0, 12).join('; ')}${report.loosened.length > 12 ? ` (+${report.loosened.length - 12})` : ''}.`]
          : []),
        ...notes,
        ...(res.warnings ?? []),
      ].join(' '),
    );
  }, [solver.result, strictMode, flexibleMode, triggerShake]);

  const stageDraft = useCallback((updater: (prev: Institution) => Institution, msg?: string): void => {
    setValidationError('');
    setDraft((prevDraft) => normalizeInstitution(updater(prevDraft)));
    setHasDraftChanges(true);
    if (msg) setStatusMessage(msg);
  }, []);

  const prevPeriodIdsRef = useRef<string[]>([]);
  useEffect(() => {
    const ids = (draft.config.periods as PeriodWithId[]).map((p) => p.id ?? '');
    const prev = prevPeriodIdsRef.current;
    prevPeriodIdsRef.current = ids;
    if (prev.length === 0) return;
    const follow = (current: string, set: (v: string) => void): void => {
      if (current === '') return;
      const was = prev[Number(current)];
      const now = was ? ids.indexOf(was) : -1;
      if (now >= 0 && now !== Number(current)) set(String(now));
    };
    follow(selectedEditPeriodIdx, setSelectedEditPeriodIdx);
    follow(selectedRemovePeriodIdx, setSelectedRemovePeriodIdx);
    follow(blockingPeriodSelect, setBlockingPeriodSelect);
    follow(concessionPeriodSelect, setConcessionPeriodSelect);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draft.config.periods]);

  const teacherPeriodAssignments = useMemo(() => readTeacherAssignments(draft), [draft]);

  const handleTeacherAssignmentsChange = useCallback(
    (
      nextOrUpdater:
        | TeacherPeriodAssignment[]
        | ((prev: TeacherPeriodAssignment[]) => TeacherPeriodAssignment[]),
    ) => {
      stageDraft((prev) => {
        const current = readTeacherAssignments(prev);
        const resolved =
          typeof nextOrUpdater === 'function' ? nextOrUpdater(current) : nextOrUpdater;
        return writeTeacherAssignments(prev, resolved);
      }, 'Teacher assignments updated in draft — click Save.');
    },
    [stageDraft],
  );

  const teachingPeriodsCount = useMemo(
    () => institution.config.periods.filter((p) => p.kind === 'teaching').length,
    [institution.config.periods],
  );

  const visibleListPeriods = useMemo(
    () =>
      institution.config.periods
        .map((period, idx) => ({ period, idx }))
        .filter(({ period }) => period.kind !== 'break'),
    [institution.config.periods],
  );

  const getSubjectPeriodsPerWeek = (
    inst: Institution,
    subjectId: string,
    classId?: string,
  ): number => {
    const scoped =
      classId && classId !== 'ALL'
        ? inst.allocations.find(
            (a) => a.subjectId === subjectId && a.target.classIds.includes(classId),
          )
        : undefined;
    const found = scoped ?? inst.allocations.find((a) => a.subjectId === subjectId);
    return clampPeriods(found?.periodsPerWeek, DEFAULT_SUBJECT_PERIODS);
  };

  const getSubjectClassNames = (inst: Institution, subjectId: string): string => {
    const classIds = Array.from(
      new Set(
        inst.allocations
          .filter((a) => a.subjectId === subjectId)
          .flatMap((a) => a.target.classIds),
      ),
    );
    if (classIds.length === 0) return '';
    return classIds
      .map((cid) => inst.classes.find((c) => c.id === cid)?.name)
      .filter((n): n is string => Boolean(n))
      .join(', ');
  };

  const isTeacherDayDisabled = (
    teacher: Teacher,
    dayIndex: number,
    periodsCount: number,
  ): boolean => {
    if (periodsCount <= 0) return false;
    const row = teacher.availability?.[dayIndex];
    if (!Array.isArray(row) || row.length === 0) return false;
    return row.every((val) => val === false);
  };

  const setTeacherDayDisabledState = (
    teacherId: string,
    dayIndex: number,
    disabled: boolean,
  ): void => {
    stageDraft((prev) => {
      const pCount = prev.config.periods.length;
      const dCount = prev.config.workingDays.length;
      return {
        ...prev,
        teachers: prev.teachers.map((t) => {
          if (t.id !== teacherId) return t;
          const avail = resizeAvailability(t.availability, dCount, pCount);
          avail[dayIndex] = Array.from({ length: pCount }, () => !disabled);
          return { ...t, availability: avail };
        }),
      };
    }, disabled ? 'Full day disabled for teacher in draft — click Save.' : 'Day enabled for teacher in draft — click Save.');
  };

  const setTeacherPeriodOnDayState = (
    teacherId: string,
    dayIndex: number,
    periodIndex: number,
    available: boolean,
  ): void => {
    stageDraft((prev) => {
      const pCount = prev.config.periods.length;
      const dCount = prev.config.workingDays.length;
      return {
        ...prev,
        teachers: prev.teachers.map((t) => {
          if (t.id !== teacherId) return t;
          const avail = resizeAvailability(t.availability, dCount, pCount);
          if (avail[dayIndex] && periodIndex >= 0 && periodIndex < pCount) {
            avail[dayIndex][periodIndex] = available;
          }
          return { ...t, availability: avail };
        }),
      };
    }, available ? 'Period re-enabled on day in draft — click Save.' : 'Period disabled on day in draft — click Save.');
  };

  const applyPeriodAssignmentRule = (
    prev: Institution,
    rule: Omit<PeriodAssignmentRule, 'id'>,
  ): Institution => {
    const filteredRules = readPeriodAssignmentRules(prev).filter(
      (r) =>
        !(
          r.scope === rule.scope &&
          r.targetId === rule.targetId &&
          r.day === rule.day &&
          r.periodIndex === rule.periodIndex
        ),
    );
    return writePeriodAssignmentRules(prev, [
      ...filteredRules,
      { ...rule, id: `rule_${Date.now()}_${Math.random().toString(36).slice(2, 6)}` },
    ]);
  };

  const removePeriodAssignmentRule = (ruleId: string): void => {
    stageDraft(
      (prev) =>
        writePeriodAssignmentRules(
          prev,
          readPeriodAssignmentRules(prev).filter((r) => r.id !== ruleId),
        ),
      'Period assignment removed from draft — click Save.',
    );
  };

  const addPeriodReservation = (rule: Omit<PeriodReservation, 'id'>): void => {
    const sameClasses = (a: string[], b: string[]): boolean =>
      a.length === b.length && a.every((x) => b.includes(x));
    const periodLabel = draft.config.periods[rule.periodIndex]?.label ?? `P${rule.periodIndex + 1}`;
    const targetLabel =
      rule.scope === 'teacher'
        ? draft.teachers.find((t) => t.id === rule.targetId)?.name ?? 'Teacher'
        : draft.subjects.find((s) => s.id === rule.targetId)?.name ?? 'Subject';
    stageDraft(
      (prev) =>
        writePeriodReservations(prev, [
          ...readPeriodReservations(prev).filter(
            (r) =>
              !(
                r.scope === rule.scope &&
                r.targetId === rule.targetId &&
                r.day === rule.day &&
                r.periodIndex === rule.periodIndex &&
                sameClasses(r.classIds, rule.classIds)
              ),
          ),
          { ...rule, id: `reserve_${Date.now()}_${Math.random().toString(36).slice(2, 6)}` },
        ]),
      `Reserved ${periodLabel} (${rule.day === 'ALL' ? 'All Days' : rule.day}) for ${targetLabel} in draft — click Save.`,
    );
  };

  const applyWeeklyPattern = (teacherId: string, pattern: Record<string, DayPattern>): void => {
    const name = draft.teachers.find((t) => t.id === teacherId)?.name ?? 'Teacher';
    stageDraft(
      (prev) => applyTeacherDayPattern(prev, teacherId, pattern),
      `Weekly pattern applied to ${name} in draft — click Save.`,
    );
  };

  const removePeriodReservation = (id: string): void => {
    stageDraft(
      (prev) => writePeriodReservations(prev, readPeriodReservations(prev).filter((r) => r.id !== id)),
      'Reservation removed from draft — click Save.',
    );
  };

  const toggleNewPeriodDay = (day: WorkingDay): void => {
    setNewPeriodUnselectedDays((prev) =>
      prev.includes(day) ? prev.filter((d) => d !== day) : [...prev, day],
    );
  };

  const toggleExistingPeriodDisabledDay = (periodKey: string, day: WorkingDay): void => {
    stageDraft((prev) => {
      const currentMap = readDisabledDaysByPeriod(prev);
      const currentDays = currentMap[periodKey] ?? [];
      const nextDays = currentDays.includes(day)
        ? currentDays.filter((d) => d !== day)
        : [...currentDays, day];
      const nextMap: PeriodDisabledMap = { ...currentMap };
      if (nextDays.length === 0) {
        delete nextMap[periodKey];
      } else {
        nextMap[periodKey] = nextDays;
      }
      return writeDisabledDaysByPeriod(prev, nextMap);
    }, 'Period day exceptions updated in draft — click Save.');
  };

  const applyShortDayPreset = (): void => {
    const day = draft.config.workingDays.find((d) => d === shortDayName);
    const teaching = draft.config.periods.filter((p) => p.kind === 'teaching').length;
    const keep = Math.floor(Number(shortDayPeriods));
    if (!day) {
      triggerShake('Quick setup (Short day): choose the day that has fewer periods.');
      return;
    }
    if (!Number.isFinite(keep) || keep < 1 || keep > teaching) {
      triggerShake(`Quick setup (Short day): periods on ${day} must be between 1 and ${teaching}.`);
      return;
    }
    stageDraft((prev) => {
      const map: PeriodDisabledMap = { ...readDisabledDaysByPeriod(prev) };
      let order = 0;
      prev.config.periods.forEach((p, idx) => {
        if (p.kind !== 'teaching') return;
        const key = getPeriodKey(p, idx);
        const off = new Set<WorkingDay>(map[key] ?? []);
        if (order >= keep) off.add(day);
        else off.delete(day);
        if (off.size > 0) map[key] = Array.from(off);
        else delete map[key];
        order += 1;
      });
      return writeDisabledDaysByPeriod(prev, map);
    }, `${day} now has ${keep} teaching period(s) in draft — click Save.`);
  };

  const applyExtraPeriodsPreset = (): void => {
    const count = Math.floor(Number(extraPeriodCount));
    const teachingIdx = draft.config.periods
      .map((p, idx) => ({ p, idx }))
      .filter(({ p }) => p.kind === 'teaching');
    const chosen = extraPeriodClassIds.filter((id) => draft.classes.some((c) => c.id === id));
    if (chosen.length === 0) {
      triggerShake('Quick setup (Extra periods): select the classes that get the extra periods.');
      return;
    }
    if (chosen.length >= draft.classes.length) {
      triggerShake(
        'Quick setup (Extra periods): every class is selected, so these would be normal periods. Leave at least one class out.',
      );
      return;
    }
    if (!Number.isFinite(count) || count < 1 || count >= teachingIdx.length) {
      triggerShake(
        `Quick setup (Extra periods): the number of extra periods must be between 1 and ${Math.max(1, teachingIdx.length - 1)}.`,
      );
      return;
    }
    const extraKeys = teachingIdx.slice(-count).map(({ p, idx }) => getPeriodKey(p, idx));
    stageDraft((prev) => {
      const scopes: PeriodClassScopeMap = { ...readPeriodClassScopes(prev) };
      for (const key of extraKeys) scopes[key] = [...chosen];
      return writePeriodClassScopes(prev, scopes);
    }, `Last ${count} teaching period(s) now belong only to ${chosen.length} class(es) in draft — click Save.`);
  };

  const clearClassSpecificPeriods = (): void => {
    stageDraft(
      (prev) => writePeriodClassScopes(prev, {}),
      'All periods are common to every class again in draft — click Save.',
    );
  };

  const handleGenerate = (): void => {
    setValidationError('');
    setStatusMessage('');
    setSolverCauses([]);
    setSolverSolutions([]);

    if (solver.isRunning) {
      triggerShake('Generation Status (Solver Engine): Timetable generation is already in progress.');
      return;
    }
    const target = institution;
    if (hasDraftChanges) {
      triggerShake('Unsaved Changes (Actions / Advanced): Please click Save before generating the timetable.');
      return;
    }
    if (
      target.classes.length === 0 &&
      target.teachers.length === 0 &&
      target.subjects.length === 0 &&
      target.config.periods.length === 0
    ) {
      triggerShake('Add details');
      return;
    }
    if (target.config.periods.length === 0 || teachingPeriodsCount === 0) {
      triggerShake('Add details — please add at least one teaching period and click Save.');
      return;
    }
    if (target.classes.length === 0) {
      triggerShake('Add details — please add at least one class and click Save.');
      return;
    }
    if (target.teachers.length === 0) {
      triggerShake('Add details — please add at least one teacher and click Save.');
      return;
    }
    if (target.subjects.length === 0) {
      triggerShake('Add details — please add at least one subject and click Save.');
      return;
    }

    try {
      const { institution: solverInstitution, notes } = buildSolverInstitution(target);
      if (!solverInstitution.allocations.some((a) => a.periodsPerWeek > 0)) {
        const diag = diagnoseInstitution(solverInstitution, 'Pre-check');
        setSolverCauses([]);
        setSolverSolutions(diag.exactSolutions);
        triggerShake(`Cannot generate yet: ${diag.exactError}`);
        return;
      }

      generateNotesRef.current = notes;
      setConfirmResetOpen(false);
      const reserved = buildReservationLocks(solverInstitution, readPeriodReservations(solverInstitution));
      notes.push(...reserved.notes);
      solver.start({
        institution: solverInstitution,
        lockedSlots: [...lockedSlots, ...reserved.slots],
        strictMode,
        flexibleMode: strictMode ? false : flexibleMode,
      });
    } catch (err) {
      const reason =
        err instanceof Error && err.message
          ? err.message
          : 'Unexpected failure while running the solver.';
      const diag = buildExactDiagnostic(reason, target);
      setSolverCauses([]);
      setSolverSolutions(diag.exactSolutions);
      triggerShake(
        strictMode
          ? `Error occurred in Strict Mode: ${diag.exactError}`
          : `Generation Error (Solver Engine): ${diag.exactError}`,
      );
    }
  };

  const buildExportPayloadFromSolver = (): ExportTimetablePayload | null => {
    const rawSlots = solver.result?.slots ?? [];
    if (!rawSlots.length) {
      triggerShake('Please click Generate first to create a timetable before exporting.');
      return null;
    }

    const subjectMap = new Map(institution.subjects.map((s) => [s.id, s]));
    const teacherMap = new Map(institution.teachers.map((t) => [t.id, t]));
    const academicYear = getAcademicYearLabel();

    const periods = institution.config.periods.map((p, idx) => ({
      id: String(idx),
      label: p.kind === 'break' ? 'Break' : p.label,
      timeRange:
        p.startTime && p.endTime ? formatTimeRange12h(p.startTime, p.endTime) : undefined,
      isBreak: p.kind === 'break',
    }));

    const classes: ExportClassTimetable[] = institution.classes.map((cls) => {
      const grid: Record<string, Record<string, ExportSlot | null>> = {};
      for (const day of institution.config.workingDays) {
        grid[day] = {};
        for (let pIdx = 0; pIdx < institution.config.periods.length; pIdx++) {
          const periodDef = institution.config.periods[pIdx];
          if (periodDef?.kind === 'break') {
            grid[day][String(pIdx)] = { subject: 'Break', teacher: '' };
          } else {
            grid[day][String(pIdx)] = null;
          }
        }
      }
      return {
        classId: cls.id,
        className: cls.name,
        academicYear,
        grid,
      };
    });

    const classLookup = new Map(classes.map((c) => [c.classId, c]));

    for (const slot of rawSlots) {
      const cells = getSlotCells(slot, institution.config.workingDays, institution.config.periods);
      if (!cells) continue;

      const subjectDef = subjectMap.get(slot.subjectId);
      const subjectLabel = subjectDef?.name || subjectDef?.code || 'Subject';
      const teacherLabel = (slot.teacherIds ?? [])
        .map((tid) => teacherMap.get(tid)?.name)
        .filter((n): n is string => Boolean(n))
        .join(', ');

      for (const classId of getSlotClassIds(slot, institution)) {
        const targetClass = classLookup.get(classId);
        if (!targetClass) continue;
        for (const pIdx of cells.periodIndexes) {
          targetClass.grid[cells.day][String(pIdx)] = {
            subject: subjectLabel,
            teacher: teacherLabel,
          };
        }
      }
    }

    return {
      institutionTitle: institution.name || 'Timetable',
      academicYear,
      generatedDate: new Date().toLocaleDateString(),
      days: institution.config.workingDays,
      periods,
      classes,
    };
  };

  const handleExportColorExcel = async (): Promise<void> => {
    const payload = buildExportPayloadFromSolver();
    if (!payload) return;
    await downloadColorCodedTimetableExcel(payload, 'Timetable_Color_Coded.xlsx');
  };

  const handleExportColorPdf = (): void => {
    const payload = buildExportPayloadFromSolver();
    if (!payload) return;
    exportTimetableToPdfView(payload);
  };

  const handleViewPdf = (): void => {
    const payload = buildExportPayloadFromSolver();
    if (!payload) return;
    setPreviewPayload(payload);
    setPreviewMode('pdf');
  };

  const handleViewExcel = (): void => {
    const payload = buildExportPayloadFromSolver();
    if (!payload) return;
    setPreviewPayload(payload);
    setPreviewMode('excel');
  };

  const handleUploadCombinedFile = async (
    e: React.ChangeEvent<HTMLInputElement>,
  ): Promise<void> => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    try {
      const rows = parseSpreadsheetRows(await file.arrayBuffer());
      if (!rows.length) {
        triggerShake('No rows found in the uploaded file.');
        return;
      }

      const pick = (row: Record<string, string>, keys: string[]): string => {
        for (const k of keys) {
          const val = row[k];
          if (typeof val === 'string' && val.trim()) return val.trim();
        }
        return '';
      };

      const nextClasses = [...draft.classes];
      const nextTeachers = [...draft.teachers];
      const nextSubjects = [...draft.subjects];
      const nextAllocations = [...draft.allocations];

      const classByName = new Map(nextClasses.map((c) => [c.name.trim().toLowerCase(), c]));
      const teacherByName = new Map(nextTeachers.map((t) => [t.name.trim().toLowerCase(), t]));
      const subjectByName = new Map(nextSubjects.map((s) => [s.name.trim().toLowerCase(), s]));

      const now = Date.now();
      let addedClasses = 0;
      let addedTeachers = 0;
      let addedSubjects = 0;
      let addedAllocations = 0;

      rows.forEach((row, idx) => {
        const teacherName = pick(row, [
          'teacher',
          'teacher name',
          'teachername',
          'staff',
          'staff name',
          'faculty',
        ]);
        const subjectName = pick(row, [
          'subject',
          'subject name',
          'subjectname',
          'paper',
          'course',
        ]);
        const className = pick(row, [
          'class',
          'class name',
          'classname',
          'cls',
          'std',
          'grade',
          'section',
        ]);
        const rawPeriods = pick(row, [
          'periods',
          'period',
          'periods per week',
          'periodsperweek',
          'weekly periods',
          'ppw',
          'count',
          'hours',
        ]);
        const rawBlock = pick(row, ['block', 'block size', 'blocksize', 'duration']);
        const rawCode = pick(row, ['code', 'subject code', 'subjectcode']);

        if (!teacherName && !subjectName && !className) return;

        let cls = className ? classByName.get(className.toLowerCase()) : undefined;
        if (className && !cls) {
          const newCls: ClassGroup = {
            id: `cls_up_${now}_${idx}`,
            name: className,
            level: 1,
            studentCount: 30,
          };
          cls = newCls;
          nextClasses.push(newCls);
          classByName.set(className.toLowerCase(), newCls);
          addedClasses += 1;
        }

        let subj = subjectName ? subjectByName.get(subjectName.toLowerCase()) : undefined;
        if (subjectName && !subj) {
          const newSubj: Subject = {
            id: `sub_up_${now}_${idx}`,
            name: subjectName,
            code: (rawCode || subjectName.slice(0, 4)).trim().toUpperCase(),
            color: '#dbeafe',
            category: 'theory',
            requiredRoomType: 'classroom',
            preferredWindow: 'any',
          };
          subj = newSubj;
          nextSubjects.push(newSubj);
          subjectByName.set(subjectName.toLowerCase(), newSubj);
          addedSubjects += 1;
        }

        let tch = teacherName ? teacherByName.get(teacherName.toLowerCase()) : undefined;
        if (teacherName && !tch) {
          tch = {
            id: `tch_up_${now}_${idx}`,
            name: teacherName,
            code: teacherName.slice(0, 3).toUpperCase(),
            subjectIds: [],
            maxPeriodsPerDay: 6,
            maxPeriodsPerWeek: 30,
            maxConsecutivePeriods: DEFAULT_MAX_CONSECUTIVE,
            availability: makeAvailability(
              draft.config.workingDays.length,
              draft.config.periods.length,
              true,
            ),
          };
          nextTeachers.push(tch);
          teacherByName.set(teacherName.toLowerCase(), tch);
          addedTeachers += 1;
        }

        if (tch && subj && !tch.subjectIds.includes(subj.id)) {
          tch.subjectIds = [...tch.subjectIds, subj.id];
        }

        const periodsNum = Number.parseInt(rawPeriods, 10);
        const blockParsed = Number.parseInt(rawBlock, 10);
        const blockSize: BlockSizeValue =
          blockParsed === 2 ? 2 : blockParsed === 3 ? 3 : 1;

        if (cls && subj && Number.isFinite(periodsNum) && periodsNum > 0) {
          const teacherIds = tch ? [tch.id] : [];
          const existing = nextAllocations.find(
            (a) =>
              a.subjectId === subj!.id &&
              a.target.classIds.length === 1 &&
              a.target.classIds[0] === cls!.id &&
              a.teacherIds.join(',') === teacherIds.join(','),
          );
          if (existing) {
            existing.periodsPerWeek = periodsNum;
            existing.blockSize = blockSize;
          } else {
            nextAllocations.push({
              id: `alloc_up_${now}_${idx}`,
              subjectId: subj.id,
              teacherIds,
              target: { classIds: [cls.id], subBatchIds: [] },
              periodsPerWeek: periodsNum,
              blockSize,
            });
            addedAllocations += 1;
          }
        }
      });

      if (addedClasses === 0 && addedTeachers === 0 && addedSubjects === 0 && addedAllocations === 0) {
        triggerShake(
          'No valid Teacher / Subject / Period / Class columns found in the uploaded file.',
        );
        return;
      }

      const updated = normalizeInstitution({
        ...draft,
        classes: nextClasses,
        teachers: nextTeachers,
        subjects: nextSubjects,
        allocations: nextAllocations,
      });
      setDraft(updated);
      setInstitution(updated);
      setHasDraftChanges(false);
      setValidationError('');
      setSolverCauses([]);
      setSolverSolutions([]);
      setStatusMessage(
        `Uploaded successfully: ${addedClasses} classes, ${addedTeachers} teachers, ${addedSubjects} subjects, ${addedAllocations} assignments added.` +
          (updated.config.periods.length === 0
            ? ' Add periods in Actions → Periods before clicking Generate.'
            : ''),
      );
      triggerSavedAnimation();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      triggerShake(`Upload failed: ${msg}`);
    }
  };

  const handleSaveDraft = (): void => {
    triggerSavedAnimation();
    if (!hasDraftChanges) {
      setValidationError('');
      setStatusMessage('Saved — all changes are up to date.');
      return;
    }
    const normalized = normalizeInstitution(draft);
    const maxPeriodIdx = Math.max(0, normalized.config.periods.length - 1);
    {
      const oldIds = (institution.config.periods as PeriodWithId[]).map((p) => p.id ?? '');
      const newIds = (normalized.config.periods as PeriodWithId[]).map((p) => p.id ?? '');
      if (oldIds.join('|') !== newIds.join('|')) {
        setLockedSlots((prevLocked) =>
          prevLocked.flatMap((slot) => {
            const id = oldIds[slot.startPeriod];
            if (!id) return [slot];
            const moved = newIds.indexOf(id);
            return moved < 0 ? [] : [{ ...slot, startPeriod: moved }];
          }),
        );
      }
    }

    setInstitution(normalized);
    saveInstitutionToStorage(normalized);
    setDraft(cloneInstitution(normalized));
    setHasDraftChanges(false);
    setValidationError('');
    setSolverCauses([]);
    setSolverSolutions([]);
    setShowErrorDetails(false);

    if (selectedEditPeriodIdx !== '') {
      const idx = Number(selectedEditPeriodIdx);
      if (!Number.isInteger(idx) || idx < 0 || idx > maxPeriodIdx) {
        setSelectedEditPeriodIdx('');
      }
    }
    if (selectedRemovePeriodIdx !== '') {
      const idx = Number(selectedRemovePeriodIdx);
      if (!Number.isInteger(idx) || idx < 0 || idx > maxPeriodIdx) {
        setSelectedRemovePeriodIdx('');
      }
    }
    if (blockingPeriodSelect !== '') {
      const idx = Number(blockingPeriodSelect);
      if (!Number.isInteger(idx) || idx < 0 || idx > maxPeriodIdx) {
        setBlockingPeriodSelect('');
      }
    }

    setStatusMessage('Saved successfully.');
  };

  const handleConfirmReset = (): void => {
    clearSavedWorkspaceStorage();
    const fresh = createBlankInstitution();
    setInstitution(fresh);
    setLockedSlots([]);
    setDraft(cloneInstitution(fresh));
    setHasDraftChanges(false);
    setConcessionEditOpen(false);
    setConcessionTeacherId('');
    setConcessionDaySelect('');
    setConcessionPeriodSelect('');
    setBlockingScope('teacher');
    setBlockingDaySelect('ALL');
    setBlockingPeriodSelect('');
    setBlockingTargetId('');
    setSelectedTeacherId('');
    setSelectedEditClassId('');
    setSelectedRemoveClassId('');
    setSelectedRemoveTeacherId('');
    setSelectedEditSubjectId('');
    setSelectedRemoveSubjectId('');
    setSelectedEditPeriodIdx('');
    setSelectedRemovePeriodIdx('');
    setClassNameInput('');
    setTeacherNameInput('');
    setTeacherCodeInput('');
    setSubjectNameInput('');
    setSubjectCodeInput('');
    setSubjectPeriodsInput('');
    setSubjectClassIdInput('');
    setAssignClassFilter('');
    setSubjectFilterClassId('');
    setListAssignedTeacherId('');
    setPatternTeacherId('');
    setNewPeriodLabel('');
    setNewPeriodStart('09:00');
    setNewPeriodEnd('09:45');
    setPeriodGapMinutes(45);
    setNewPeriodUnselectedDays([]);
    setValidationError('');
    setSolverCauses([]);
    setSolverSolutions([]);
    setShowErrorDetails(false);
    setConfirmResetOpen(false);
    solver.reset(); setSolverCauses([]); setSolverSolutions([]);
    setStatusMessage('Workspace reset.');
  };

  const createAutoAllocationsForClass = (
    classId: string,
    subjects: Subject[],
    teachers: Teacher[],
    classIndex: number,
    existingAllocations: LessonAllocation[],
  ): LessonAllocation[] => {
    if (teachers.length === 0) return [];
    return subjects.flatMap((sub, idx) => {
      const alreadyAllocatedToThisClass = existingAllocations.some(
        (a) => a.subjectId === sub.id && a.target.classIds.includes(classId),
      );
      if (alreadyAllocatedToThisClass) return [];

      const matchedTeacher =
        teachers.find((t) => t.subjectIds.includes(sub.id)) ??
        teachers[(idx + classIndex) % teachers.length];
      if (!matchedTeacher) return [];

      const existingPeriods =
        existingAllocations.find(
          (a) => a.subjectId === sub.id && a.target.classIds.includes(classId),
        )?.periodsPerWeek ??
        existingAllocations.find((a) => a.subjectId === sub.id)?.periodsPerWeek;

      return [
        {
          id: `alloc_${classId}_${sub.id}_${Math.random().toString(36).slice(2, 6)}`,
          subjectId: sub.id,
          teacherIds: [matchedTeacher.id],
          target: { classIds: [classId], subBatchIds: [] },
          periodsPerWeek: clampPeriods(existingPeriods, DEFAULT_SUBJECT_PERIODS),
          blockSize: toBlockSize(1),
        },
      ];
    });
  };

  const buildAllocationsForSubject = (
    subjectId: string,
    periodsPerWeek: number,
    classes: ClassGroup[],
    teachers: Teacher[],
    selectedClassId: string,
    subjectIndex = 0,
  ): LessonAllocation[] => {
    const clamped = clampPeriods(periodsPerWeek, DEFAULT_SUBJECT_PERIODS);
    const targetClasses = classes.filter((c) => c.id === selectedClassId);
    if (targetClasses.length === 0) return [];

    const fallbackTeacherId =
      teachers[subjectIndex % Math.max(1, teachers.length)]?.id ?? 'tch_default';

    return targetClasses.map((cls, cIdx) => ({
      id: `alloc_sub_${subjectId}_${cls.id}_${Date.now()}_${cIdx}`,
      subjectId,
      teacherIds: [fallbackTeacherId],
      target: { classIds: [cls.id], subBatchIds: [] },
      periodsPerWeek: clamped,
      blockSize: toBlockSize(1),
    }));
  };

  const upsertSubjectAllocation = (
    allocations: LessonAllocation[],
    subjectId: string,
    periodsPerWeek: number,
    classes: ClassGroup[],
    teachers: Teacher[],
    selectedClassId: string,
    subjectIndex = 0,
  ): LessonAllocation[] => {
    const clamped = clampPeriods(periodsPerWeek, DEFAULT_SUBJECT_PERIODS);
    const existingForSub = allocations.filter((a) => a.subjectId === subjectId);
    if (existingForSub.length > 0) {
      const updatedExisting = allocations.map((a) =>
        a.subjectId === subjectId &&
        (!selectedClassId || a.target.classIds.includes(selectedClassId))
          ? { ...a, periodsPerWeek: clamped }
          : a,
      );
      if (!selectedClassId) return updatedExisting;

      const presentClassIds = new Set(
        existingForSub.flatMap((a) => a.target.classIds),
      );
      if (presentClassIds.has(selectedClassId)) return updatedExisting;

      const fallbackTeacherId =
        existingForSub[0].teacherIds[0] ??
        teachers[subjectIndex % Math.max(1, teachers.length)]?.id ??
        'tch_default';

      return [
        ...updatedExisting,
        {
          id: `alloc_sub_${subjectId}_${selectedClassId}_${Date.now()}`,
          subjectId,
          teacherIds: [fallbackTeacherId],
          target: { classIds: [selectedClassId], subBatchIds: [] },
          periodsPerWeek: clamped,
          blockSize: toBlockSize(1),
        },
      ];
    }

    const created = buildAllocationsForSubject(
      subjectId,
      clamped,
      classes,
      teachers,
      selectedClassId,
      subjectIndex,
    );
    return [...allocations, ...created];
  };

  const handleAddClass = (e: React.FormEvent): void => {
    e.preventDefault();
    const trimmed = classNameInput.trim();
    if (!trimmed) {
      triggerShake('Please enter a class name.');
      return;
    }
    const id = `cls_${Date.now()}`;
    stageDraft((prev) => {
      const defaultRoomId = prev.rooms.find((r) => r.type === 'classroom')?.id;
      const createdAllocs = createAutoAllocationsForClass(
        id,
        prev.subjects,
        prev.teachers,
        prev.classes.length,
        prev.allocations,
      );
      return {
        ...prev,
        classes: [
          ...prev.classes,
          { id, name: trimmed, level: 1, studentCount: 0, homeRoomId: defaultRoomId },
        ],
        allocations: [...prev.allocations, ...createdAllocs],
      };
    }, `Added "${trimmed}" to draft — click Save.`);
    setClassNameInput('');
  };

  const handleImportClasses = async (e: React.ChangeEvent<HTMLInputElement>): Promise<void> => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    const rows = parseSpreadsheetRows(await file.arrayBuffer());
    const names = rows
      .map((r) => r.classes || r.name || r.class || r.classname || r['class name'] || '')
      .map((s) => s.trim())
      .filter(Boolean);
    if (!names.length) {
      triggerShake('No valid class names found in file.');
      return;
    }
    stageDraft((prev) => {
      const defaultRoomId = prev.rooms.find((r) => r.type === 'classroom')?.id;
      const added: ClassGroup[] = names.map((n, idx) => ({
        id: `cls_${Date.now()}_${idx}`,
        name: n,
        level: 1,
        studentCount: 0,
        homeRoomId: defaultRoomId,
      }));
      const allocs = added.flatMap((c, idx) =>
        createAutoAllocationsForClass(
          c.id,
          prev.subjects,
          prev.teachers,
          prev.classes.length + idx,
          prev.allocations,
        ),
      );
      return {
        ...prev,
        classes: [...prev.classes, ...added],
        allocations: [...prev.allocations, ...allocs],
      };
    }, `Added ${names.length} classes to draft — click Save.`);
  };

  const handleAddTeacher = (e: React.FormEvent): void => {
    e.preventDefault();
    const trimmed = teacherNameInput.trim();
    if (!trimmed) {
      triggerShake('Please enter a teacher name.');
      return;
    }
    const code = (teacherCodeInput.trim() || trimmed.slice(0, 3)).toUpperCase();
    const id = `tch_${Date.now()}`;
    stageDraft((prev) => {
      const teacher: Teacher & { minPeriodsPerDay?: number } = {
        id,
        name: trimmed,
        code,
        subjectIds: [],
        maxPeriodsPerDay: 6,
        maxPeriodsPerWeek: 30,
        maxConsecutivePeriods: DEFAULT_MAX_CONSECUTIVE,
        minPeriodsPerDay: 0,
        availability: makeAvailability(prev.config.workingDays.length, prev.config.periods.length, true),
      };
      return { ...prev, teachers: [...prev.teachers, teacher] };
    }, `Added "${trimmed}" to draft — click Save.`);
    setSelectedTeacherId(id);
    setConcessionTeacherId((prev) => prev || id);
    setPatternTeacherId((prev) => prev || id);
    if (blockingScope === 'teacher') {
      setBlockingTargetId((prev) => prev || id);
    }
    setTeacherNameInput('');
    setTeacherCodeInput('');
  };

  const handleImportTeachers = async (e: React.ChangeEvent<HTMLInputElement>): Promise<void> => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    const rows = parseSpreadsheetRows(await file.arrayBuffer());
    const added: Teacher[] = rows
      .map((r, idx): Teacher | null => {
        const name = (r.name || r.teacher || r.teachername || r['teacher name'] || '').trim();
        if (!name) return null;
        const code = (r.code || name.slice(0, 3)).trim().toUpperCase();
        return {
          id: `tch_${Date.now()}_${idx}`,
          name,
          code,
          subjectIds: [],
          maxPeriodsPerDay: 6,
          maxPeriodsPerWeek: 30,
          maxConsecutivePeriods: DEFAULT_MAX_CONSECUTIVE,
          availability: makeAvailability(
            draft.config.workingDays.length,
            draft.config.periods.length,
            true,
          ),
        };
      })
      .filter((t): t is Teacher => t !== null);
    if (!added.length) {
      triggerShake('No valid teacher names found in file.');
      return;
    }
    stageDraft(
      (prev) => ({ ...prev, teachers: [...prev.teachers, ...added] }),
      `Added ${added.length} teachers to draft — click Save.`,
    );
    setSelectedTeacherId((prev) => prev || added[0].id);
    setConcessionTeacherId((prev) => prev || added[0].id);
    setPatternTeacherId((prev) => prev || added[0].id);
    if (blockingScope === 'teacher') {
      setBlockingTargetId((prev) => prev || added[0].id);
    }
  };

  const handleAddSubject = (e: React.FormEvent): void => {
    e.preventDefault();
    const trimmed = subjectNameInput.trim();
    if (!trimmed) {
      triggerShake('Please enter a subject name.');
      return;
    }
    if (!subjectClassIdInput) {
      triggerShake('Please select a class for this subject (class selection is mandatory).');
      return;
    }
    const code = (subjectCodeInput.trim() || trimmed.slice(0, 3)).toUpperCase();
    const periodsVal = clampPeriods(subjectPeriodsInput, DEFAULT_SUBJECT_PERIODS);
    const subId = `sub_${Date.now()}`;
    const chosenClassId = subjectClassIdInput;
    stageDraft(
      (prev) => ({
        ...prev,
        subjects: [...prev.subjects, buildSubjectRecord(subId, trimmed, code, prev.subjects)],
        allocations: upsertSubjectAllocation(
          prev.allocations,
          subId,
          periodsVal,
          prev.classes,
          prev.teachers,
          chosenClassId,
          prev.subjects.length,
        ),
      }),
      `Added "${trimmed}" to draft — click Save.`,
    );
    if (blockingScope === 'subject') {
      setBlockingTargetId((prev) => prev || subId);
    }
    setSubjectNameInput('');
    setSubjectCodeInput('');
    setSubjectPeriodsInput('');
    setSubjectClassIdInput('');
  };

  const handleImportSubjects = async (e: React.ChangeEvent<HTMLInputElement>): Promise<void> => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    const rows = parseSpreadsheetRows(await file.arrayBuffer());
    const added: Subject[] = [];
    const periodMap = new Map<string, number>();
    const classIdMap = new Map<string, string>();
    let missingClassCount = 0;

    rows.forEach((r, idx) => {
      const name = (r.name || r.subject || r.subjectname || r['subject name'] || '').trim();
      if (!name) return;
      const rawClass = (r.class || r.classname || r['class name'] || '').trim().toLowerCase();
      const matchedClass = rawClass
        ? draft.classes.find((c) => c.name.trim().toLowerCase() === rawClass)
        : undefined;
      const resolvedClassId = matchedClass ? matchedClass.id : subjectClassIdInput;
      if (!resolvedClassId) {
        missingClassCount += 1;
        return;
      }
      const code = (r.code || name.slice(0, 3)).trim().toUpperCase();
      const rawPeriods =
        r.periods || r.periodsperweek || r.periods_per_week || r['max periods'] || r.maxweek || '';
      const id = `sub_${Date.now()}_${idx}`;
      added.push(buildSubjectRecord(id, name, code, draft.subjects));
      periodMap.set(id, clampPeriods(rawPeriods, DEFAULT_SUBJECT_PERIODS));
      classIdMap.set(id, resolvedClassId);
    });

    if (missingClassCount > 0 && !added.length) {
      triggerShake('Select a class or include a valid "class" column in the file before importing subjects.');
      return;
    }
    if (!added.length) {
      triggerShake('No valid subjects found in file.');
      return;
    }

    stageDraft((prev) => {
      let nextAllocs = [...prev.allocations];
      added.forEach((s, idx) => {
        nextAllocs = upsertSubjectAllocation(
          nextAllocs,
          s.id,
          periodMap.get(s.id) ?? DEFAULT_SUBJECT_PERIODS,
          prev.classes,
          prev.teachers,
          classIdMap.get(s.id) ?? '',
          prev.subjects.length + idx,
        );
      });
      return {
        ...prev,
        subjects: [...prev.subjects, ...added],
        allocations: nextAllocs,
      };
    }, `Added ${added.length} subjects to draft — click Save.`);
    if (blockingScope === 'subject') {
      setBlockingTargetId((prev) => prev || added[0].id);
    }
  };

  const handleAddPeriod = (e: React.FormEvent): void => {
    e.preventDefault();
    const teachingCount = draft.config.periods.filter((p) => p.kind === 'teaching').length;
    const breakCount = draft.config.periods.filter((p) => p.kind === 'break').length;
    const baseLabel =
      newPeriodLabel.trim() ||
      (newPeriodKind === 'break'
        ? breakCount === 0
          ? 'Break'
          : `Break ${breakCount + 1}`
        : `P${teachingCount + 1}`);

    const existingLabels = new Set(
      draft.config.periods.map((p) => p.label.trim().toLowerCase()),
    );
    let label = baseLabel;
    let suffix = 2;
    while (existingLabels.has(label.trim().toLowerCase())) {
      label = `${baseLabel} (${suffix})`;
      suffix += 1;
    }

    const startVal = newPeriodStart || '09:00';
    const gapVal = getDurationMinutes(startVal, newPeriodEnd, periodGapMinutes);
    const endVal = newPeriodEnd || computeNextEndTime(startVal, gapVal);
    const startMinutes = parseTimeToMinutes(startVal);
    const endMinutes = parseTimeToMinutes(endVal);
    if (startMinutes === null || endMinutes === null || endMinutes <= startMinutes) {
      triggerShake('Period end time must be later than its start time.');
      return;
    }

    const chosenUnselectedDays = [...newPeriodUnselectedDays];
    const pickedClassIds =
      newPeriodKind !== 'teaching'
        ? []
        : addPeriodClassIds.length > 0
          ? addPeriodClassIds
          : addPeriodClassSelection !== 'ALL'
            ? [addPeriodClassSelection]
            : [];
    const specificClasses =
      pickedClassIds.length > 0 && pickedClassIds.length < draft.classes.length ? pickedClassIds : [];

    const sameTimeIdx =
      newPeriodKind === 'teaching'
        ? draft.config.periods.findIndex(
            (p) => p.kind === 'teaching' && p.startTime === startVal && p.endTime === endVal,
          )
        : -1;
    if (sameTimeIdx >= 0) {
      const existing = draft.config.periods[sameTimeIdx];
      const existingKey = getPeriodKey(existing, sameTimeIdx);
      const allDays = draft.config.workingDays;
      const enabledDays = allDays.filter((d) => !chosenUnselectedDays.includes(d));
      if (specificClasses.length > 0 && !readPeriodClassScopes(draft)[existingKey]) {
        triggerShake(
          `${existing.label} (${startVal} - ${endVal}) already exists for every class. Use Edit Period to choose the classes and days.`,
        );
        return;
      }
      stageDraft((prev) => {
        const scopes: PeriodClassScopeMap = { ...readPeriodClassScopes(prev) };
        const perKey: PeriodClassDaysMap = { ...readPeriodClassDays(prev) };
        const disabledMap: PeriodDisabledMap = { ...readDisabledDaysByPeriod(prev) };
        if (specificClasses.length === 0) {
          delete scopes[existingKey];
          delete perKey[existingKey];
          if (chosenUnselectedDays.length > 0) disabledMap[existingKey] = chosenUnselectedDays as WorkingDay[];
          else delete disabledMap[existingKey];
        } else {
          const current = scopes[existingKey] ?? [];
          const periodOff = disabledMap[existingKey] ?? [];
          const inner: Record<string, WorkingDay[]> = { ...(perKey[existingKey] ?? {}) };
          for (const cid of specificClasses) {
            const had = current.includes(cid);
            const previousDays = had
              ? (inner[cid] ?? allDays.filter((d) => !periodOff.includes(d)))
              : [];
            const union = allDays.filter((d) => previousDays.includes(d) || enabledDays.includes(d));
            if (union.length === allDays.length) delete inner[cid];
            else inner[cid] = union;
          }
          scopes[existingKey] = Array.from(new Set([...current, ...specificClasses]));
          if (Object.keys(inner).length > 0) perKey[existingKey] = inner;
          else delete perKey[existingKey];
        }
        return writePeriodClassDays(
          writePeriodClassScopes(writeDisabledDaysByPeriod(prev, disabledMap), scopes),
          perKey,
        );
      }, `Merged into the existing ${existing.label} (${startVal} - ${endVal}) — check the days in Edit Period, then click Save.`);
      setValidationError('');
      setNewPeriodUnselectedDays([]);
      setAddPeriodClassIds([]);
      return;
    }

    const hasExactDuplicateSlot = draft.config.periods.some(
      (p) =>
        p.kind === newPeriodKind &&
        p.startTime === startVal &&
        p.endTime === endVal &&
        p.label.trim().toLowerCase() === label.trim().toLowerCase(),
    );
    if (hasExactDuplicateSlot) {
      setValidationError(`Period "${label}" (${startVal} - ${endVal}) already exists.`);
      return;
    }

    const nextIdx = draft.config.periods.length;
    const nextPeriod: PeriodWithId = {
      id: `per_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
      index: nextIdx,
      label,
      startTime: startVal,
      endTime: endVal,
      kind: newPeriodKind,
    };

    stageDraft((prev) => {
      const updated = reindexPeriods([...prev.config.periods, nextPeriod]);
      const insertedIdx = updated.findIndex(
        (p) =>
          p.label === label &&
          p.startTime === startVal &&
          p.endTime === endVal &&
          p.kind === newPeriodKind,
      );
      const effectiveIdx = insertedIdx >= 0 ? insertedIdx : updated.length - 1;
      const effectivePeriod = updated[effectiveIdx] ?? nextPeriod;
      const periodKey = getPeriodKey(effectivePeriod, effectiveIdx);

      const currentMap = readDisabledDaysByPeriod(prev);
      const nextMap: PeriodDisabledMap = { ...currentMap };
      const nextScopes: PeriodClassScopeMap = { ...readPeriodClassScopes(prev) };
      const nextClassDays: PeriodClassDaysMap = { ...readPeriodClassDays(prev) };
      if (specificClasses.length > 0) {
        nextScopes[periodKey] = [...specificClasses];
        if (chosenUnselectedDays.length > 0) {
          const enabled = prev.config.workingDays.filter((d) => !chosenUnselectedDays.includes(d));
          nextClassDays[periodKey] = Object.fromEntries(specificClasses.map((cid) => [cid, enabled]));
        }
      } else if (chosenUnselectedDays.length > 0) {
        nextMap[periodKey] = chosenUnselectedDays as WorkingDay[];
      }
      return writePeriodClassDays(writePeriodClassScopes(writeDisabledDaysByPeriod(
        {
          ...prev,
          config: { ...prev.config, periods: updated },
          teachers: prev.teachers.map((t) => ({
            ...t,
            availability: resizeAvailability(
              t.availability,
              prev.config.workingDays.length,
              updated.length,
            ),
          })),
        },
        nextMap,
      ), nextScopes), nextClassDays);
    }, `Added "${label}" to draft — click Save.`);

    setValidationError('');
    setBlockingPeriodSelect((prev) => prev || String(nextIdx));
    setPeriodGapMinutes(gapVal);
    setNewPeriodLabel('');
    setNewPeriodStart(endVal);
    setNewPeriodEnd(computeNextEndTime(endVal, gapVal));
    setNewPeriodUnselectedDays([]);
    setAddPeriodClassIds([]);
  };

  const handleMergeSameTimePeriods = (): void => {
    const probe = mergeSameTimePeriods(draft);
    if (probe.merged === 0) {
      triggerShake('No two periods share the same time.');
      return;
    }
    stageDraft(
      (prev) => mergeSameTimePeriods(prev).inst,
      `Merged ${probe.merged} same-time period(s) into one — check each class's days in Edit Period, then click Save.`,
    );
  };

  const toggleClassPeriodDay = (periodKey: string, classId: string, day: WorkingDay): void => {
    stageDraft((prev) => {
      const all = prev.config.workingDays;
      const map: PeriodClassDaysMap = { ...readPeriodClassDays(prev) };
      const forKey: Record<string, WorkingDay[]> = { ...(map[periodKey] ?? {}) };
      const current: WorkingDay[] = forKey[classId] ?? [...all];
      const next = current.includes(day) ? current.filter((d) => d !== day) : [...current, day];
      if (next.length === all.length) delete forKey[classId];
      else forKey[classId] = all.filter((d) => next.includes(d));
      if (Object.keys(forKey).length === 0) delete map[periodKey];
      else map[periodKey] = forKey;
      return writePeriodClassDays(prev, map);
    }, 'Class days for this period updated in draft — click Save.');
  };

  const handleRemovePeriodAt = (indexToRemove: number): void => {
    const target = draft.config.periods[indexToRemove];
    if (!target) return;
    const remainingTeaching = draft.config.periods.filter(
      (p, idx) => idx !== indexToRemove && p.kind === 'teaching',
    ).length;
    if (
      target.kind === 'teaching' &&
      remainingTeaching === 0 &&
      draft.config.periods.length > 1
    ) {
      triggerShake('At least one teaching period must remain when periods are present.');
      return;
    }
    const targetKey = getPeriodKey(target, indexToRemove);
    stageDraft((prev) => {
      const updated = reindexPeriods(prev.config.periods.filter((_, idx) => idx !== indexToRemove));
      const nextMap: PeriodDisabledMap = { ...readDisabledDaysByPeriod(prev) };
      delete nextMap[targetKey];
      const nextScopes: PeriodClassScopeMap = { ...readPeriodClassScopes(prev) };
      delete nextScopes[targetKey];
      const existingReservations = readPeriodReservations(prev)
        .filter((r) => r.periodIndex !== indexToRemove)
        .map((r) => ({
          ...r,
          periodIndex: r.periodIndex > indexToRemove ? r.periodIndex - 1 : r.periodIndex,
        }));
      const existingRules = readPeriodAssignmentRules(prev)
        .filter((r) => r.periodIndex !== indexToRemove)
        .map((r) => ({
          ...r,
          periodIndex: r.periodIndex > indexToRemove ? r.periodIndex - 1 : r.periodIndex,
        }));
      const shiftedTeachers = prev.teachers.map((t) => ({
        ...t,
        availability: (t.availability ?? []).map((row) =>
          Array.isArray(row) ? row.filter((_, pIdx) => pIdx !== indexToRemove) : row,
        ),
      }));
      return writePeriodReservations(writePeriodAssignmentRules(
        writePeriodClassScopes(
          writeDisabledDaysByPeriod(
            {
              ...prev,
              config: { ...prev.config, periods: updated },
              teachers: shiftedTeachers.map((t) => ({
                ...t,
                availability: resizeAvailability(
                  t.availability,
                  prev.config.workingDays.length,
                  updated.length,
                ),
              })),
            },
            nextMap,
          ),
          nextScopes,
        ),
        existingRules,
      ), existingReservations);
    }, `Removed "${target.label}" from draft — click Save.`);
  };

  const handleToggleDay = (day: WorkingDay): void => {
    if (
      draft.config.workingDays.includes(day) &&
      draft.config.workingDays.length <= 1
    ) {
      triggerShake('At least one working day must remain active.');
      return;
    }
    stageDraft((prev) => {
      const exists = prev.config.workingDays.includes(day);
      const nextDays = exists
        ? prev.config.workingDays.filter((d) => d !== day)
        : ALL_DAYS.filter((d) => prev.config.workingDays.includes(d) || d === day);
      return {
        ...prev,
        config: { ...prev.config, workingDays: nextDays },
        teachers: prev.teachers.map((t) => ({
          ...t,
          availability: resizeAvailability(
            t.availability,
            nextDays.length,
            prev.config.periods.length,
          ),
        })),
      };
    }, 'Working days updated in draft — click Save.');
  };

  const activeConcessionTeacher = useMemo(
    () => draft.teachers.find((t) => t.id === concessionTeacherId) ?? null,
    [draft.teachers, concessionTeacherId],
  );

  const activeConcessionDisabledSlots = useMemo(() => {
    if (!activeConcessionTeacher) return [];
    const pCount = draft.config.periods.length;
    const dCount = draft.config.workingDays.length;
    const items: { day: WorkingDay; dayIndex: number; periodIndex: number; periodLabel: string }[] = [];
    for (let dIdx = 0; dIdx < dCount; dIdx++) {
      const day = draft.config.workingDays[dIdx];
      for (let pIdx = 0; pIdx < pCount; pIdx++) {
        if (activeConcessionTeacher.availability?.[dIdx]?.[pIdx] === false) {
          items.push({
            day,
            dayIndex: dIdx,
            periodIndex: pIdx,
            periodLabel: draft.config.periods[pIdx]?.label ?? `P${pIdx + 1}`,
          });
        }
      }
    }
    return items;
  }, [activeConcessionTeacher, draft.config.workingDays, draft.config.periods]);

  const draftAssignmentRules = useMemo(
    () => readPeriodAssignmentRules(draft),
    [draft],
  );
  const draftReservations = useMemo(() => readPeriodReservations(draft), [draft]);

  const activeTeacher = useMemo(
    () => draft.teachers.find((t) => t.id === selectedTeacherId) ?? null,
    [draft.teachers, selectedTeacherId],
  );

  const activeEditClass = useMemo(
    () => draft.classes.find((c) => c.id === selectedEditClassId) ?? null,
    [draft.classes, selectedEditClassId],
  );

  const activeRemoveClass = useMemo(
    () => draft.classes.find((c) => c.id === selectedRemoveClassId) ?? null,
    [draft.classes, selectedRemoveClassId],
  );

  const activeRemoveTeacher = useMemo(
    () => draft.teachers.find((t) => t.id === selectedRemoveTeacherId) ?? null,
    [draft.teachers, selectedRemoveTeacherId],
  );

  const activeEditSubject = useMemo(
    () => draft.subjects.find((s) => s.id === selectedEditSubjectId) ?? null,
    [draft.subjects, selectedEditSubjectId],
  );

  const activeRemoveSubject = useMemo(
    () => draft.subjects.find((s) => s.id === selectedRemoveSubjectId) ?? null,
    [draft.subjects, selectedRemoveSubjectId],
  );

  const activeEditPeriodEntry = useMemo(() => {
    const idx = Number(selectedEditPeriodIdx);
    if (!Number.isInteger(idx) || idx < 0 || idx >= draft.config.periods.length) return null;
    return { period: draft.config.periods[idx], idx };
  }, [draft.config.periods, selectedEditPeriodIdx]);

  const activeRemovePeriodEntry = useMemo(() => {
    const idx = Number(selectedRemovePeriodIdx);
    if (!Number.isInteger(idx) || idx < 0 || idx >= draft.config.periods.length) return null;
    return { period: draft.config.periods[idx], idx };
  }, [draft.config.periods, selectedRemovePeriodIdx]);

  const savedDisabledDaysByPeriod = useMemo(
    () => readDisabledDaysByPeriod(institution),
    [institution],
  );

  const draftDisabledDaysByPeriod = useMemo(
    () => readDisabledDaysByPeriod(draft),
    [draft],
  );

  const savedCellOpen = useMemo(() => makeCellOpenChecker(institution), [institution]);

  const effectiveViewClassId =
    viewClassId && institution.classes.some((c) => c.id === viewClassId)
      ? viewClassId
      : (institution.classes[0]?.id ?? '');

  const slotsByDayPeriod = useMemo(() => {
    const map = new Map<string, TimetableSlot[]>();
    for (const slot of solver.result?.slots ?? []) {
      const cells = getSlotCells(slot, institution.config.workingDays, institution.config.periods);
      if (!cells) continue;
      if (
        effectiveViewClassId &&
        !getSlotClassIds(slot, institution).includes(effectiveViewClassId)
      ) {
        continue;
      }
      for (const periodIndex of cells.periodIndexes) {
        const periodDef = institution.config.periods[periodIndex];
        const pKey = periodDef ? getPeriodKey(periodDef, periodIndex) : '';
        const disabledDays = pKey ? savedDisabledDaysByPeriod[pKey] ?? [] : [];
        if (disabledDays.includes(cells.day)) continue;
        const key = `${cells.day}:${periodIndex}`;
        const arr = map.get(key) ?? [];
        arr.push(slot);
        map.set(key, arr);
      }
    }
    return map;
  }, [
    solver.result,
    institution,
    savedDisabledDaysByPeriod,
    effectiveViewClassId,
  ]);

  const postSolveWarnings = useMemo(
    () => (solver.result ? verifySolution(institution, solver.result) : []),
    [solver.result, institution],
  );

  const listTabs: { id: ListTab; label: string }[] = [
    { id: 'classes', label: `Classes (${institution.classes.length})` },
    { id: 'teachers', label: `Teachers (${institution.teachers.length})` },
    { id: 'subjects', label: `Subjects (${institution.subjects.length})` },
    { id: 'days', label: `Days (${institution.config.workingDays.length})` },
    { id: 'periods', label: `Periods (${teachingPeriodsCount})` },
    { id: 'assigned', label: 'Assigned' },
  ];

  const actionTabs: { id: ActionTab; label: string }[] = [
    { id: 'classes', label: `Classes (${draft.classes.length})` },
    { id: 'teachers', label: `Teachers (${draft.teachers.length})` },
    { id: 'subjects', label: `Subjects (${draft.subjects.length})` },
    { id: 'days', label: 'Days' },
    { id: 'periods', label: `Periods (${draft.config.periods.filter((p) => p.kind === 'teaching').length})` },
    { id: 'assign', label: 'Assign Periods' },
  ];

  const renderSaveControl = (): React.ReactElement => (
    <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
      <button
        type="button"
        onClick={handleSaveDraft}
        className={`btn-mode active-add ${savePulse ? 'btn-save-anim' : ''}`}
      >
        Save
      </button>
      {savedToastVisible && (
        <span className="saved-pill-badge" role="status">
          ✓ Saved
        </span>
      )}
    </div>
  );

  return (
    <div className="generator-backdrop">
      <main className="generator-shell">
        <style>{GENERATOR_STYLES}</style>

        <header className="generator-section">
          <div
            className="section-header-bar"
            style={{ borderBottom: 'none', marginBottom: 0, paddingBottom: 0 }}
          >
            <div>
              <h1 style={{ margin: 0, fontSize: 24, fontWeight: 800 }}>Timetable Generator</h1>
            </div>
            <div className="tab-row">
              {solver.isRunning ? (
                <>
                  <button
                    type="button"
                    onClick={solver.stopAndKeepBest}
                    disabled={solver.status === 'stopping'}
                    className="btn-remove-item"
                  >
                    {solver.status === 'stopping' ? 'Stopping…' : 'Stop & Keep Best'}
                  </button>
                  <button type="button" onClick={solver.cancel} className="btn-tab">
                    Cancel
                  </button>
                  {solver.progress && (
                    <span style={{ fontSize: 12, color: '#475569' }}>
                      {solver.progress.placedSessions}/{solver.progress.totalSessions} sessions ·{' '}
                      {solver.progress.phase}
                    </span>
                  )}
                </>
              ) : (
                <>
                  <button type="button" onClick={handleGenerate} className="btn-generate">
                    Generate
                  </button>
                  <button
                    type="button"
                    onClick={() => uploadInputRef.current?.click()}
                    className="btn-tab"
                    title="Upload Excel/CSV with Teacher, Subject, Periods, and Class columns"
                  >
                    Upload
                  </button>
                  <input
                    ref={uploadInputRef}
                    type="file"
                    accept=".xlsx,.xls,.csv"
                    onChange={handleUploadCombinedFile}
                    style={{ display: 'none' }}
                    aria-label="Upload Teacher Subject Period Class file"
                  />
                  <label
                    style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12, color: '#475569' }}
                    title="If some lessons still cannot be placed, Max / Day may go 1 over and Minimum / Day 1 under, only where needed, and every such place is listed."
                  >
                    <input
                      type="checkbox"
                      disabled={strictMode}
                      checked={!strictMode && flexibleMode}
                      onChange={(e) => setFlexibleMode(e.target.checked)}
                    />
                    Flexible mode
                  </label>
                  <label
                    style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12, color: '#475569' }}
                    title="Enforce Max Continuous, Max / Day, and Minimum / Day strictly. If not every lesson fits, show the best timetable with the remaining errors and the changes that fix them."
                  >
                    <input
                      type="checkbox"
                      checked={strictMode}
                      onChange={(e) => {
                        const checked = e.target.checked;
                        setStrictMode(checked);
                        if (checked) setFlexibleMode(false);
                      }}
                    />
                    Strict Mode
                  </label>
                </>
              )}
              <button
                type="button"
                onClick={() => setConfirmResetOpen(true)}
                className="btn-tab"
              >
                Reset
              </button>
            </div>
          </div>

          {!solver.isRunning && solver.result && solver.result.slots.length > 0 && (() => {
            const errCount = solver.result.report?.errorCount ?? 0;
            const isClean = errCount === 0;
            const placed = solver.result.stats?.placedPeriods ?? solver.result.slots.length;
            const total = solver.result.stats?.totalPeriods ?? placed;
            const secs = ((solver.result.elapsedMs ?? 0) / 1000).toFixed(1);
            return (
              <div
                role="status"
                aria-live="polite"
                style={{
                  marginTop: 12,
                  padding: '10px 14px',
                  borderRadius: 10,
                  border: `1px solid ${isClean ? '#86efac' : '#fcd34d'}`,
                  background: isClean ? '#f0fdf4' : '#fffbeb',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 12,
                  flexWrap: 'wrap',
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                  <span
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 5,
                      padding: '4px 10px',
                      borderRadius: 999,
                      fontSize: 12,
                      fontWeight: 700,
                      background: isClean ? '#16a34a' : '#d97706',
                      color: '#ffffff',
                      letterSpacing: '0.01em',
                    }}
                  >
                    ✓ Generated
                  </span>
                  <span style={{ fontSize: 13, fontWeight: 600, color: isClean ? '#14532d' : '#78350f' }}>
                    {isClean
                      ? `Generate Complete — ${placed}/${total} periods placed (${secs}s)`
                      : `Best timetable generated — ${placed}/${total} periods · ${errCount} error(s) remaining (${secs}s)`}
                  </span>
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                  <button
                    type="button"
                    onClick={handleViewPdf}
                    className="btn-generate"
                    style={{ background: '#1e3a8a', padding: '7px 14px', fontSize: 13 }}
                  >
                    View PDF
                  </button>
                  <button
                    type="button"
                    onClick={handleViewExcel}
                    className="btn-generate"
                    style={{ background: '#0f766e', padding: '7px 14px', fontSize: 13 }}
                  >
                    View Excel
                  </button>
                </div>
              </div>
            );
          })()}
        </header>

        {confirmResetOpen && (
          <div className="confirm-reset-box" role="alertdialog" aria-label="Confirm Reset">
            <span>
              Are you sure you want to clear all entered details? This action cannot be undone.
            </span>
            <div className="tab-row">
              <button
                type="button"
                onClick={handleConfirmReset}
                className="btn-mode active-remove"
              >
                Confirm Reset
              </button>
              <button
                type="button"
                onClick={() => setConfirmResetOpen(false)}
                className="btn-tab"
              >
                Cancel
              </button>
            </div>
          </div>
        )}

        {validationError && (
          <div
            role="alert"
            className={`alert-error ${shakeValidation ? 'shake-alert' : ''}`}
          >
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: '12px',
                flexWrap: 'wrap',
              }}
            >
              <span>{validationError}</span>
              <button
                type="button"
                onClick={() => setShowErrorDetails((prev) => !prev)}
                style={{
                  padding: '4px 10px',
                  fontSize: '12px',
                  fontWeight: 600,
                  borderRadius: '6px',
                  border: '1px solid currentColor',
                  background: 'transparent',
                  cursor: 'pointer',
                }}
              >
                {showErrorDetails ? 'Hide Details' : 'View Details'}
              </button>
            </div>

            {showErrorDetails && (
              <div
                style={{
                  marginTop: '10px',
                  paddingTop: '10px',
                  borderTop: '1px solid rgba(0, 0, 0, 0.14)',
                  fontSize: '13px',
                  lineHeight: 1.55,
                }}
              >
                <div>
                  <strong>Exact Cause:</strong>
                </div>
                <div style={{ margin: '4px 0 10px 0' }}>
                  {solverCauses.length > 0 ? (
                    <ul style={{ margin: '4px 0 0 18px', padding: 0 }}>
                      {solverCauses.map((item, i) => (
                        <li key={i}>{item}</li>
                      ))}
                    </ul>
                  ) : (
                    validationError
                  )}
                </div>
                <div>
                  <strong>
                    Exact Solution
                    {solverCauses.length > 0 && solverSolutions.length > 0
                      ? ` (ഈ ${solverSolutions.length} മാറ്റവും വരുത്തിയാൽ 0 എറർ)`
                      : ''}
                    :
                  </strong>
                </div>
                <ol style={{ margin: '6px 0 0 18px', padding: 0 }}>
                  {(solverSolutions.length > 0
                    ? solverSolutions
                    : [
                        'Check the reported class, teacher, subject, period, or constraint conflict above.',
                        'Click Save and then click Generate again.',
                      ]
                  ).map((sol, idx) => (
                    <li key={idx}>{sol}</li>
                  ))}
                </ol>
              </div>
            )}
          </div>
        )}
        {solver.isRunning && !validationError && (
          <div className="alert-info" role="status">
            {strictMode
              ? 'Generating timetable in Strict Mode (enforcing Max Continuous, Max / Day, and Minimum / Day)...'
              : 'Generating timetable...'}
          </div>
        )}

        {hasDraftChanges && (
          <div className="unsaved-note">
            Draft has unsaved changes — click Save to apply.
          </div>
        )}

        <section className="generator-section">
          <div className="section-header-bar">
            <h2 className="section-heading">List / Details</h2>
            <div className="tab-row">
              {listTabs.map((t) => (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => setListTab(t.id)}
                  className={`btn-tab ${listTab === t.id ? 'active' : ''}`}
                >
                  {t.label}
                </button>
              ))}
            </div>
          </div>

          {listTab === 'classes' && (
            <div className="card-grid">
              {institution.classes.length === 0 ? (
                <div style={{ fontSize: 13, color: '#64748b' }}>No classes added yet.</div>
              ) : (
                institution.classes.map((c) => (
                  <div key={c.id} className="item-card">
                    <strong>{c.name}</strong>
                  </div>
                ))
              )}
            </div>
          )}

          {listTab === 'teachers' && (
            <div className="card-grid">
              {institution.teachers.length === 0 ? (
                <div style={{ fontSize: 13, color: '#64748b' }}>No teachers added yet.</div>
              ) : (
                institution.teachers.map((t) => {
                  const subLabels = t.subjectIds
                    .map((sid) => {
                      const s = institution.subjects.find((item) => item.id === sid);
                      return s?.code || s?.name;
                    })
                    .filter(Boolean)
                    .join(', ');
                  return (
                    <div key={t.id} className="item-card">
                      <div>
                        <strong>
                          {t.name} ({t.code})
                        </strong>
                        {subLabels && (
                          <div style={{ fontSize: 11, color: '#475569' }}>{subLabels}</div>
                        )}
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          )}

          {listTab === 'subjects' && (
            <div className="card-grid">
              {institution.subjects.length === 0 ? (
                <div style={{ fontSize: 13, color: '#64748b' }}>No subjects added yet.</div>
              ) : (
                institution.subjects.map((s) => {
                  const assignedClasses = getSubjectClassNames(institution, s.id);
                  return (
                    <div key={s.id} className="item-card">
                      <div>
                        <strong>
                          {s.name} ({s.code})
                        </strong>
                        <div style={{ fontSize: 11, color: '#475569' }}>
                          {getSubjectPeriodsPerWeek(institution, s.id)} periods/wk
                          {assignedClasses ? ` · ${assignedClasses}` : ''}
                        </div>
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          )}

          {listTab === 'days' && (
            <div className="days-grid">
              {ALL_DAYS.map((d) => {
                const active = institution.config.workingDays.includes(d);
                return (
                  <div
                    key={d}
                    className={`day-toggle-btn ${active ? 'active-day' : 'leave-day'}`}
                  >
                    <span>{d}</span>
                    <span>{active ? 'Class Day' : 'Leave / Off'}</span>
                  </div>
                );
              })}
            </div>
          )}

          {listTab === 'periods' && (() => {
            const to12Hour = (timeStr?: string): string => {
              if (!timeStr) return '';
              const match = String(timeStr).trim().match(/^(\d{1,2}):(\d{2})/);
              if (!match) return String(timeStr);
              let hour = parseInt(match[1], 10);
              const minute = match[2];
              const suffix = hour >= 12 ? 'PM' : 'AM';
              hour = hour % 12;
              if (hour === 0) hour = 12;
              return `${hour}:${minute} ${suffix}`;
            };

            const timeToMinutes = (timeStr?: string): number => {
              if (!timeStr) return 99999;
              const match = String(timeStr).trim().match(/^(\d{1,2}):(\d{2})/);
              if (!match) return 99999;
              return parseInt(match[1], 10) * 60 + parseInt(match[2], 10);
            };

            const sourcePeriods =
              Array.isArray(draft?.config?.periods) && draft.config.periods.length > 0
                ? draft.config.periods.map((period, idx) => ({ period, idx }))
                : visibleListPeriods || [];

            const rawItems = sourcePeriods.map(({ period: p, idx }) => {
              const labelText = String(p?.label ?? '').trim();
              const isBreak =
                (p as { kind?: string } | undefined)?.kind === 'break' ||
                /^break\b/i.test(labelText);
              const startMins = timeToMinutes(p?.startTime);
              const endMins = timeToMinutes(p?.endTime);
              const start12 = to12Hour(p?.startTime);
              const end12 = to12Hour(p?.endTime);
              const timeRange =
                start12 && end12 ? `${start12} – ${end12}` : start12 || end12 || '—';

              return {
                key: `${p?.index ?? idx}_${labelText || idx}_${idx}`,
                isBreak,
                startMins,
                endMins,
                timeRange,
                rawLabel: labelText,
              };
            });

            const uniqueItems: typeof rawItems = [];
            const seenKeys = new Set<string>();
            for (const item of rawItems) {
              const normalizedLabel = item.rawLabel.toLowerCase();
              const dedupKey = normalizedLabel
                ? `${item.isBreak ? 'BREAK' : 'TEACH'}__${normalizedLabel}__${item.startMins}__${item.endMins}`
                : `${item.isBreak ? 'BREAK' : 'TEACH'}__${item.startMins}__${item.endMins}`;
              if (!seenKeys.has(dedupKey)) {
                seenKeys.add(dedupKey);
                uniqueItems.push(item);
              }
            }

            uniqueItems.sort((a, b) =>
              a.startMins !== b.startMins ? a.startMins - b.startMins : a.endMins - b.endMins,
            );

            let teachingCounter = 1;
            const rows = uniqueItems.map((item) => {
              if (item.isBreak) {
                return {
                  key: item.key,
                  periodTitle: item.rawLabel || 'Break',
                  badgeText: 'Break',
                  isBreak: true,
                  timeRange: item.timeRange,
                };
              }

              const periodTitle = item.rawLabel || `P${teachingCounter}`;
              teachingCounter += 1;

              return {
                key: item.key,
                periodTitle,
                badgeText: 'Teaching',
                isBreak: false,
                timeRange: item.timeRange,
              };
            });

            if (rows.length === 0) {
              return (
                <div style={{ fontSize: 13, color: '#64748b', padding: '12px 0' }}>
                  No periods added yet.
                </div>
              );
            }

            return (
              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: 'repeat(auto-fill, minmax(240px, 1fr))',
                  gap: 10,
                }}
              >
                {rows.map((row) => (
                  <div
                    key={row.key}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      padding: '10px 14px',
                      borderRadius: 8,
                      border: row.isBreak ? '1px solid #fed7aa' : '1px solid #e2e8f0',
                      backgroundColor: row.isBreak ? '#fff7ed' : '#ffffff',
                      boxShadow: '0 1px 2px rgba(15, 23, 42, 0.04)',
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                      <span
                        style={{
                          fontSize: 14,
                          fontWeight: 700,
                          color: row.isBreak ? '#c2410c' : '#0f172a',
                        }}
                      >
                        {row.periodTitle}
                      </span>
                      <span
                        style={{
                          padding: '2px 8px',
                          borderRadius: 999,
                          fontSize: 11,
                          fontWeight: 600,
                          backgroundColor: row.isBreak ? '#ffedd5' : '#eff6ff',
                          color: row.isBreak ? '#9a3412' : '#1d4ed8',
                        }}
                      >
                        {row.badgeText}
                      </span>
                    </div>
                    <span
                      style={{
                        fontSize: 12,
                        fontWeight: 500,
                        color: '#475569',
                      }}
                    >
                      {row.timeRange}
                    </span>
                  </div>
                ))}
              </div>
            );
          })()}

          {listTab === 'assigned' && (() => {
            const sourceInst = draft;
            const rows: Array<{
              className: string;
              subjectName: string;
              periods: number;
            }> = [];

            if (listAssignedTeacherId) {
              const matchingAssignments = teacherPeriodAssignments.filter(
                (a) => String(a.teacherId) === String(listAssignedTeacherId),
              );

              for (const a of matchingAssignments) {
                const scopeClass =
                  a.scopeMode === 'classwise'
                    ? sourceInst.classes.find((c) => String(c.id) === String(a.classId))
                    : undefined;

                for (const [subId, sel] of Object.entries(a.subjects || {})) {
                  if (!sel?.selected) continue;
                  const subObj = sourceInst.subjects.find(
                    (s) => String(s.id) === String(subId) || String(s.code) === String(subId),
                  );
                  if (!subObj) continue;
                  const subName = `${subObj.name}${subObj.code ? ` (${subObj.code})` : ''}`;
                  const className =
                    scopeClass?.name ||
                    getSubjectClassNames(sourceInst, subObj.id) ||
                    'All Classes';

                  const allocPeriods = getSubjectPeriodsPerWeek(
                    sourceInst,
                    subObj.id,
                    scopeClass?.id,
                  );
                  const selParsed = parseInt(String(sel.periods ?? ''), 10);
                  const periodsVal =
                    allocPeriods > 0
                      ? allocPeriods
                      : Number.isNaN(selParsed)
                        ? 0
                        : selParsed;

                  rows.push({
                    className,
                    subjectName: subName,
                    periods: periodsVal,
                  });
                }
              }

              rows.sort((r1, r2) => {
                const cCmp = r1.className.localeCompare(r2.className);
                return cCmp !== 0 ? cCmp : r1.subjectName.localeCompare(r2.subjectName);
              });
            }

            const totalPeriods = rows.reduce((sum, r) => sum + r.periods, 0);

            return (
              <div>
                <div
                  style={{
                    maxHeight: 150,
                    overflowY: 'auto',
                    border: '1px solid #cbd5e1',
                    borderRadius: 8,
                    marginBottom: 12,
                    backgroundColor: '#f8fafc',
                    padding: 6,
                  }}
                >
                  {sourceInst.teachers.map((t, idx) => {
                    const tid = String(t.id ?? t.code ?? t.name ?? idx);
                    const label = `${t.name}${t.code ? ` (${t.code})` : ''}`;
                    const active = String(listAssignedTeacherId) === tid;
                    return (
                      <button
                        key={tid}
                        type="button"
                        onClick={() => setListAssignedTeacherId(tid)}
                        style={{
                          display: 'block',
                          width: '100%',
                          textAlign: 'left',
                          padding: '6px 10px',
                          borderRadius: 6,
                          border: 'none',
                          backgroundColor: active ? '#1d4ed8' : 'transparent',
                          color: active ? '#ffffff' : '#0f172a',
                          fontSize: 12,
                          fontWeight: active ? 600 : 500,
                          cursor: 'pointer',
                        }}
                      >
                        {label}
                      </button>
                    );
                  })}
                </div>

                {!listAssignedTeacherId ? (
                  <div style={{ fontSize: 12, color: '#64748b' }}>
                    Select a teacher from the list above to view class-wise assigned periods.
                  </div>
                ) : rows.length === 0 ? (
                  <div style={{ fontSize: 12, color: '#64748b' }}>
                    No assigned subjects found for the selected teacher.
                  </div>
                ) : (
                  <table
                    style={{
                      width: '100%',
                      borderCollapse: 'collapse',
                      fontSize: 12,
                      border: '1px solid #cbd5e1',
                    }}
                  >
                    <thead>
                      <tr style={{ backgroundColor: '#f8fafc' }}>
                        <th
                          style={{
                            textAlign: 'left',
                            padding: '8px 12px',
                            borderBottom: '1px solid #cbd5e1',
                            borderRight: '1px solid #e2e8f0',
                          }}
                        >
                          Class
                        </th>
                        <th
                          style={{
                            textAlign: 'left',
                            padding: '8px 12px',
                            borderBottom: '1px solid #cbd5e1',
                            borderRight: '1px solid #e2e8f0',
                          }}
                        >
                          Subject
                        </th>
                        <th
                          style={{
                            textAlign: 'center',
                            padding: '8px 12px',
                            borderBottom: '1px solid #cbd5e1',
                            width: 130,
                          }}
                        >
                          Assigned Periods
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {rows.map((r, i) => (
                        <tr key={`${r.className}-${r.subjectName}-${i}`}>
                          <td
                            style={{
                              padding: '7px 12px',
                              borderBottom: '1px solid #e2e8f0',
                              borderRight: '1px solid #e2e8f0',
                              fontWeight: 600,
                            }}
                          >
                            {r.className}
                          </td>
                          <td
                            style={{
                              padding: '7px 12px',
                              borderBottom: '1px solid #e2e8f0',
                              borderRight: '1px solid #e2e8f0',
                            }}
                          >
                            {r.subjectName}
                          </td>
                          <td
                            style={{
                              padding: '7px 12px',
                              borderBottom: '1px solid #e2e8f0',
                              textAlign: 'center',
                              fontWeight: 600,
                            }}
                          >
                            {r.periods}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                    <tfoot>
                      <tr style={{ backgroundColor: '#f1f5f9' }}>
                        <td
                          colSpan={2}
                          style={{
                            padding: '8px 12px',
                            textAlign: 'right',
                            fontWeight: 700,
                            borderRight: '1px solid #e2e8f0',
                          }}
                        >
                          Total Periods
                        </td>
                        <td
                          style={{
                            padding: '8px 12px',
                            textAlign: 'center',
                            fontWeight: 700,
                          }}
                        >
                          {totalPeriods}
                        </td>
                      </tr>
                    </tfoot>
                  </table>
                )}
              </div>
            );
          })()}
        </section>

        <section className="generator-section">
          <div className="section-header-bar">
            <h2 className="section-heading">Actions</h2>
            <div className="tab-row">
              {actionTabs.map((t) => (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => setActionTab(t.id)}
                  className={`btn-tab ${actionTab === t.id ? 'active' : ''}`}
                >
                  {t.label}
                </button>
              ))}
              {renderSaveControl()}
            </div>
          </div>

          {actionTab === 'assign' && (
            (() => {
              const isClassFiltered =
                assignClassFilter !== 'ALL' && Boolean(assignClassFilter);
              const selectedAssignClass = isClassFiltered
                ? draft.classes.find((c) => String(c.id) === String(assignClassFilter))
                : undefined;

              const filteredSubjects = isClassFiltered
                ? draft.subjects.filter((s) => subjectMatchesClass(draft, s, assignClassFilter))
                : draft.subjects;

              const scopeClasses =
                isClassFiltered && selectedAssignClass ? [selectedAssignClass] : draft.classes;
              const effectiveAllocations = syncAllocationsFromAssignments(draft).allocations;
              const totalAssignedPeriods = scopeClasses.reduce(
                (sum, cls) =>
                  sum +
                  effectiveAllocations
                    .filter((a) => a.target.classIds.includes(cls.id))
                    .reduce((inner, a) => inner + a.periodsPerWeek, 0),
                0,
              );
              const classCapacityRows = scopeClasses.map((cls) => {
                const cap = getClassCapacity(draft, cls.id);
                const assigned = effectiveAllocations
                  .filter((a) => a.target.classIds.includes(cls.id))
                  .reduce((sum, a) => sum + a.periodsPerWeek, 0);
                return { cls, cap, assigned, over: assigned - cap.open };
              });
              const totalAvailableSlots = classCapacityRows.reduce((sum, r) => sum + r.cap.open, 0);
              const overRows = classCapacityRows.filter((r) => r.over > 0);
              const isOverCapacity = overRows.length > 0;

              const scopeLabel = isClassFiltered
                ? `${selectedAssignClass?.name ?? 'Selected Class'}`
                : 'All Classes';

              return (
                <div>
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      flexWrap: 'wrap',
                      gap: '10px',
                      padding: '10px 12px',
                      marginBottom: '12px',
                      borderRadius: '8px',
                      background: isOverCapacity ? '#fef2f2' : '#f8fafc',
                      border: `1px solid ${isOverCapacity ? '#fca5a5' : '#e2e8f0'}`,
                      color: isOverCapacity ? '#991b1b' : '#0f172a',
                      fontSize: '13px',
                    }}
                  >
                    <div
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        flexWrap: 'wrap',
                        gap: '8px',
                      }}
                    >
                      <label
                        htmlFor="assign-class-filter"
                        style={{ fontWeight: 600, fontSize: '12px' }}
                      >
                        Class Filter:
                      </label>
                      <select
                        id="assign-class-filter"
                        value={assignClassFilter}
                        onChange={(e) => setAssignClassFilter(e.target.value)}
                        className="field-select"
                      >
                        <option value="ALL">All Classes</option>
                        {draft.classes.map((c) => (
                          <option key={c.id} value={c.id}>
                            {c.name}
                          </option>
                        ))}
                      </select>

                      <span>
                        <strong>{scopeLabel} Assigned Periods:</strong>{' '}
                        <strong>{totalAssignedPeriods}</strong>
                        <>
                          {' '}
                          <span>/</span>{' '}
                          <span>
                            Capacity: <strong>{totalAvailableSlots}</strong> (sum of each class&apos;s
                            open slots; see the per-class table below)
                          </span>
                        </>
                      </span>
                    </div>

                    <div>
                      {isOverCapacity ? (
                        <strong style={{ color: '#dc2626' }}>
                          Clash: {overRows.map((r) => `${r.cls.name} +${r.over}`).join(', ')} period(s)
                          over capacity
                        </strong>
                      ) : (
                        <span style={{ color: '#15803d', fontWeight: 600 }}>
                          {scopeLabel}: every class is within its capacity
                        </span>
                      )}
                    </div>
                  </div>

                  {classCapacityRows.length > 0 && (
                    <div style={{ overflowX: 'auto', marginBottom: 12 }}>
                      <table
                        style={{
                          width: '100%',
                          borderCollapse: 'collapse',
                          fontSize: 12,
                          border: '1px solid #e2e8f0',
                        }}
                      >
                        <thead>
                          <tr style={{ background: '#f1f5f9', textAlign: 'left' }}>
                            <th style={{ padding: '6px 8px' }}>Class</th>
                            <th style={{ padding: '6px 8px' }}>Assigned</th>
                            <th style={{ padding: '6px 8px' }}>Regular periods</th>
                            <th style={{ padding: '6px 8px' }}>Extra (class-specific)</th>
                            <th style={{ padding: '6px 8px' }}>Switched off</th>
                            <th style={{ padding: '6px 8px' }}>Capacity</th>
                            <th style={{ padding: '6px 8px' }}>Status</th>
                          </tr>
                        </thead>
                        <tbody>
                          {classCapacityRows.map(({ cls, cap, assigned, over }) => (
                            <tr
                              key={cls.id}
                              style={{
                                borderTop: '1px solid #e2e8f0',
                                background: over > 0 ? '#fef2f2' : undefined,
                              }}
                            >
                              <td style={{ padding: '6px 8px', fontWeight: 600 }}>{cls.name}</td>
                              <td style={{ padding: '6px 8px' }}>{assigned}</td>
                              <td style={{ padding: '6px 8px' }}>{cap.regular}</td>
                              <td style={{ padding: '6px 8px' }}>
                                {cap.extra}
                                {cap.extra > 0 ? ' (extra periods)' : ''}
                              </td>
                              <td style={{ padding: '6px 8px' }}>
                                {cap.offCells}
                                {cap.foreignPeriods > 0
                                  ? ` + ${cap.foreignPeriods} period(s) of other classes`
                                  : ''}
                              </td>
                              <td style={{ padding: '6px 8px', fontWeight: 600 }}>{cap.open}</td>
                              <td
                                style={{
                                  padding: '6px 8px',
                                  fontWeight: 600,
                                  color: over > 0 ? '#dc2626' : '#15803d',
                                }}
                              >
                                {over > 0
                                  ? `+${over} over`
                                  : over === 0
                                    ? 'Full'
                                    : `${-over} spare`}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}

                  <ActionTeacherAssignmentPanel
                    institution={draft}
                    teachers={draft.teachers}
                    classes={
                      isClassFiltered && selectedAssignClass
                        ? [selectedAssignClass]
                        : draft.classes
                    }
                    subjects={filteredSubjects.map((s) => {
                      const classIds = getSubjectClassIds(draft, s);
                      return { ...s, classIds, unassigned: classIds.length === 0 };
                    })}
                    getSubjectPeriodsPerWeek={(subId, classId) =>
                      getSubjectPeriodsPerWeek(draft, subId, classId)
                    }
                    getSubjectClassNames={(subId) =>
                      getSubjectClassNames(draft, subId)
                    }
                    assignments={teacherPeriodAssignments}
                    onChange={handleTeacherAssignmentsChange}
                  />
                </div>
              );
            })()
          )}

          {actionTab !== 'days' && actionTab !== 'assign' && (
            <div className="mode-bar">
              <button
                type="button"
                onClick={() => setActionMode('add')}
                className={`btn-mode ${actionMode === 'add' ? 'active-add' : ''}`}
              >
                {actionTab === 'periods' ? 'Add Period' : 'Add / Upload'}
              </button>
              <button
                type="button"
                onClick={() => setActionMode('edit')}
                className={`btn-mode ${actionMode === 'edit' ? 'active-edit' : ''}`}
              >
                Edit
              </button>
              <button
                type="button"
                onClick={() => setActionMode('remove')}
                className={`btn-mode ${actionMode === 'remove' ? 'active-remove' : ''}`}
              >
                Remove
              </button>
            </div>
          )}

          {actionTab === 'classes' && actionMode === 'add' && (
            <form onSubmit={handleAddClass} className="action-form">
              <input
                type="text"
                value={classNameInput}
                onChange={(e) => setClassNameInput(e.target.value)}
                placeholder="Class name"
                className="field-input"
              />
              <button type="submit" className="btn-mode active-add">
                Add Class
              </button>
              <label className="btn-tab" style={{ margin: 0 }}>
                Upload Excel / CSV
                <input
                  type="file"
                  accept=".xlsx,.xls,.csv"
                  onChange={handleImportClasses}
                  style={{ display: 'none' }}
                />
              </label>
            </form>
          )}

          {actionTab === 'classes' && actionMode === 'edit' && (
            draft.classes.length === 0 ? (
              <EmptyActionNotice message="Nothing to edit — no classes added yet." />
            ) : (
              <div className="action-form">
                <select
                  value={selectedEditClassId}
                  onChange={(e) => setSelectedEditClassId(e.target.value)}
                  className="field-select"
                >
                  <option value="">Select class to edit</option>
                  {draft.classes.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </select>
                {activeEditClass && (
                  <input
                    type="text"
                    value={activeEditClass.name}
                    onChange={(e) => {
                      const val = e.target.value;
                      stageDraft((prev) => ({
                        ...prev,
                        classes: prev.classes.map((item) =>
                          item.id === activeEditClass.id ? { ...item, name: val } : item,
                        ),
                      }));
                    }}
                    className="field-input"
                  />
                )}
              </div>
            )
          )}

          {actionTab === 'classes' && actionMode === 'remove' && (
            draft.classes.length === 0 ? (
              <EmptyActionNotice message="Nothing to remove — no classes added yet." />
            ) : (
              <div className="action-form">
                <select
                  value={selectedRemoveClassId}
                  onChange={(e) => setSelectedRemoveClassId(e.target.value)}
                  className="field-select"
                >
                  <option value="">Select class to remove</option>
                  {draft.classes.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </select>
                {activeRemoveClass && (
                  <button
                    type="button"
                    onClick={() => {
                      const target = activeRemoveClass;
                      stageDraft(
                        (prev) => {
                          const nextAllocations = prev.allocations.flatMap((a) => {
                            if (!a.target.classIds.includes(target.id)) return [a];
                            const remainingClassIds = a.target.classIds.filter(
                              (cid) => cid !== target.id,
                            );
                            if (remainingClassIds.length === 0) return [];
                            return [
                              {
                                ...a,
                                target: {
                                  ...a.target,
                                  classIds: remainingClassIds,
                                },
                              },
                            ];
                          });

                          return {
                            ...prev,
                            classes: prev.classes.filter((item) => item.id !== target.id),
                            allocations: nextAllocations,
                          };
                        },
                        `Removed "${target.name}" from draft — click Save.`,
                      );

                      handleTeacherAssignmentsChange((prev) =>
                        prev.filter(
                          (assignment) =>
                            !(
                              assignment.scopeMode === 'classwise' &&
                              String(assignment.classId) === String(target.id)
                            ),
                        ),
                      );

                      if (selectedEditClassId === target.id) {
                        setSelectedEditClassId('');
                      }
                      if (assignClassFilter === target.id) {
                        setAssignClassFilter('ALL');
                      }
                      if (subjectFilterClassId === target.id) {
                        setSubjectFilterClassId('ALL');
                      }
                      setSelectedRemoveClassId('');
                    }}
                    className="btn-remove-item"
                  >
                    Remove
                  </button>
                )}
              </div>
            )
          )}

          {actionTab === 'teachers' && actionMode === 'add' && (
            <form onSubmit={handleAddTeacher} className="action-form">
              <input
                type="text"
                value={teacherNameInput}
                onChange={(e) => setTeacherNameInput(e.target.value)}
                placeholder="Teacher name"
                className="field-input"
              />
              <input
                type="text"
                value={teacherCodeInput}
                onChange={(e) => setTeacherCodeInput(e.target.value)}
                placeholder="Code"
                className="field-input"
                style={{ width: 90 }}
              />
              <button type="submit" className="btn-mode active-add">
                Add Teacher
              </button>
              <label className="btn-tab" style={{ margin: 0 }}>
                Upload Excel / CSV
                <input
                  type="file"
                  accept=".xlsx,.xls,.csv"
                  onChange={handleImportTeachers}
                  style={{ display: 'none' }}
                />
              </label>
            </form>
          )}

          {actionTab === 'teachers' && actionMode === 'edit' && (
            draft.teachers.length === 0 ? (
              <EmptyActionNotice message="Nothing to edit — no teachers added yet." />
            ) : (
              <div className="action-form">
                <select
                  value={selectedTeacherId}
                  onChange={(e) => setSelectedTeacherId(e.target.value)}
                  className="field-select"
                >
                  <option value="">Select teacher to edit</option>
                  {draft.teachers.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.name} ({t.code})
                    </option>
                  ))}
                </select>
                {activeTeacher && (
                  <>
                    <input
                      type="text"
                      value={activeTeacher.name}
                      onChange={(e) => {
                        const val = e.target.value;
                        stageDraft((prev) => ({
                          ...prev,
                          teachers: prev.teachers.map((t) =>
                            t.id === activeTeacher.id ? { ...t, name: val } : t,
                          ),
                        }));
                      }}
                      className="field-input"
                    />
                    <input
                      type="text"
                      value={activeTeacher.code}
                      onChange={(e) => {
                        const val = e.target.value.toUpperCase();
                        stageDraft((prev) => ({
                          ...prev,
                          teachers: prev.teachers.map((t) =>
                            t.id === activeTeacher.id ? { ...t, code: val } : t,
                          ),
                        }));
                      }}
                      className="field-input"
                      style={{ width: 90 }}
                    />
                  </>
                )}
              </div>
            )
          )}

          {actionTab === 'teachers' && actionMode === 'remove' && (
            draft.teachers.length === 0 ? (
              <EmptyActionNotice message="Nothing to remove — no teachers added yet." />
            ) : (
              <div className="action-form">
                <select
                  value={selectedRemoveTeacherId}
                  onChange={(e) => setSelectedRemoveTeacherId(e.target.value)}
                  className="field-select"
                >
                  <option value="">Select teacher to remove</option>
                  {draft.teachers.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.name} ({t.code})
                    </option>
                  ))}
                </select>
                {activeRemoveTeacher && (
                  <button
                    type="button"
                    onClick={() => {
                      const target = activeRemoveTeacher;
                      stageDraft(
                        (prev) => ({
                          ...prev,
                          teachers: prev.teachers.filter((item) => item.id !== target.id),
                          allocations: prev.allocations.map((a) => ({
                            ...a,
                            teacherIds: a.teacherIds.filter((tid) => tid !== target.id),
                          })),
                        }),
                        `Removed "${target.name}" from draft — click Save.`,
                      );
                      setSelectedRemoveTeacherId('');
                    }}
                    className="btn-remove-item"
                  >
                    Remove
                  </button>
                )}
              </div>
            )
          )}

          {actionTab === 'subjects' && (
            (() => {
              const filteredSubjects =
                draft.subjects.filter((s) =>
                  subjectMatchesClass(draft, s, subjectFilterClassId),
                );

              const totalPeriodsForScope = filteredSubjects.reduce(
                (sum, s) =>
                  sum + getSubjectPeriodsPerWeek(draft, s.id),
                0,
              );

              const selectedClassObj = draft.classes.find(
                (c) => c.id === subjectFilterClassId,
              );

              return (
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    flexWrap: 'wrap',
                    gap: '10px',
                    padding: '10px 12px',
                    marginBottom: '12px',
                    borderRadius: '8px',
                    background: '#f8fafc',
                    border: '1px solid #e2e8f0',
                    fontSize: '13px',
                  }}
                >
                  <div>
                    <strong>
                      {subjectFilterClassId === 'ALL'
                        ? 'All Classes Summary:'
                        : `${selectedClassObj?.name ?? 'Selected Class'} Summary:`}
                    </strong>{' '}
                    <span>
                      Total Subjects: <strong>{filteredSubjects.length}</strong>
                    </span>{' '}
                    <span>·</span>{' '}
                    <span>
                      Total Periods / Week:{' '}
                      <strong>{totalPeriodsForScope}</strong>
                    </span>
                  </div>

                  <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                    <label
                      htmlFor="subject-scope-filter"
                      style={{ fontWeight: 600, fontSize: '12px' }}
                    >
                      Scope:
                    </label>
                    <select
                      id="subject-scope-filter"
                      value={subjectFilterClassId}
                      onChange={(e) => {
                        setSubjectFilterClassId(e.target.value);
                        setSelectedEditSubjectId('');
                        setSelectedRemoveSubjectId('');
                      }}
                      className="field-select"
                    >
                      <option value="ALL">All Classes</option>
                      {draft.classes.map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.name}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>
              );
            })()
          )}

          {actionTab === 'subjects' && actionMode === 'add' && (
            <form onSubmit={handleAddSubject} className="action-form">
              <input
                type="text"
                value={subjectNameInput}
                onChange={(e) => setSubjectNameInput(e.target.value)}
                placeholder="Subject name"
                className="field-input"
              />
              <input
                type="text"
                value={subjectCodeInput}
                onChange={(e) => setSubjectCodeInput(e.target.value)}
                placeholder="Code"
                className="field-input"
                style={{ width: 90 }}
              />
              <input
                type="number"
                min={1}
                max={40}
                value={subjectPeriodsInput}
                onChange={(e) => setSubjectPeriodsInput(e.target.value)}
                placeholder="Periods/wk"
                className="field-input"
                style={{ width: 110 }}
              />
              <select
                required
                value={subjectClassIdInput}
                onChange={(e) => setSubjectClassIdInput(e.target.value)}
                aria-label="Select class for subject (required)"
                className="field-select"
                style={{ minWidth: 165 }}
              >
                <option value="">Select class (required)</option>
                {draft.classes.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
              <button type="submit" className="btn-mode active-add">
                Add Subject
              </button>
              <label className="btn-tab" style={{ margin: 0 }}>
                Upload Excel / CSV
                <input
                  type="file"
                  accept=".xlsx,.xls,.csv"
                  onChange={handleImportSubjects}
                  style={{ display: 'none' }}
                />
              </label>
            </form>
          )}

          {actionTab === 'subjects' && actionMode === 'edit' && (
            (() => {
              const editSubjectsList =
                draft.subjects.filter((s) =>
                  subjectMatchesClass(draft, s, subjectFilterClassId),
                );

              return editSubjectsList.length === 0 ? (
                <EmptyActionNotice message="Nothing to edit — no subjects found for this selection." />
              ) : (
                <div className="action-form" style={{ flexWrap: 'wrap', gap: '8px' }}>
                  <select
                    value={selectedEditSubjectId}
                    onChange={(e) => setSelectedEditSubjectId(e.target.value)}
                    className="field-select"
                    style={{ minWidth: 260 }}
                  >
                    <option value="">Select subject to edit</option>
                    {editSubjectsList.map((s) => {
                      const pCount = getSubjectPeriodsPerWeek(draft, s.id);
                      const matchingAllocs = draft.allocations.filter(
                        (a) => a.subjectId === s.id,
                      );
                      const classNames = Array.from(
                        new Set(
                          matchingAllocs.flatMap((a) =>
                            a.target.classIds.map(
                              (cid) =>
                                draft.classes.find((c) => c.id === cid)?.name ??
                                cid,
                            ),
                          ),
                        ),
                      );
                      const clsPrefix =
                        classNames.length > 0 ? `${classNames.join(', ')} · ` : '';
                      return (
                        <option key={s.id} value={s.id}>
                          {clsPrefix}
                          {s.name} ({s.code}) · {pCount} p/wk
                        </option>
                      );
                    })}
                  </select>
                  {activeEditSubject && (
                    <>
                      <input
                        type="text"
                        value={activeEditSubject.name}
                        onChange={(e) => {
                          const val = e.target.value;
                          stageDraft((prev) => ({
                            ...prev,
                            subjects: prev.subjects.map((item) =>
                              item.id === activeEditSubject.id
                                ? { ...item, name: val }
                                : item,
                            ),
                          }));
                        }}
                        placeholder="Subject name"
                        className="field-input"
                      />
                      <input
                        type="text"
                        value={activeEditSubject.code}
                        onChange={(e) => {
                          const val = e.target.value.toUpperCase();
                          stageDraft((prev) => ({
                            ...prev,
                            subjects: prev.subjects.map((item) =>
                              item.id === activeEditSubject.id
                                ? { ...item, code: val }
                                : item,
                            ),
                          }));
                        }}
                        placeholder="Code"
                        className="field-input"
                        style={{ width: 80 }}
                      />
                      <input
                        type="number"
                        min={1}
                        max={40}
                        value={getSubjectPeriodsPerWeek(draft, activeEditSubject.id, subjectFilterClassId)}
                        onChange={(e) => {
                          const pVal = clampPeriods(
                            e.target.value,
                            DEFAULT_SUBJECT_PERIODS,
                          );
                          const targetClsId =
                            subjectFilterClassId !== 'ALL'
                              ? subjectFilterClassId
                              : '';
                          stageDraft((prev) => ({
                            ...prev,
                            allocations: upsertSubjectAllocation(
                              prev.allocations,
                              activeEditSubject.id,
                              pVal,
                              prev.classes,
                              prev.teachers,
                              targetClsId,
                            ),
                          }));
                        }}
                        title="Periods per week"
                        className="field-input"
                        style={{ width: 90 }}
                      />
                    </>
                  )}
                </div>
              );
            })()
          )}

          {actionTab === 'subjects' && actionMode === 'remove' && (
            (() => {
              const removeSubjectsList =
                draft.subjects.filter((s) =>
                  subjectMatchesClass(draft, s, subjectFilterClassId),
                );

              return removeSubjectsList.length === 0 ? (
                <EmptyActionNotice message="Nothing to remove — no subjects found for this selection." />
              ) : (
                <div className="action-form" style={{ flexWrap: 'wrap', gap: '8px' }}>
                  <select
                    value={selectedRemoveSubjectId}
                    onChange={(e) => setSelectedRemoveSubjectId(e.target.value)}
                    className="field-select"
                    style={{ minWidth: 260 }}
                  >
                    <option value="">Select subject to remove</option>
                    {removeSubjectsList.map((s) => {
                      const pCount = getSubjectPeriodsPerWeek(draft, s.id);
                      const matchingAllocs = draft.allocations.filter(
                        (a) => a.subjectId === s.id,
                      );
                      const classNames = Array.from(
                        new Set(
                          matchingAllocs.flatMap((a) =>
                            a.target.classIds.map(
                              (cid) =>
                                draft.classes.find((c) => c.id === cid)?.name ??
                                cid,
                            ),
                          ),
                        ),
                      );
                      const clsPrefix =
                        classNames.length > 0 ? `${classNames.join(', ')} · ` : '';
                      return (
                        <option key={s.id} value={s.id}>
                          {clsPrefix}
                          {s.name} ({s.code}) · {pCount} p/wk
                        </option>
                      );
                    })}
                  </select>
                  {activeRemoveSubject && (
                    <button
                      type="button"
                      onClick={() => {
                        const target = activeRemoveSubject;
                        stageDraft(
                          (prev) => ({
                            ...prev,
                            subjects: prev.subjects.filter(
                              (item) => item.id !== target.id,
                            ),
                            allocations: prev.allocations.filter(
                              (a) => a.subjectId !== target.id,
                            ),
                            teachers: prev.teachers.map((t) => ({
                              ...t,
                              subjectIds: t.subjectIds.filter(
                                (sid) => sid !== target.id,
                              ),
                            })),
                          }),
                          `Removed "${target.name}" from draft — click Save.`,
                        );
                        handleTeacherAssignmentsChange((prev) =>
                          prev.map((assignment) => {
                            if (!assignment.subjects || !(target.id in assignment.subjects)) {
                              return assignment;
                            }
                            const nextSubjects = { ...assignment.subjects };
                            delete nextSubjects[target.id];
                            return {
                              ...assignment,
                              subjects: nextSubjects,
                            };
                          }),
                        );
                        setSelectedRemoveSubjectId('');
                      }}
                      className="btn-remove-item"
                    >
                      Remove
                    </button>
                  )}
                </div>
              );
            })()
          )}

          {actionTab === 'days' && (
            <div className="days-grid">
              {ALL_DAYS.map((d) => {
                const active = draft.config.workingDays.includes(d);
                return (
                  <button
                    key={d}
                    type="button"
                    onClick={() => handleToggleDay(d)}
                    className={`day-toggle-btn ${active ? 'active-day' : 'leave-day'}`}
                  >
                    <span>{d}</span>
                    <span>{active ? 'Class Day' : 'Leave / Off'}</span>
                  </button>
                );
              })}
            </div>
          )}

          {actionTab === 'periods' && actionMode === 'add' && (
            <div>
              <form onSubmit={handleAddPeriod} className="action-form" style={{ marginBottom: 14 }}>
                <select
                  value={newPeriodKind}
                  onChange={(e) => setNewPeriodKind(e.target.value as PeriodKind)}
                  className="field-select"
                >
                  <option value="teaching">Teaching Period</option>
                  <option value="break">Break</option>
                </select>
                <PeriodClassSelect value={addPeriodClassSelection} classes={draft.classes} onChange={setAddPeriodClassSelection} ariaLabel="All Classes" />
                <div className="time-control-group">
                  <input
                    type="time"
                    value={newPeriodStart}
                    onChange={(e) => {
                      const val = e.target.value;
                      setNewPeriodStart(val);
                      if (val) {
                        setNewPeriodEnd(computeNextEndTime(val, periodGapMinutes));
                      }
                    }}
                    className="field-input"
                  />
                  <button
                    type="button"
                    onClick={() => setNewPeriodStart('')}
                    className="btn-clear-time"
                    title="Clear start time"
                  >
                    Clear
                  </button>
                </div>
                <div className="time-control-group">
                  <input
                    type="time"
                    value={newPeriodEnd}
                    onChange={(e) => {
                      const val = e.target.value;
                      setNewPeriodEnd(val);
                      if (newPeriodStart && val) {
                        setPeriodGapMinutes(getDurationMinutes(newPeriodStart, val, periodGapMinutes));
                      }
                    }}
                    className="field-input"
                  />
                  <button
                    type="button"
                    onClick={() => setNewPeriodEnd('')}
                    className="btn-clear-time"
                    title="Clear end time"
                  >
                    Clear
                  </button>
                </div>
                <button type="submit" className="btn-mode active-add">
                  Add Period
                </button>
              </form>

              {(() => {
                const seen = new Set<string>();
                let repeated = 0;
                draft.config.periods.forEach((p) => {
                  if (p.kind !== 'teaching') return;
                  const k = `${p.startTime}|${p.endTime}`;
                  if (seen.has(k)) repeated += 1;
                  else seen.add(k);
                });
                if (repeated === 0) return null;
                return (
                  <div className="period-day-unselect-box">
                    <span className="period-day-unselect-title">
                      {repeated} period(s) repeat a time that already exists. One period per time is enough — merge them (each class keeps its days):
                    </span>
                    <button type="button" onClick={handleMergeSameTimePeriods} className="btn-mode active-add">
                      Merge same-time periods
                    </button>
                  </div>
                );
              })()}
              <div className="period-day-unselect-box">
                <span className="period-day-unselect-title">
                  Classes that have this period — tick one or more (none ticked = the class chosen above, or every class):
                </span>
                <ClassChips
                  classes={draft.classes}
                  selected={addPeriodClassIds}
                  onToggle={(cid) =>
                    setAddPeriodClassIds((prev) =>
                      prev.includes(cid) ? prev.filter((x) => x !== cid) : [...prev, cid],
                    )
                  }
                />
              </div>

              <div className="period-day-unselect-box">
                <span className="period-day-unselect-title">
                  Unselect specific days for new period (click a day to disable/skip that period on that day):
                </span>
                <div className="period-day-chips">
                  {draft.config.workingDays.map((d) => {
                    const unselected = newPeriodUnselectedDays.includes(d);
                    return (
                      <button
                        key={d}
                        type="button"
                        onClick={() => toggleNewPeriodDay(d)}
                        className={`period-day-chip ${unselected ? 'unselected' : ''}`}
                      >
                        {unselected ? `✕ ${d}` : d}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="period-day-unselect-box" style={{ marginTop: 12 }}>
                <span className="period-day-unselect-title">
                  Quick setup — short day (e.g. 8 periods on most days, 6 on one day):
                </span>
                <div className="action-form" style={{ flexWrap: 'wrap', gap: 8 }}>
                  <select
                    value={shortDayName}
                    onChange={(e) => setShortDayName(e.target.value)}
                    aria-label="Day with fewer periods"
                    className="field-select"
                  >
                    <option value="">Select day</option>
                    {draft.config.workingDays.map((d) => (
                      <option key={d} value={d}>
                        {d}
                      </option>
                    ))}
                  </select>
                  <input
                    type="number"
                    min={1}
                    max={Math.max(1, draft.config.periods.filter((p) => p.kind === 'teaching').length)}
                    value={shortDayPeriods}
                    onChange={(e) => setShortDayPeriods(e.target.value)}
                    aria-label="Teaching periods on that day"
                    className="field-input"
                    style={{ width: 90 }}
                  />
                  <span style={{ fontSize: 12, color: '#475569' }}>
                    teaching period(s) on that day; the later ones are switched off for it
                  </span>
                  <button type="button" onClick={applyShortDayPreset} className="btn-mode active-add">
                    Apply
                  </button>
                </div>
              </div>

              <div className="period-day-unselect-box" style={{ marginTop: 12 }}>
                <span className="period-day-unselect-title">
                  Quick setup — extra periods (the last periods of the day exist only for the classes you tick):
                </span>
                <div className="action-form" style={{ flexWrap: 'wrap', gap: 8 }}>
                  <input
                    type="number"
                    min={1}
                    value={extraPeriodCount}
                    onChange={(e) => setExtraPeriodCount(e.target.value)}
                    aria-label="Number of extra periods"
                    className="field-input"
                    style={{ width: 90 }}
                  />
                  <span style={{ fontSize: 12, color: '#475569' }}>extra period(s) for:</span>
                  {draft.classes.map((c) => (
                    <label key={c.id} style={{ fontSize: 12, display: 'inline-flex', gap: 4, alignItems: 'center' }}>
                      <input
                        type="checkbox"
                        checked={extraPeriodClassIds.includes(c.id)}
                        onChange={() =>
                          setExtraPeriodClassIds((prev) =>
                            prev.includes(c.id) ? prev.filter((id) => id !== c.id) : [...prev, c.id],
                          )
                        }
                      />
                      {c.name}
                    </label>
                  ))}
                  <button type="button" onClick={applyExtraPeriodsPreset} className="btn-mode active-add">
                    Apply
                  </button>
                  <button type="button" onClick={clearClassSpecificPeriods} className="btn-tab">
                    Make all periods common
                  </button>
                </div>
              </div>
            </div>
          )}

          {actionTab === 'periods' && actionMode === 'edit' && (
            draft.config.periods.length === 0 ? (
              <EmptyActionNotice message="Nothing to edit — no periods added yet." />
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                <div className="action-form" style={{ flexWrap: 'wrap', gap: 8 }}>
                  <select
                    value={selectedEditPeriodIdx}
                    onChange={(e) => setSelectedEditPeriodIdx(e.target.value)}
                    className="field-select"
                  >
                    <option value="">Select period to edit</option>
                    {draft.config.periods.map((p, idx) => (
                      <option key={`${idx}_${p.label}`} value={String(idx)}>
                        {p.label} ({p.kind === 'break' ? 'Break' : 'Teaching'} · {formatTimeRange12h(p.startTime, p.endTime)})
                      </option>
                    ))}
                  </select>
                  {activeEditPeriodEntry && (
                    <>
                      <input
                        type="text"
                        value={activeEditPeriodEntry.period.label}
                        onChange={(e) => {
                          const nextLabel = e.target.value;
                          const targetIdx = activeEditPeriodEntry.idx;
                          stageDraft((prev) => {
                            const oldPeriod = prev.config.periods[targetIdx];
                            if (!oldPeriod) return prev;
                            const updatedPeriod = { ...oldPeriod, label: nextLabel };
                            const nextPeriods = prev.config.periods.map((item, i) =>
                              i === targetIdx ? updatedPeriod : item,
                            );
                            const oldKey = getPeriodKey(oldPeriod, targetIdx);
                            const newKey = getPeriodKey(updatedPeriod, targetIdx);
                            const currentMap = readDisabledDaysByPeriod(prev);
                            const nextMap: PeriodDisabledMap = { ...currentMap };
                            if (oldKey !== newKey && oldKey in nextMap) {
                              nextMap[newKey] = nextMap[oldKey];
                              delete nextMap[oldKey];
                            }
                            return writeDisabledDaysByPeriod(
                              {
                                ...prev,
                                config: { ...prev.config, periods: nextPeriods },
                              },
                              nextMap,
                            );
                          });
                        }}
                        placeholder="Period label (e.g. P1, Break)"
                        className="field-input"
                        style={{ width: 140 }}
                      />
                      <select
                        value={activeEditPeriodEntry.period.kind}
                        onChange={(e) => {
                          const nextKind = e.target.value as PeriodKind;
                          const targetIdx = activeEditPeriodEntry.idx;
                          stageDraft((prev) => ({
                            ...prev,
                            config: {
                              ...prev.config,
                              periods: prev.config.periods.map((item, i) =>
                                i === targetIdx ? { ...item, kind: nextKind } : item,
                              ),
                            },
                          }));
                        }}
                        className="field-select"
                      >
                        <option value="teaching">Teaching Period</option>
                        <option value="break">Break</option>
                      </select>
                      <PeriodClassSelect
                        value={
                          readPeriodClassScopes(draft)[
                            getPeriodKey(activeEditPeriodEntry.period, activeEditPeriodEntry.idx)
                          ]?.[0] ?? 'ALL'
                        }
                        classes={draft.classes}
                        onChange={(v: string) => {
                          const pKey = getPeriodKey(
                            activeEditPeriodEntry.period,
                            activeEditPeriodEntry.idx,
                          );
                          setEditPeriodClassSelection(v);
                          stageDraft((prev) => {
                            const next: PeriodClassScopeMap = { ...readPeriodClassScopes(prev) };
                            if (!v || v === 'ALL') delete next[pKey];
                            else next[pKey] = [v];
                            return writePeriodClassScopes(prev, next);
                          }, 'Period class scope updated in draft — click Save.');
                        }}
                        ariaLabel="All Classes"
                      />
                      {(() => {
                        const scope =
                          readPeriodClassScopes(draft)[
                            getPeriodKey(activeEditPeriodEntry.period, activeEditPeriodEntry.idx)
                          ] ?? [];
                        if (scope.length === 0) return null;
                        const names = scope.map(
                          (cid) => draft.classes.find((c) => c.id === cid)?.name ?? cid,
                        );
                        return (
                          <span style={{ fontSize: 12, color: '#475569' }}>
                            Only for: {names.join(', ')}
                          </span>
                        );
                      })()}
                      <ClassChips
                        classes={draft.classes}
                        selected={
                          readPeriodClassScopes(draft)[
                            getPeriodKey(activeEditPeriodEntry.period, activeEditPeriodEntry.idx)
                          ] ?? []
                        }
                        onToggle={(cid) => {
                          const pKey = getPeriodKey(
                            activeEditPeriodEntry.period,
                            activeEditPeriodEntry.idx,
                          );
                          stageDraft((prev) => {
                            const next: PeriodClassScopeMap = { ...readPeriodClassScopes(prev) };
                            const current = next[pKey] ?? [];
                            const updated = current.includes(cid)
                              ? current.filter((x) => x !== cid)
                              : [...current, cid];
                            if (updated.length === 0 || updated.length >= prev.classes.length) delete next[pKey];
                            else next[pKey] = updated;
                            return writePeriodClassScopes(prev, next);
                          }, 'Period class scope updated in draft — click Save.');
                        }}
                      />
                      <input
                        type="time"
                        value={activeEditPeriodEntry.period.startTime}
                        onChange={(e) => {
                          const val = e.target.value;
                          const targetIdx = activeEditPeriodEntry.idx;
                          stageDraft((prev) => {
                            const current = prev.config.periods[targetIdx];
                            if (!current) return prev;
                            const dur = getDurationMinutes(
                              current.startTime,
                              current.endTime,
                              periodGapMinutes,
                            );
                            const nextEnd = val
                              ? computeNextEndTime(val, dur)
                              : current.endTime;
                            return {
                              ...prev,
                              config: {
                                ...prev.config,
                                periods: prev.config.periods.map((item, i) =>
                                  i === targetIdx
                                    ? { ...item, startTime: val, endTime: nextEnd }
                                    : item,
                                ),
                              },
                            };
                          });
                        }}
                        className="field-input"
                      />
                      <input
                        type="time"
                        value={activeEditPeriodEntry.period.endTime}
                        onChange={(e) => {
                          const val = e.target.value;
                          const targetIdx = activeEditPeriodEntry.idx;
                          stageDraft((prev) => ({
                            ...prev,
                            config: {
                              ...prev.config,
                              periods: prev.config.periods.map((item, i) =>
                                i === targetIdx ? { ...item, endTime: val } : item,
                              ),
                            },
                          }));
                        }}
                        className="field-input"
                      />
                    </>
                  )}
                </div>

                {activeEditPeriodEntry && (
                  <div className="period-day-unselect-box">
                    <span className="period-day-unselect-title">
                      Unselect specific days for &ldquo;{activeEditPeriodEntry.period.label}&rdquo;:
                    </span>
                    <div className="period-day-chips">
                      {draft.config.workingDays.map((d) => {
                        const pKey = getPeriodKey(
                          activeEditPeriodEntry.period,
                          activeEditPeriodEntry.idx,
                        );
                        const unselected = (draftDisabledDaysByPeriod[pKey] ?? []).includes(d);
                        return (
                          <button
                            key={d}
                            type="button"
                            onClick={() => toggleExistingPeriodDisabledDay(pKey, d)}
                            className={`period-day-chip ${unselected ? 'unselected' : ''}`}
                          >
                            {unselected ? `✕ ${d}` : d}
                          </button>
                        );
                      })}
                    </div>
                    {(() => {
                      const pKey = getPeriodKey(activeEditPeriodEntry.period, activeEditPeriodEntry.idx);
                      const scope = readPeriodClassScopes(draft)[pKey];
                      if (!scope || scope.length === 0) return null;
                      const perClass = readPeriodClassDays(draft)[pKey] ?? {};
                      return (
                        <div style={{ marginTop: 10 }}>
                          <span className="period-day-unselect-title">
                            Days for each class — untick the days a class does NOT have this period:
                          </span>
                          {scope.map((cid) => {
                            const cls = draft.classes.find((c) => c.id === cid);
                            if (!cls) return null;
                            const on = perClass[cid] ?? draft.config.workingDays;
                            return (
                              <div key={cid} style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', margin: '4px 0' }}>
                                <strong style={{ minWidth: 64 }}>{cls.name}</strong>
                                <div className="period-day-chips">
                                  {draft.config.workingDays.map((d) => {
                                    const isOn = on.includes(d);
                                    return (
                                      <button
                                        key={d}
                                        type="button"
                                        onClick={() => toggleClassPeriodDay(pKey, cid, d)}
                                        className={`period-day-chip ${isOn ? '' : 'unselected'}`}
                                      >
                                        {isOn ? d : `✕ ${d}`}
                                      </button>
                                    );
                                  })}
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      );
                    })()}
                  </div>
                )}
              </div>
            )
          )}

          {actionTab === 'periods' && actionMode === 'remove' && (
            draft.config.periods.length === 0 ? (
              <EmptyActionNotice message="Nothing to remove — no periods added yet." />
            ) : (
              <div className="action-form">
                <select
                  value={selectedRemovePeriodIdx}
                  onChange={(e) => setSelectedRemovePeriodIdx(e.target.value)}
                  className="field-select"
                >
                  <option value="">Select period to remove</option>
                  {draft.config.periods.map((p, idx) => (
                    <option key={`${idx}_${p.label}`} value={String(idx)}>
                      {p.label} ({p.kind === 'break' ? 'Break' : 'Teaching'} · {formatTimeRange12h(p.startTime, p.endTime)})
                    </option>
                  ))}
                </select>
                {activeRemovePeriodEntry && (
                  <button
                    type="button"
                    onClick={() => {
                      handleRemovePeriodAt(activeRemovePeriodEntry.idx);
                      setSelectedRemovePeriodIdx('');
                    }}
                    className="btn-remove-item"
                  >
                    Remove
                  </button>
                )}
              </div>
            )
          )}
        </section>

        <section className="generator-section">
          <div className="section-header-bar">
            <h2 className="section-heading">Advanced</h2>
            <div className="tab-row">
              <button
                type="button"
                onClick={() => setAdvancedTab('concessions')}
                className={`btn-tab ${advancedTab === 'concessions' ? 'active' : ''}`}
              >
                Concessions
              </button>
              <button
                type="button"
                onClick={() => setAdvancedTab('blocking')}
                className={`btn-tab ${advancedTab === 'blocking' ? 'active' : ''}`}
              >
                Blocking
              </button>
              <button
                type="button"
                onClick={() => setAdvancedTab('reserve')}
                className={`btn-tab ${advancedTab === 'reserve' ? 'active' : ''}`}
              >
                Reserve
              </button>
              <button
                type="button"
                onClick={() => setAdvancedTab('pattern')}
                className={`btn-tab ${advancedTab === 'pattern' ? 'active' : ''}`}
              >
                Weekly Pattern
              </button>
              {renderSaveControl()}
            </div>
          </div>

          {advancedTab === 'concessions' && (
            <div>
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  flexWrap: 'wrap',
                  gap: 10,
                  marginBottom: 12,
                }}
              >
                <div className="action-form" style={{ margin: 0 }}>
                  <select
                    aria-label="Select teacher for concessions"
                    value={concessionTeacherId}
                    onChange={(e) => {
                      const nextId = e.target.value;
                      setConcessionTeacherId(nextId);
                      setSelectedConcessionTeacherIds(nextId ? [nextId] : []);
                      setConcessionDaySelect('');
                      setConcessionPeriodSelect('');
                      setConcessionEditOpen(Boolean(nextId));
                    }}
                    className="field-select"
                    style={{ minWidth: 230 }}
                  >
                    <option value="">Select teacher</option>
                    {draft.teachers.map((t) => (
                      <option key={t.id} value={t.id}>
                        {t.name} ({t.code})
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              {concessionEditOpen && activeConcessionTeacher && (() => {
                const currentMinPerDay = getTeacherMinPerDay(activeConcessionTeacher);

                return (
                  <div className="concession-editor-panel">
                    <div
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: 8,
                        flexWrap: 'wrap',
                      }}
                    >
                      <strong style={{ fontSize: 14 }}>
                        {activeConcessionTeacher.name} ({activeConcessionTeacher.code}) — Concessions
                      </strong>
                      <button
                        type="button"
                        onClick={() => setConcessionEditOpen(false)}
                        className="btn-clear-time"
                      >
                        Done
                      </button>
                    </div>

                    <div className="concession-limits-row">
                      <LimitDropdownField
                        label="Max Continuous"
                        value={activeConcessionTeacher.maxConsecutivePeriods}
                        minVal={1}
                        maxVal={10}
                        defaultCustom={4}
                        onChange={(nextVal) => {
                          stageDraft((prev) => ({
                            ...prev,
                            teachers: prev.teachers.map((item) =>
                              item.id === activeConcessionTeacher.id
                                ? { ...item, maxConsecutivePeriods: nextVal }
                                : item,
                            ),
                          }));
                        }}
                      />

                      <LimitDropdownField
                        label="Max / Day"
                        value={activeConcessionTeacher.maxPeriodsPerDay}
                        minVal={1}
                        maxVal={20}
                        defaultCustom={7}
                        onChange={(nextVal) => {
                          stageDraft((prev) => ({
                            ...prev,
                            teachers: prev.teachers.map((item) =>
                              item.id === activeConcessionTeacher.id
                                ? { ...item, maxPeriodsPerDay: nextVal }
                                : item,
                            ),
                          }));
                        }}
                      />

                      <LimitDropdownField
                        label="Minimum / Day"
                        value={currentMinPerDay}
                        minVal={1}
                        maxVal={20}
                        defaultCustom={2}
                        onChange={(nextVal) => {
                          stageDraft((prev) => ({
                            ...prev,
                            teachers: prev.teachers.map((item) =>
                              item.id === activeConcessionTeacher.id
                                ? ({ ...item, minPeriodsPerDay: nextVal } as Teacher)
                                : item,
                            ),
                          }));
                        }}
                      />
                    </div>

                    <div className="concession-sub-block">
                      <span className="concession-sub-title">Disable Entire Day</span>
                      <div className="days-grid">
                        {draft.config.workingDays.map((day, dIdx) => {
                          const disabledDay = isTeacherDayDisabled(
                            activeConcessionTeacher,
                            dIdx,
                            draft.config.periods.length,
                          );
                          return (
                            <button
                              key={day}
                              type="button"
                              onClick={() =>
                                setTeacherDayDisabledState(
                                  activeConcessionTeacher.id,
                                  dIdx,
                                  !disabledDay,
                                )
                              }
                              className={`day-toggle-btn ${disabledDay ? 'leave-day' : 'active-day'}`}
                            >
                              <span>{day}</span>
                              <span>{disabledDay ? 'Disabled' : 'Active'}</span>
                            </button>
                          );
                        })}
                      </div>
                    </div>

                    <div className="concession-sub-block">
                      <span className="concession-sub-title">Disable Specific Period on Day</span>
                      <div className="action-form">
                        <select
                          aria-label="Select day to disable period"
                          value={concessionDaySelect}
                          onChange={(e) => setConcessionDaySelect(e.target.value)}
                          className="field-select"
                        >
                          <option value="">Select day</option>
                          {draft.config.workingDays.map((d) => (
                            <option key={d} value={d}>
                              {d}
                            </option>
                          ))}
                        </select>

                        <select
                          aria-label="Select period to disable on day"
                          value={concessionPeriodSelect}
                          onChange={(e) => setConcessionPeriodSelect(e.target.value)}
                          className="field-select"
                        >
                          <option value="">Select period</option>
                          {draft.config.periods.map((p, pIdx) => (
                            <option key={`${pIdx}_${p.label}`} value={String(pIdx)}>
                              {p.label} ({formatTimeRange12h(p.startTime, p.endTime)})
                            </option>
                          ))}
                        </select>

                        <button
                          type="button"
                          onClick={() => {
                            const dIdx = draft.config.workingDays.findIndex(
                              (d) => d === concessionDaySelect,
                            );
                            const pIdx = Number(concessionPeriodSelect);
                            if (dIdx < 0) {
                              triggerShake('Please select a day.');
                              return;
                            }
                            if (
                              concessionPeriodSelect === '' ||
                              !Number.isInteger(pIdx) ||
                              pIdx < 0 ||
                              pIdx >= draft.config.periods.length
                            ) {
                              triggerShake('Please select a period.');
                              return;
                            }
                            setTeacherPeriodOnDayState(
                              activeConcessionTeacher.id,
                              dIdx,
                              pIdx,
                              false,
                            );
                          }}
                          className="btn-mode active-remove"
                        >
                          Disable Period
                        </button>
                      </div>

                      {activeConcessionDisabledSlots.length > 0 && (
                        <div className="period-day-chips" style={{ marginTop: 4 }}>
                          {activeConcessionDisabledSlots.map((slot) => (
                            <span
                              key={`${slot.dayIndex}_${slot.periodIndex}`}
                              className="disabled-rule-pill"
                            >
                              {slot.day} · {slot.periodLabel}
                              <button
                                type="button"
                                onClick={() =>
                                  setTeacherPeriodOnDayState(
                                    activeConcessionTeacher.id,
                                    slot.dayIndex,
                                    slot.periodIndex,
                                    true,
                                  )
                                }
                                className="disabled-rule-remove"
                                title="Re-enable period on this day"
                              >
                                ✕
                              </button>
                            </span>
                          ))}
                        </div>
                      )}
                    </div>
                  </div>
                );
              })()}

              {!concessionEditOpen && (
                <div className="adv-grid">
                  {draft.teachers.length === 0 ? (
                    <div style={{ fontSize: 13, color: '#64748b' }}>No teachers added yet.</div>
                  ) : (
                    draft.teachers.map((t) => {
                      const isChecked = selectedConcessionTeacherIds.includes(t.id);
                      const minPerDayVal = getTeacherMinPerDay(t);
                      const offDaysCount = draft.config.workingDays.filter((_, dIdx) =>
                        isTeacherDayDisabled(t, dIdx, draft.config.periods.length),
                      ).length;
                      const offPeriodsCount = (t.availability ?? []).reduce(
                        (sum, row, dIdx) => {
                          if (isTeacherDayDisabled(t, dIdx, draft.config.periods.length)) {
                            return sum;
                          }
                          return (
                            sum +
                            (Array.isArray(row)
                              ? row.filter((v) => v === false).length
                              : 0)
                          );
                        },
                        0,
                      );

                      return (
                        <div key={t.id} className="adv-card">
                          <div
                            style={{
                              display: 'flex',
                              alignItems: 'center',
                              justifyContent: 'space-between',
                              gap: 8,
                            }}
                          >
                            <label
                              style={{
                                display: 'inline-flex',
                                alignItems: 'center',
                                gap: 8,
                                cursor: 'pointer',
                                fontWeight: 700,
                              }}
                            >
                              <input
                                type="checkbox"
                                checked={isChecked}
                                onChange={(e) => {
                                  const checked = e.target.checked;
                                  setSelectedConcessionTeacherIds((prev) => {
                                    if (checked) {
                                      return prev.includes(t.id) ? prev : [...prev, t.id];
                                    }
                                    return prev.filter((id) => id !== t.id);
                                  });
                                }}
                              />
                              <span>
                                {t.name} ({t.code})
                              </span>
                            </label>

                            <button
                              type="button"
                              onClick={() => {
                                setConcessionTeacherId(t.id);
                                setSelectedConcessionTeacherIds([t.id]);
                                setConcessionDaySelect('');
                                setConcessionPeriodSelect('');
                                setConcessionEditOpen(true);
                              }}
                              className="btn-tab"
                              style={{ minHeight: 30, padding: '4px 10px', fontSize: 12 }}
                            >
                              Edit
                            </button>
                          </div>

                          <div style={{ fontSize: 12, color: '#475569' }}>
                            Max Continuous:{' '}
                            <strong>
                              {t.maxConsecutivePeriods > 0
                                ? t.maxConsecutivePeriods
                                : 'No Limit'}
                            </strong>{' '}
                            · Max/Day:{' '}
                            <strong>
                              {t.maxPeriodsPerDay > 0 ? t.maxPeriodsPerDay : 'No Limit'}
                            </strong>{' '}
                            · Min/Day:{' '}
                            <strong>{minPerDayVal > 0 ? minPerDayVal : 'No Limit'}</strong>
                          </div>

                          {(offDaysCount > 0 || offPeriodsCount > 0) && (
                            <div style={{ fontSize: 11, color: '#991b1b', fontWeight: 600 }}>
                              {offDaysCount > 0 ? `${offDaysCount} day(s) off` : ''}
                              {offDaysCount > 0 && offPeriodsCount > 0 ? ' · ' : ''}
                              {offPeriodsCount > 0 ? `${offPeriodsCount} period(s) off` : ''}
                            </div>
                          )}
                        </div>
                      );
                    })
                  )}
                </div>
              )}
            </div>
          )}

          {advancedTab === 'blocking' && (
            <div className="concession-editor-panel" style={{ marginBottom: 0 }}>
              <div className="mode-bar" style={{ marginBottom: 0 }}>
                <button
                  type="button"
                  onClick={() => {
                    setBlockingScope('teacher');
                    setBlockingTargetId(draft.teachers[0]?.id ?? '');
                  }}
                  className={`btn-mode ${blockingScope === 'teacher' ? 'active-edit' : ''}`}
                >
                  Teacher Wise
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setBlockingScope('subject');
                    setBlockingTargetId(draft.subjects[0]?.id ?? '');
                  }}
                  className={`btn-mode ${blockingScope === 'subject' ? 'active-edit' : ''}`}
                >
                  Subject Wise
                </button>
              </div>

              <div className="action-form">
                <select
                  aria-label="Select day for period assignment"
                  value={blockingDaySelect}
                  onChange={(e) => setBlockingDaySelect(e.target.value)}
                  className="field-select"
                >
                  <option value="ALL">All Days</option>
                  {draft.config.workingDays.map((d) => (
                    <option key={d} value={d}>
                      {d}
                    </option>
                  ))}
                </select>

                <select
                  aria-label="Select period for assignment"
                  value={blockingPeriodSelect}
                  onChange={(e) => setBlockingPeriodSelect(e.target.value)}
                  className="field-select"
                >
                  <option value="">Select period</option>
                  {draft.config.periods.map((p, idx) => (
                    <option key={`${idx}_${p.label}`} value={String(idx)}>
                      {p.label} ({formatTimeRange12h(p.startTime, p.endTime)})
                    </option>
                  ))}
                </select>

                <select
                  aria-label={blockingScope === 'teacher' ? 'Select teacher' : 'Select subject'}
                  value={blockingTargetId}
                  onChange={(e) => setBlockingTargetId(e.target.value)}
                  className="field-select"
                >
                  <option value="">
                    {blockingScope === 'teacher' ? 'Select teacher' : 'Select subject'}
                  </option>
                  {blockingScope === 'teacher'
                    ? draft.teachers.map((t) => (
                        <option key={t.id} value={t.id}>
                          {t.name} ({t.code})
                        </option>
                      ))
                    : draft.subjects.map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.name} ({s.code})
                        </option>
                      ))}
                </select>

                <button
                  type="button"
                  onClick={() => {
                    const pIdx = Number(blockingPeriodSelect);
                    if (
                      blockingPeriodSelect === '' ||
                      !Number.isInteger(pIdx) ||
                      pIdx < 0 ||
                      pIdx >= draft.config.periods.length
                    ) {
                      triggerShake('Please select a period.');
                      return;
                    }
                    if (!blockingTargetId) {
                      triggerShake(
                        blockingScope === 'teacher'
                          ? 'Please select a teacher.'
                          : 'Please select a subject.',
                      );
                      return;
                    }
                    const chosenDay: WorkingDay | 'ALL' =
                      blockingDaySelect === 'ALL' || !blockingDaySelect
                        ? 'ALL'
                        : (blockingDaySelect as WorkingDay);

                    stageDraft(
                      (prev) =>
                        applyPeriodAssignmentRule(prev, {
                          scope: blockingScope,
                          targetId: blockingTargetId,
                          day: chosenDay,
                          periodIndex: pIdx,
                        }),
                      'Period assignment added to draft — click Save.',
                    );
                  }}
                  className="btn-mode active-add"
                >
                  Assign Period
                </button>
              </div>

              {draftAssignmentRules.length > 0 && (
                <div className="concession-sub-block">
                  <span className="concession-sub-title">Assigned Periods</span>
                  <div className="period-day-chips">
                    {draftAssignmentRules.map((rule) => {
                      const periodLabel =
                        draft.config.periods[rule.periodIndex]?.label ??
                        `P${rule.periodIndex + 1}`;
                      const targetLabel =
                        rule.scope === 'teacher'
                          ? (() => {
                              const t = draft.teachers.find((item) => item.id === rule.targetId);
                              return t ? `Teacher: ${t.name} (${t.code})` : `Teacher: ${rule.targetId}`;
                            })()
                          : (() => {
                              const s = draft.subjects.find((item) => item.id === rule.targetId);
                              return s ? `Subject: ${s.name} (${s.code})` : `Subject: ${rule.targetId}`;
                            })();
                      const dayLabel = rule.day === 'ALL' ? 'All Days' : rule.day;

                      return (
                        <span key={rule.id} className="assigned-rule-pill">
                          {dayLabel} · {periodLabel} → {targetLabel}
                          <button
                            type="button"
                            onClick={() => removePeriodAssignmentRule(rule.id)}
                            className="disabled-rule-remove"
                            title="Remove period assignment"
                          >
                            ✕
                          </button>
                        </span>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
          )}

          {advancedTab === 'reserve' && (
            <ReservePanel
              draft={draft}
              reservations={draftReservations}
              onAdd={addPeriodReservation}
              onRemove={removePeriodReservation}
              onError={triggerShake}
            />
          )}

          {advancedTab === 'pattern' && (
            <TeacherPatternPanel
              draft={draft}
              saved={institution}
              selectedTeacherId={patternTeacherId}
              onSelectTeacher={setPatternTeacherId}
              onApply={applyWeeklyPattern}
              onError={triggerShake}
            />
          )}
        </section>

        <section className="generator-section">
          <div className="section-header-bar">
            <h2 className="section-heading">Generated Timetable Grid</h2>
            {institution.classes.length > 0 && (
              <div className="tab-row">
                <label
                  htmlFor="view-class-select"
                  style={{ fontSize: 12, fontWeight: 600, color: '#475569' }}
                >
                  Class:
                </label>
                <select
                  id="view-class-select"
                  value={effectiveViewClassId}
                  onChange={(e) => setViewClassId(e.target.value)}
                  className="field-select"
                >
                  {institution.classes.map((cls) => (
                    <option key={cls.id} value={cls.id}>
                      {cls.name}
                    </option>
                  ))}
                </select>
              </div>
            )}
          </div>

          {statusMessage && !validationError && (
            <div className="alert-info">{statusMessage}</div>
          )}
          {postSolveWarnings.map((w, i) => (
            <div key={`pw_${i}`} className="alert-error" role="alert">
              {w}
            </div>
          ))}

          {!solver.result || solver.result.slots.length === 0 ? (
            <div style={{ fontSize: 13, color: '#64748b' }}>
              No timetable generated yet. Click Generate above to build the schedule.
            </div>
          ) : (
            <>
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 10,
                  marginBottom: 12,
                  flexWrap: 'wrap',
                }}
              >
                <button
                  type="button"
                  onClick={handleViewPdf}
                  className="btn-generate"
                  style={{ background: '#1e3a8a' }}
                >
                  View PDF
                </button>
                <button
                  type="button"
                  onClick={handleViewExcel}
                  className="btn-generate"
                  style={{ background: '#0f766e' }}
                >
                  View Excel
                </button>
              </div>
              <div style={{ overflowX: 'auto' }}>
              <table className="grid-preview-table">
                <thead>
                  <tr>
                    <th>Period</th>
                    {institution.config.workingDays.map((day) => (
                      <th key={day}>{day}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {institution.config.periods.map((period, pIdx) => {
                    const pKey = getPeriodKey(period, pIdx);
                    const disabledDays = savedDisabledDaysByPeriod[pKey] ?? [];
                    const isBreak = period.kind === 'break';

                    return (
                      <tr key={`${pIdx}_${period.label}`}>
                        <td>
                          <strong>{period.label}</strong>
                          <div style={{ fontSize: 11, color: '#64748b' }}>
                            {formatTimeRange12h(period.startTime, period.endTime)}
                          </div>
                        </td>
                        {institution.config.workingDays.map((day) => {
                          if (isBreak) {
                            return (
                              <td key={day} style={{ color: '#64748b', fontStyle: 'italic' }}>
                                Break
                              </td>
                            );
                          }
                          if (
                            disabledDays.includes(day) ||
                            (effectiveViewClassId && !savedCellOpen(pKey, effectiveViewClassId, day))
                          ) {
                            return (
                              <td
                                key={day}
                                style={{
                                  color: '#991b1b',
                                  background: '#fef2f2',
                                  fontWeight: 600,
                                }}
                              >
                                Disabled
                              </td>
                            );
                          }
                          const cellSlots = slotsByDayPeriod.get(`${day}:${pIdx}`) ?? [];
                          if (cellSlots.length === 0) {
                            return <td key={day}>—</td>;
                          }
                          return (
                            <td key={day}>
                              {cellSlots.map((slot, sIdx) => {
                                const subj = institution.subjects.find(
                                  (s) => s.id === slot.subjectId,
                                );
                                const tNames = (slot.teacherIds ?? [])
                                  .map(
                                    (tid) =>
                                      institution.teachers.find((t) => t.id === tid)?.name,
                                  )
                                  .filter((n): n is string => Boolean(n))
                                  .join(', ');
                                return (
                                  <div
                                    key={slot.id || `${day}_${pIdx}_${sIdx}`}
                                    style={{ marginBottom: sIdx < cellSlots.length - 1 ? 4 : 0 }}
                                  >
                                    <strong>{subj?.name || subj?.code || 'Subject'}</strong>
                                    {tNames && (
                                      <div style={{ fontSize: 11, color: '#475569' }}>
                                        {tNames}
                                      </div>
                                    )}
                                  </div>
                                );
                              })}
                            </td>
                          );
                        })}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            </>
          )}
        </section>

        {previewMode === 'pdf' && previewPayload && (
          <PdfPreviewModal
            payload={previewPayload}
            onClose={() => setPreviewMode(null)}
          />
        )}
        {previewMode === 'excel' && previewPayload && (
          <ExcelPreviewModal
            payload={previewPayload}
            onClose={() => setPreviewMode(null)}
          />
        )}
      </main>
    </div>
  );
}