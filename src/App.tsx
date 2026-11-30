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
  TimetableSlot,
} from './types/timetable';
import { useTimetableSolver } from './hooks/useTimetableSolver';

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

type ListTab = 'classes' | 'teachers' | 'subjects' | 'days' | 'periods';
type ActionTab = 'classes' | 'teachers' | 'subjects' | 'days' | 'periods';
type ActionMode = 'add' | 'remove' | 'edit';
type AdvancedTab = 'concessions' | 'blocking' | 'constraints';

const GENERATOR_STYLES = `
  @keyframes subtleShake {
    0%, 100% { transform: translateX(0); }
    20% { transform: translateX(-6px); }
    40% { transform: translateX(6px); }
    60% { transform: translateX(-4px); }
    80% { transform: translateX(4px); }
  }
  .shake-alert {
    animation: subtleShake 0.36s ease-in-out;
  }
  .generator-shell {
    max-width: 1120px;
    margin: 0 auto;
    padding: 24px 18px 64px;
    font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
    color: #0f172a;
  }
  .generator-section {
    background: #ffffff;
    border: 1px solid #e2e8f0;
    border-radius: 10px;
    padding: 18px 20px;
    margin-bottom: 18px;
    box-shadow: 0 1px 2px rgba(15, 23, 42, 0.04);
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
  .btn-tab {
    padding: 6px 13px;
    border-radius: 6px;
    border: 1px solid #cbd5e1;
    background: #f8fafc;
    color: #1e293b;
    font-size: 13px;
    font-weight: 600;
    cursor: pointer;
    transition: background-color 0.15s ease, color 0.15s ease, border-color 0.15s ease;
  }
  .btn-tab:hover {
    background: #e2e8f0;
    color: #0f172a;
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
  .btn-mode {
    padding: 6px 13px;
    border-radius: 6px;
    border: 1px solid #cbd5e1;
    background: #ffffff;
    color: #1e293b;
    font-size: 13px;
    font-weight: 600;
    cursor: pointer;
    transition: background-color 0.15s ease, color 0.15s ease, border-color 0.15s ease;
  }
  .btn-mode:hover {
    background: #f1f5f9;
    color: #0f172a;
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
    padding: 5px 10px;
    border-radius: 6px;
    border: 1px solid #fecaca;
    background: #fef2f2;
    color: #b91c1c;
    font-size: 12px;
    font-weight: 600;
    cursor: pointer;
  }
  .btn-remove-item:hover {
    background: #fee2e2;
    color: #991b1b;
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
  }
  .days-grid {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(150px, 1fr));
    gap: 8px;
  }
  .day-toggle-btn {
    padding: 8px 12px;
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
  .period-list {
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  .period-row {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    padding: 10px 12px;
    border: 1px solid #e2e8f0;
    border-radius: 8px;
    background: #f8fafc;
  }
  .period-row.break-row {
    background: #fffbeb;
    border-color: #fde68a;
  }
  .badge-teaching {
    background: #dbeafe;
    color: #1e40af;
    font-size: 11px;
    font-weight: 700;
    padding: 2px 8px;
    border-radius: 999px;
  }
  .badge-break {
    background: #fef3c7;
    color: #92400e;
    font-size: 11px;
    font-weight: 700;
    padding: 2px 8px;
    border-radius: 999px;
  }
  .field-input, .field-select {
    padding: 6px 10px;
    border: 1px solid #cbd5e1;
    border-radius: 6px;
    font-size: 13px;
    background: #ffffff;
    color: #0f172a;
  }
  .confirm-reset-box {
    border: 1px solid #fca5a5;
    background: #fef2f2;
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
    background: #fffbeb;
    border: 1px solid #fde68a;
    color: #92400e;
    font-size: 12px;
    font-weight: 600;
  }
  .alert-error {
    margin-bottom: 14px;
    padding: 10px 14px;
    border-radius: 8px;
    background: #fef2f2;
    border: 1px solid #fca5a5;
    color: #991b1b;
    font-size: 13px;
    font-weight: 600;
  }
  .alert-info {
    margin-bottom: 14px;
    padding: 10px 14px;
    border-radius: 8px;
    background: #f0fdf4;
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
    gap: 10px;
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

function getSlotDayAndPeriod(
  slot: TimetableSlot,
  workingDays: WorkingDay[],
  periods: PeriodDefinition[],
): { day: WorkingDay | undefined; periodIndex: number } {
  const rec = slot as unknown as Record<string, unknown>;
  let periodIndex = typeof rec.periodIndex === 'number' ? rec.periodIndex : -1;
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
  if (typeof rec.day === 'string') {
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
    },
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

export default function App(): React.ReactElement {
  const [institution, setInstitution] = useState<Institution>(() => createBlankInstitution());
  const [lockedSlots, setLockedSlots] = useState<TimetableSlot[]>([]);
  const [statusMessage, setStatusMessage] = useState<string>('');
  const [validationError, setValidationError] = useState<string>('');
  const [shakeValidation, setShakeValidation] = useState<boolean>(false);
  const [confirmResetOpen, setConfirmResetOpen] = useState<boolean>(false);

  const [draft, setDraft] = useState<Institution>(() => cloneInstitution(institution));
  const [isDirty, setIsDirty] = useState<boolean>(false);

  const [listTab, setListTab] = useState<ListTab>('classes');
  const [actionTab, setActionTab] = useState<ActionTab>('classes');
  const [actionMode, setActionMode] = useState<ActionMode>('add');
  const [advancedTab, setAdvancedTab] = useState<AdvancedTab>('concessions');

  const [selectedTeacherId, setSelectedTeacherId] = useState<string>('');
  const [classNameInput, setClassNameInput] = useState<string>('');
  const [teacherNameInput, setTeacherNameInput] = useState<string>('');
  const [teacherCodeInput, setTeacherCodeInput] = useState<string>('');
  const [subjectNameInput, setSubjectNameInput] = useState<string>('');
  const [subjectCodeInput, setSubjectCodeInput] = useState<string>('');
  const [subjectPeriodsInput, setSubjectPeriodsInput] = useState<string>('');

  const [newPeriodLabel, setNewPeriodLabel] = useState<string>('');
  const [newPeriodStart, setNewPeriodStart] = useState<string>('09:00');
  const [newPeriodEnd, setNewPeriodEnd] = useState<string>('09:45');
  const [newPeriodKind, setNewPeriodKind] = useState<PeriodKind>('teaching');

  const solver = useTimetableSolver();
  const shakeTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (shakeTimerRef.current !== null) {
        window.clearTimeout(shakeTimerRef.current);
      }
    };
  }, []);

  const triggerShake = useCallback((msg: string): void => {
    setValidationError(msg);
    setShakeValidation(false);
    window.requestAnimationFrame(() => {
      setShakeValidation(true);
      if (shakeTimerRef.current !== null) window.clearTimeout(shakeTimerRef.current);
      shakeTimerRef.current = window.setTimeout(() => {
        setShakeValidation(false);
      }, 420);
    });
  }, []);

  const teachingPeriodsCount = useMemo(
    () => institution.config.periods.filter((p) => p.kind === 'teaching').length,
    [institution.config.periods],
  );

  const discardUnsavedIfAny = useCallback(
    (note?: string): void => {
      if (isDirty) {
        setDraft(cloneInstitution(institution));
        setIsDirty(false);
        if (note) setStatusMessage(note);
      }
    },
    [institution, isDirty],
  );

  const syncDraft = useCallback((next: Institution): void => {
    setDraft(cloneInstitution(next));
    setIsDirty(false);
  }, []);

  const getSubjectPeriodsPerWeek = (inst: Institution, subjectId: string): number => {
    const found = inst.allocations.find((a) => a.subjectId === subjectId);
    return clampPeriods(found?.periodsPerWeek, DEFAULT_SUBJECT_PERIODS);
  };

  const handleGenerate = (): void => {
    setValidationError('');
    if (institution.config.periods.length === 0 || teachingPeriodsCount === 0) {
      triggerShake('Add at least one teaching period in Actions -> Periods and click Save before generating.');
      return;
    }
    if (institution.classes.length === 0) {
      triggerShake('Add at least one class before generating a timetable.');
      return;
    }
    if (institution.teachers.length === 0) {
      triggerShake('Add at least one teacher before generating a timetable.');
      return;
    }
    if (institution.subjects.length === 0) {
      triggerShake('Add at least one subject before generating a timetable.');
      return;
    }
    setConfirmResetOpen(false);
    discardUnsavedIfAny('Unsaved changes discarded before generating.');
    solver.start({ institution, lockedSlots });
  };

  const handleSaveDraft = (): void => {
    const pCount = draft.config.periods.length;
    const dCount = draft.config.workingDays.length;
    const normalized: Institution = {
      ...cloneInstitution(draft),
      config: {
        ...draft.config,
        periods: reindexPeriods(draft.config.periods),
        halfDayStartPeriod: Math.min(draft.config.halfDayStartPeriod ?? 0, pCount),
      },
      teachers: draft.teachers.map((t) => ({
        ...t,
        availability: resizeAvailability(t.availability, dCount, pCount),
      })),
    };
    setInstitution(normalized);
    syncDraft(normalized);
    setValidationError('');
    setStatusMessage('Changes saved.');
  };

  const handleConfirmReset = (): void => {
    const fresh = createBlankInstitution();
    setInstitution(fresh);
    setLockedSlots([]);
    syncDraft(fresh);
    setSelectedTeacherId('');
    setClassNameInput('');
    setTeacherNameInput('');
    setTeacherCodeInput('');
    setSubjectNameInput('');
    setSubjectCodeInput('');
    setSubjectPeriodsInput('');
    setNewPeriodLabel('');
    setValidationError('');
    setConfirmResetOpen(false);
    solver.reset();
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
      const matchedTeacher =
        teachers.find((t) => t.subjectIds.includes(sub.id)) ??
        teachers[(idx + classIndex) % teachers.length];
      if (!matchedTeacher) return [];
      const existingPeriods = existingAllocations.find((a) => a.subjectId === sub.id)?.periodsPerWeek;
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

  const upsertSubjectAllocation = (
    allocations: LessonAllocation[],
    subjectId: string,
    periodsPerWeek: number,
    classes: ClassGroup[],
    teachers: Teacher[],
  ): LessonAllocation[] => {
    const clamped = clampPeriods(periodsPerWeek, DEFAULT_SUBJECT_PERIODS);
    if (allocations.some((a) => a.subjectId === subjectId)) {
      return allocations.map((a) =>
        a.subjectId === subjectId ? { ...a, periodsPerWeek: clamped } : a,
      );
    }
    const firstTeacher = teachers[0]?.id;
    const firstClass = classes[0]?.id;
    if (!firstTeacher || !firstClass) return allocations;
    return [
      ...allocations,
      {
        id: `alloc_sub_${subjectId}_${Date.now()}`,
        subjectId,
        teacherIds: [firstTeacher],
        target: { classIds: [firstClass], subBatchIds: [] },
        periodsPerWeek: clamped,
        blockSize: toBlockSize(1),
      },
    ];
  };

  const handleAddClass = (e: React.FormEvent): void => {
    e.preventDefault();
    const trimmed = classNameInput.trim();
    if (!trimmed) {
      triggerShake('Please enter a class name.');
      return;
    }
    const id = `cls_${Date.now()}`;
    const defaultRoomId = draft.rooms.find((r) => r.type === 'classroom')?.id;
    setDraft((prev) => {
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
    });
    setClassNameInput('');
    setIsDirty(true);
    setStatusMessage(`Added class "${trimmed}" (click Save to keep).`);
  };

  const handleImportClasses = async (e: React.ChangeEvent<HTMLInputElement>): Promise<void> => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    const rows = parseSpreadsheetRows(await file.arrayBuffer());
    const names = rows
      .map((r) => r.name || r.class || r.classname || r['class name'] || '')
      .map((s) => s.trim())
      .filter(Boolean);
    if (!names.length) {
      triggerShake('No valid class names found in file.');
      return;
    }
    const defaultRoomId = draft.rooms.find((r) => r.type === 'classroom')?.id;
    setDraft((prev) => {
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
    });
    setIsDirty(true);
    setStatusMessage(`Imported ${names.length} classes from ${file.name} (click Save to keep).`);
  };

  const handleAddTeacher = (e: React.FormEvent): void => {
    e.preventDefault();
    const trimmed = teacherNameInput.trim();
    if (!trimmed) {
      triggerShake('Please enter a teacher name.');
      return;
    }
    const code = (teacherCodeInput.trim() || trimmed.slice(0, 3)).toUpperCase();
    const teacher: Teacher = {
      id: `tch_${Date.now()}`,
      name: trimmed,
      code,
      subjectIds: [],
      maxPeriodsPerDay: 6,
      maxPeriodsPerWeek: 30,
      maxConsecutivePeriods: 3,
      availability: makeAvailability(draft.config.workingDays.length, draft.config.periods.length, true),
    };
    setDraft((prev) => ({ ...prev, teachers: [...prev.teachers, teacher] }));
    setSelectedTeacherId(teacher.id);
    setTeacherNameInput('');
    setTeacherCodeInput('');
    setIsDirty(true);
    setStatusMessage(`Added teacher "${trimmed}" (click Save to keep).`);
  };

  const handleImportTeachers = async (e: React.ChangeEvent<HTMLInputElement>): Promise<void> => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    const rows = parseSpreadsheetRows(await file.arrayBuffer());
    const added: Teacher[] = rows
      .map((r, idx) => {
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
          maxConsecutivePeriods: 3,
          availability: makeAvailability(draft.config.workingDays.length, draft.config.periods.length, true),
        };
      })
      .filter((t): t is Teacher => t !== null);
    if (!added.length) {
      triggerShake('No valid teacher names found in file.');
      return;
    }
    setDraft((prev) => ({ ...prev, teachers: [...prev.teachers, ...added] }));
    setSelectedTeacherId((prev) => prev || added[0].id);
    setIsDirty(true);
    setStatusMessage(`Imported ${added.length} teachers from ${file.name} (click Save to keep).`);
  };

  const handleAddSubject = (e: React.FormEvent): void => {
    e.preventDefault();
    const trimmed = subjectNameInput.trim();
    if (!trimmed) {
      triggerShake('Please enter a subject name.');
      return;
    }
    const code = (subjectCodeInput.trim() || trimmed.slice(0, 3)).toUpperCase();
    const periodsVal = clampPeriods(subjectPeriodsInput, DEFAULT_SUBJECT_PERIODS);
    const subId = `sub_${Date.now()}`;
    setDraft((prev) => ({
      ...prev,
      subjects: [...prev.subjects, buildSubjectRecord(subId, trimmed, code, prev.subjects)],
      allocations: upsertSubjectAllocation(
        prev.allocations,
        subId,
        periodsVal,
        prev.classes,
        prev.teachers,
      ),
    }));
    setSubjectNameInput('');
    setSubjectCodeInput('');
    setSubjectPeriodsInput('');
    setIsDirty(true);
    setStatusMessage(`Added subject "${trimmed}" (${code}) with ${periodsVal} periods/wk (click Save to keep).`);
  };

  const handleImportSubjects = async (e: React.ChangeEvent<HTMLInputElement>): Promise<void> => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    const rows = parseSpreadsheetRows(await file.arrayBuffer());
    const added: Subject[] = [];
    const periodMap = new Map<string, number>();
    rows.forEach((r, idx) => {
      const name = (r.name || r.subject || r.subjectname || r['subject name'] || '').trim();
      if (!name) return;
      const code = (r.code || name.slice(0, 3)).trim().toUpperCase();
      const rawPeriods =
        r.periods || r.periodsperweek || r.periods_per_week || r['max periods'] || r.maxweek || '';
      const id = `sub_${Date.now()}_${idx}`;
      added.push(buildSubjectRecord(id, name, code, draft.subjects));
      periodMap.set(id, clampPeriods(rawPeriods, DEFAULT_SUBJECT_PERIODS));
    });
    if (!added.length) {
      triggerShake('No valid subjects found in file.');
      return;
    }
    setDraft((prev) => {
      let nextAllocs = [...prev.allocations];
      for (const s of added) {
        nextAllocs = upsertSubjectAllocation(
          nextAllocs,
          s.id,
          periodMap.get(s.id) ?? DEFAULT_SUBJECT_PERIODS,
          prev.classes,
          prev.teachers,
        );
      }
      return {
        ...prev,
        subjects: [...prev.subjects, ...added],
        allocations: nextAllocs,
      };
    });
    setIsDirty(true);
    setStatusMessage(`Imported ${added.length} subjects from ${file.name} (click Save to keep).`);
  };

  const handleAddPeriod = (e: React.FormEvent): void => {
    e.preventDefault();
    const fallbackLabel =
      newPeriodKind === 'break'
        ? 'Break'
        : `P${draft.config.periods.filter((p) => p.kind === 'teaching').length + 1}`;
    const label = newPeriodLabel.trim() || fallbackLabel;
    const nextPeriod: PeriodDefinition = {
      index: draft.config.periods.length,
      label,
      startTime: newPeriodStart || '09:00',
      endTime: newPeriodEnd || '09:45',
      kind: newPeriodKind,
    };
    setDraft((prev) => {
      const updated = reindexPeriods([...prev.config.periods, nextPeriod]);
      return {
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
      };
    });
    setNewPeriodLabel('');
    setIsDirty(true);
    setStatusMessage(`Added "${label}" (${newPeriodKind}) — click Save to keep.`);
  };

  const handleRemovePeriod = (indexToRemove: number): void => {
    const target = draft.config.periods[indexToRemove];
    if (!target) return;
    const remainingTeaching = draft.config.periods.filter(
      (p, idx) => idx !== indexToRemove && p.kind === 'teaching',
    ).length;
    if (target.kind === 'teaching' && remainingTeaching === 0 && draft.config.periods.length > 1) {
      triggerShake('At least one teaching period must remain when periods are present.');
      return;
    }
    setDraft((prev) => {
      const updated = reindexPeriods(prev.config.periods.filter((_, idx) => idx !== indexToRemove));
      return {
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
      };
    });
    setIsDirty(true);
    setStatusMessage(`Removed "${target.label}" (click Save to keep).`);
  };

  const handleToggleDay = (day: WorkingDay): void => {
    setDraft((prev) => {
      const exists = prev.config.workingDays.includes(day);
      if (exists && prev.config.workingDays.length <= 1) {
        triggerShake('At least one working day must remain active.');
        return prev;
      }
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
    });
    setIsDirty(true);
  };

  const activeTeacher = useMemo(
    () => draft.teachers.find((t) => t.id === selectedTeacherId) ?? draft.teachers[0] ?? null,
    [draft.teachers, selectedTeacherId],
  );

  const slotsByDayPeriod = useMemo(() => {
    const map = new Map<string, TimetableSlot[]>();
    for (const slot of solver.result?.slots ?? []) {
      const { day, periodIndex } = getSlotDayAndPeriod(
        slot,
        institution.config.workingDays,
        institution.config.periods,
      );
      if (!day || periodIndex < 0) continue;
      const key = `${day}:${periodIndex}`;
      const arr = map.get(key) ?? [];
      arr.push(slot);
      map.set(key, arr);
    }
    return map;
  }, [solver.result, institution.config.workingDays, institution.config.periods]);

  const constraintEntries = useMemo(
    () =>
      Object.entries(draft.constraints as unknown as Record<string, unknown>).filter(
        ([, v]) => typeof v === 'boolean',
      ) as [string, boolean][],
    [draft.constraints],
  );

  return (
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
              <button type="button" onClick={solver.cancel} className="btn-remove-item">
                Stop
              </button>
            ) : (
              <button type="button" onClick={handleGenerate} className="btn-tab active">
                Generate
              </button>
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
          {validationError}
        </div>
      )}

      {statusMessage && !validationError && (
        <div className="alert-info">{statusMessage}</div>
      )}

      <section className="generator-section">
        <div className="section-header-bar">
          <h2 className="section-heading">List / Details</h2>
          <div className="tab-row">
            {(
              [
                { id: 'classes', label: 'Classes' },
                { id: 'teachers', label: 'Teachers' },
                { id: 'subjects', label: 'Sub' },
                { id: 'days', label: 'Days' },
                { id: 'periods', label: 'Periods' },
              ] as const
            ).map((t) => (
              <button
                key={t.id}
                type="button"
                onClick={() => {
                  discardUnsavedIfAny('Unsaved changes discarded because you switched tabs.');
                  setListTab(t.id);
                }}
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
              institution.subjects.map((s) => (
                <div key={s.id} className="item-card">
                  <div>
                    <strong>
                      {s.name} ({s.code})
                    </strong>
                    <div style={{ fontSize: 11, color: '#475569' }}>
                      {getSubjectPeriodsPerWeek(institution, s.id)} periods/wk
                    </div>
                  </div>
                </div>
              ))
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

        {listTab === 'periods' && (
          <div className="period-list">
            {institution.config.periods.length === 0 ? (
              <div style={{ fontSize: 13, color: '#64748b' }}>No periods added yet.</div>
            ) : (
              institution.config.periods.map((p) => (
                <div
                  key={`${p.index}_${p.label}`}
                  className={`period-row ${p.kind === 'break' ? 'break-row' : ''}`}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                    <strong>{p.label}</strong>
                    <span
                      className={p.kind === 'break' ? 'badge-break' : 'badge-teaching'}
                    >
                      {p.kind === 'break' ? 'Break' : 'Teaching'}
                    </span>
                  </div>
                  <span style={{ fontSize: 13, color: '#334155' }}>
                    {p.startTime} - {p.endTime}
                  </span>
                </div>
              ))
            )}
          </div>
        )}
      </section>

      <section className="generator-section">
        <div className="section-header-bar">
          <h2 className="section-heading">Actions</h2>
          <div className="tab-row">
            {(
              [
                { id: 'classes', label: 'Classes' },
                { id: 'teachers', label: 'Teachers' },
                { id: 'subjects', label: 'Subjects' },
                { id: 'days', label: 'Days' },
                { id: 'periods', label: 'Periods' },
              ] as const
            ).map((t) => (
              <button
                key={t.id}
                type="button"
                onClick={() => {
                  discardUnsavedIfAny('Unsaved changes discarded because you switched tabs.');
                  setActionTab(t.id);
                }}
                className={`btn-tab ${actionTab === t.id ? 'active' : ''}`}
              >
                {t.label}
              </button>
            ))}
            <button
              type="button"
              onClick={handleSaveDraft}
              className="btn-mode active-add"
            >
              Save
            </button>
          </div>
        </div>

        {isDirty && (
          <div className="unsaved-note">
            Unsaved changes in Actions — click Save to keep them, or switching tabs without saving will discard them.
          </div>
        )}

        {actionTab !== 'days' && actionTab !== 'periods' && (
          <div className="mode-bar">
            <button
              type="button"
              onClick={() => setActionMode('add')}
              className={`btn-mode ${actionMode === 'add' ? 'active-add' : ''}`}
            >
              Add / Upload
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
          <form onSubmit={handleAddClass} className="tab-row">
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
          <div className="card-grid">
            {draft.classes.length === 0 ? (
              <div style={{ fontSize: 13, color: '#64748b' }}>No classes to edit.</div>
            ) : (
              draft.classes.map((c) => (
                <div key={c.id} className="item-card">
                  <input
                    type="text"
                    value={c.name}
                    onChange={(e) => {
                      const val = e.target.value;
                      setDraft((prev) => ({
                        ...prev,
                        classes: prev.classes.map((item) =>
                          item.id === c.id ? { ...item, name: val } : item,
                        ),
                      }));
                      setIsDirty(true);
                    }}
                    className="field-input"
                    style={{ width: '100%' }}
                  />
                </div>
              ))
            )}
          </div>
        )}

        {actionTab === 'classes' && actionMode === 'remove' && (
          <div className="card-grid">
            {draft.classes.length === 0 ? (
              <div style={{ fontSize: 13, color: '#64748b' }}>No classes to remove.</div>
            ) : (
              draft.classes.map((c) => (
                <div key={c.id} className="item-card">
                  <strong>{c.name}</strong>
                  <button
                    type="button"
                    onClick={() => {
                      setDraft((prev) => ({
                        ...prev,
                        classes: prev.classes.filter((item) => item.id !== c.id),
                        allocations: prev.allocations.filter(
                          (a) => !a.target.classIds.includes(c.id),
                        ),
                      }));
                      setIsDirty(true);
                    }}
                    className="btn-remove-item"
                  >
                    Remove
                  </button>
                </div>
              ))
            )}
          </div>
        )}

        {actionTab === 'teachers' && actionMode === 'add' && (
          <form onSubmit={handleAddTeacher} className="tab-row">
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
          <div>
            {draft.teachers.length === 0 ? (
              <div style={{ fontSize: 13, color: '#64748b' }}>No teachers to edit.</div>
            ) : (
              <>
                <div className="mode-bar">
                  <select
                    value={activeTeacher?.id ?? ''}
                    onChange={(e) => setSelectedTeacherId(e.target.value)}
                    className="field-select"
                  >
                    {draft.teachers.map((t) => (
                      <option key={t.id} value={t.id}>
                        {t.name} ({t.code})
                      </option>
                    ))}
                  </select>
                </div>
                {activeTeacher && (
                  <div className="tab-row">
                    <input
                      type="text"
                      value={activeTeacher.name}
                      onChange={(e) => {
                        const val = e.target.value;
                        setDraft((prev) => ({
                          ...prev,
                          teachers: prev.teachers.map((t) =>
                            t.id === activeTeacher.id ? { ...t, name: val } : t,
                          ),
                        }));
                        setIsDirty(true);
                      }}
                      className="field-input"
                    />
                    <input
                      type="text"
                      value={activeTeacher.code}
                      onChange={(e) => {
                        const val = e.target.value.toUpperCase();
                        setDraft((prev) => ({
                          ...prev,
                          teachers: prev.teachers.map((t) =>
                            t.id === activeTeacher.id ? { ...t, code: val } : t,
                          ),
                        }));
                        setIsDirty(true);
                      }}
                      className="field-input"
                      style={{ width: 90 }}
                    />
                  </div>
                )}
              </>
            )}
          </div>
        )}

        {actionTab === 'teachers' && actionMode === 'remove' && (
          <div className="card-grid">
            {draft.teachers.length === 0 ? (
              <div style={{ fontSize: 13, color: '#64748b' }}>No teachers to remove.</div>
            ) : (
              draft.teachers.map((t) => (
                <div key={t.id} className="item-card">
                  <strong>
                    {t.name} ({t.code})
                  </strong>
                  <button
                    type="button"
                    onClick={() => {
                      setDraft((prev) => ({
                        ...prev,
                        teachers: prev.teachers.filter((item) => item.id !== t.id),
                        allocations: prev.allocations.map((a) => ({
                          ...a,
                          teacherIds: a.teacherIds.filter((tid) => tid !== t.id),
                        })),
                      }));
                      setIsDirty(true);
                    }}
                    className="btn-remove-item"
                  >
                    Remove
                  </button>
                </div>
              ))
            )}
          </div>
        )}

        {actionTab === 'subjects' && actionMode === 'add' && (
          <form onSubmit={handleAddSubject} className="tab-row">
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
          <div className="card-grid">
            {draft.subjects.length === 0 ? (
              <div style={{ fontSize: 13, color: '#64748b' }}>No subjects to edit.</div>
            ) : (
              draft.subjects.map((s) => (
                <div key={s.id} className="item-card" style={{ flexDirection: 'column', alignItems: 'stretch' }}>
                  <input
                    type="text"
                    value={s.name}
                    onChange={(e) => {
                      const val = e.target.value;
                      setDraft((prev) => ({
                        ...prev,
                        subjects: prev.subjects.map((item) =>
                          item.id === s.id ? { ...item, name: val } : item,
                        ),
                      }));
                      setIsDirty(true);
                    }}
                    className="field-input"
                  />
                  <div className="tab-row">
                    <input
                      type="text"
                      value={s.code}
                      onChange={(e) => {
                        const val = e.target.value.toUpperCase();
                        setDraft((prev) => ({
                          ...prev,
                          subjects: prev.subjects.map((item) =>
                            item.id === s.id ? { ...item, code: val } : item,
                          ),
                        }));
                        setIsDirty(true);
                      }}
                      className="field-input"
                      style={{ width: 80 }}
                    />
                    <input
                      type="number"
                      min={1}
                      max={40}
                      value={getSubjectPeriodsPerWeek(draft, s.id)}
                      onChange={(e) => {
                        const pVal = clampPeriods(e.target.value, DEFAULT_SUBJECT_PERIODS);
                        setDraft((prev) => ({
                          ...prev,
                          allocations: upsertSubjectAllocation(
                            prev.allocations,
                            s.id,
                            pVal,
                            prev.classes,
                            prev.teachers,
                          ),
                        }));
                        setIsDirty(true);
                      }}
                      className="field-input"
                      style={{ width: 80 }}
                    />
                  </div>
                </div>
              ))
            )}
          </div>
        )}

        {actionTab === 'subjects' && actionMode === 'remove' && (
          <div className="card-grid">
            {draft.subjects.length === 0 ? (
              <div style={{ fontSize: 13, color: '#64748b' }}>No subjects to remove.</div>
            ) : (
              draft.subjects.map((s) => (
                <div key={s.id} className="item-card">
                  <strong>
                    {s.name} ({s.code})
                  </strong>
                  <button
                    type="button"
                    onClick={() => {
                      setDraft((prev) => ({
                        ...prev,
                        subjects: prev.subjects.filter((item) => item.id !== s.id),
                        allocations: prev.allocations.filter((a) => a.subjectId !== s.id),
                        teachers: prev.teachers.map((t) => ({
                          ...t,
                          subjectIds: t.subjectIds.filter((sid) => sid !== s.id),
                        })),
                      }));
                      setIsDirty(true);
                    }}
                    className="btn-remove-item"
                  >
                    Remove
                  </button>
                </div>
              ))
            )}
          </div>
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

        {actionTab === 'periods' && (
          <div>
            <form onSubmit={handleAddPeriod} className="tab-row" style={{ marginBottom: 14 }}>
              <select
                value={newPeriodKind}
                onChange={(e) => setNewPeriodKind(e.target.value as PeriodKind)}
                className="field-select"
              >
                <option value="teaching">Teaching Period</option>
                <option value="break">Break</option>
              </select>
              <input
                type="text"
                value={newPeriodLabel}
                onChange={(e) => setNewPeriodLabel(e.target.value)}
                placeholder={newPeriodKind === 'break' ? 'Break label' : 'Period label'}
                className="field-input"
              />
              <input
                type="time"
                value={newPeriodStart}
                onChange={(e) => setNewPeriodStart(e.target.value)}
                className="field-input"
              />
              <input
                type="time"
                value={newPeriodEnd}
                onChange={(e) => setNewPeriodEnd(e.target.value)}
                className="field-input"
              />
              <button type="submit" className="btn-mode active-add">
                Add
              </button>
            </form>

            <div className="period-list">
              {draft.config.periods.length === 0 ? (
                <div style={{ fontSize: 13, color: '#64748b' }}>No periods added yet.</div>
              ) : (
                draft.config.periods.map((p, idx) => (
                  <div
                    key={`${idx}_${p.label}`}
                    className={`period-row ${p.kind === 'break' ? 'break-row' : ''}`}
                  >
                    <div className="tab-row">
                      <input
                        type="text"
                        value={p.label}
                        onChange={(e) => {
                          const val = e.target.value;
                          setDraft((prev) => ({
                            ...prev,
                            config: {
                              ...prev.config,
                              periods: prev.config.periods.map((item, i) =>
                                i === idx ? { ...item, label: val } : item,
                              ),
                            },
                          }));
                          setIsDirty(true);
                        }}
                        className="field-input"
                        style={{ width: 130 }}
                      />
                      <select
                        value={p.kind}
                        onChange={(e) => {
                          const kindVal = e.target.value as PeriodKind;
                          setDraft((prev) => ({
                            ...prev,
                            config: {
                              ...prev.config,
                              periods: prev.config.periods.map((item, i) =>
                                i === idx ? { ...item, kind: kindVal } : item,
                              ),
                            },
                          }));
                          setIsDirty(true);
                        }}
                        className="field-select"
                      >
                        <option value="teaching">Teaching</option>
                        <option value="break">Break</option>
                      </select>
                      <input
                        type="time"
                        value={p.startTime}
                        onChange={(e) => {
                          const val = e.target.value;
                          setDraft((prev) => ({
                            ...prev,
                            config: {
                              ...prev.config,
                              periods: prev.config.periods.map((item, i) =>
                                i === idx ? { ...item, startTime: val } : item,
                              ),
                            },
                          }));
                          setIsDirty(true);
                        }}
                        className="field-input"
                      />
                      <input
                        type="time"
                        value={p.endTime}
                        onChange={(e) => {
                          const val = e.target.value;
                          setDraft((prev) => ({
                            ...prev,
                            config: {
                              ...prev.config,
                              periods: prev.config.periods.map((item, i) =>
                                i === idx ? { ...item, endTime: val } : item,
                              ),
                            },
                          }));
                          setIsDirty(true);
                        }}
                        className="field-input"
                      />
                    </div>
                    <button
                      type="button"
                      onClick={() => handleRemovePeriod(idx)}
                      className="btn-remove-item"
                    >
                      Remove
                    </button>
                  </div>
                ))
              )}
            </div>
          </div>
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
              onClick={() => setAdvancedTab('constraints')}
              className={`btn-tab ${advancedTab === 'constraints' ? 'active' : ''}`}
            >
              Constraints
            </button>
            <button
              type="button"
              onClick={handleSaveDraft}
              className="btn-mode active-add"
            >
              Save
            </button>
          </div>
        </div>

        {advancedTab === 'concessions' && (
          <div className="adv-grid">
            {draft.teachers.length === 0 ? (
              <div style={{ fontSize: 13, color: '#64748b' }}>No teachers added yet.</div>
            ) : (
              draft.teachers.map((t) => (
                <div key={t.id} className="adv-card">
                  <strong>
                    {t.name} ({t.code})
                  </strong>
                  <label style={{ fontSize: 12, display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <span>Max / Day</span>
                    <input
                      type="number"
                      min={0}
                      max={20}
                      value={t.maxPeriodsPerDay}
                      onChange={(e) => {
                        const val = clampLimit(e.target.value, 0, 20, 6);
                        setDraft((prev) => ({
                          ...prev,
                          teachers: prev.teachers.map((item) =>
                            item.id === t.id ? { ...item, maxPeriodsPerDay: val } : item,
                          ),
                        }));
                        setIsDirty(true);
                      }}
                      className="field-input"
                      style={{ width: 72 }}
                    />
                  </label>
                  <label style={{ fontSize: 12, display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <span>Max / Week</span>
                    <input
                      type="number"
                      min={0}
                      max={80}
                      value={t.maxPeriodsPerWeek}
                      onChange={(e) => {
                        const val = clampLimit(e.target.value, 0, 80, 30);
                        setDraft((prev) => ({
                          ...prev,
                          teachers: prev.teachers.map((item) =>
                            item.id === t.id ? { ...item, maxPeriodsPerWeek: val } : item,
                          ),
                        }));
                        setIsDirty(true);
                      }}
                      className="field-input"
                      style={{ width: 72 }}
                    />
                  </label>
                  <label style={{ fontSize: 12, display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <span>Max Consecutive</span>
                    <input
                      type="number"
                      min={1}
                      max={10}
                      value={t.maxConsecutivePeriods}
                      onChange={(e) => {
                        const val = clampLimit(e.target.value, 1, 10, 3);
                        setDraft((prev) => ({
                          ...prev,
                          teachers: prev.teachers.map((item) =>
                            item.id === t.id ? { ...item, maxConsecutivePeriods: val } : item,
                          ),
                        }));
                        setIsDirty(true);
                      }}
                      className="field-input"
                      style={{ width: 72 }}
                    />
                  </label>
                </div>
              ))
            )}
          </div>
        )}

        {advancedTab === 'blocking' && (
          <div className="adv-grid">
            {draft.allocations.length === 0 ? (
              <div style={{ fontSize: 13, color: '#64748b' }}>No lesson allocations added yet.</div>
            ) : (
              draft.allocations.map((alloc) => {
                const sub = draft.subjects.find((s) => s.id === alloc.subjectId);
                return (
                  <div key={alloc.id} className="adv-card">
                    <strong>{sub?.name ?? alloc.subjectId}</strong>
                    <label style={{ fontSize: 12, display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                      <span>Block Size</span>
                      <select
                        value={String(alloc.blockSize ?? 1)}
                        onChange={(e) => {
                          const val = toBlockSize(e.target.value);
                          setDraft((prev) => ({
                            ...prev,
                            allocations: prev.allocations.map((item) =>
                              item.id === alloc.id ? { ...item, blockSize: val } : item,
                            ),
                          }));
                          setIsDirty(true);
                        }}
                        className="field-select"
                        style={{ width: 84 }}
                      >
                        <option value="1">1</option>
                        <option value="2">2</option>
                        <option value="3">3</option>
                      </select>
                    </label>
                  </div>
                );
              })
            )}
          </div>
        )}

        {advancedTab === 'constraints' && (
          <div className="adv-grid">
            {constraintEntries.map(([key, enabled]) => (
              <button
                key={key}
                type="button"
                onClick={() => {
                  setDraft((prev) => ({
                    ...prev,
                    constraints: {
                      ...prev.constraints,
                      [key]: !enabled,
                    },
                  }));
                  setIsDirty(true);
                }}
                className={`day-toggle-btn ${enabled ? 'active-day' : 'leave-day'}`}
              >
                <span>{key}</span>
                <span>{enabled ? 'Enabled' : 'Disabled'}</span>
              </button>
            ))}
          </div>
        )}
      </section>

      {solver.result && (
        <section className="generator-section">
          <div className="section-header-bar">
            <h2 className="section-heading">Generated Timetable</h2>
            <span style={{ fontSize: 12, color: '#475569' }}>
              Status: {solver.result.status} · Placed: {solver.result.slots.length}
            </span>
          </div>
          {institution.config.periods.length > 0 && (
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
                  {institution.config.periods.map((period, pIdx) => (
                    <tr key={`${pIdx}_${period.label}`}>
                      <td>
                        <strong>{period.label}</strong>
                        <div style={{ fontSize: 11, color: '#64748b' }}>
                          {period.startTime}-{period.endTime}
                        </div>
                      </td>
                      {institution.config.workingDays.map((day) => {
                        if (period.kind === 'break') {
                          return <td key={day}>{period.label}</td>;
                        }
                        const cellSlots = slotsByDayPeriod.get(`${day}:${pIdx}`) ?? [];
                        return (
                          <td key={day}>
                            {cellSlots.map((slot) => {
                              const sub = institution.subjects.find(
                                (s) => s.id === slot.subjectId,
                              );
                              return (
                                <div key={slot.id} style={{ marginBottom: 2 }}>
                                  {sub?.code ?? slot.subjectId}
                                </div>
                              );
                            })}
                          </td>
                        );
                      })}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}
    </main>
  );
}