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
type AdvancedTab = 'concessions' | 'blocking';

const GENERATOR_STYLES = `
  @keyframes subtleShake {
    0%, 100% { transform: translateX(0); }
    20% { transform: translateX(-6px); }
    40% { transform: translateX(6px); }
    60% { transform: translateX(-4px); }
    80% { transform: translateX(4px); }
  }
  @keyframes ambientBgShift {
    0% {
      background-position: 0% 50%, 0 0, 0 0;
    }
    50% {
      background-position: 100% 50%, 12px 12px, -12px 8px;
    }
    100% {
      background-position: 0% 50%, 0 0, 0 0;
    }
  }
  @keyframes cardEntrance {
    from {
      opacity: 0;
      transform: translateY(8px);
    }
    to {
      opacity: 1;
      transform: translateY(0);
    }
  }
  .shake-alert {
    animation: subtleShake 0.36s ease-in-out;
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
    background: rgba(255, 255, 255, 0.92);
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

  @media (max-width: 640px) {
    .generator-shell {
      padding: 14px 12px 56px;
    }
    .generator-section {
      padding: 14px;
    }
    .action-form {
      flex-direction: column;
      align-items: stretch;
      gap: 10px;
    }
    .action-form .field-input,
    .action-form .field-select,
    .action-form .btn-mode,
    .action-form .btn-tab {
      width: 100% !important;
      min-height: 42px;
    }
    .tab-row .btn-tab,
    .tab-row .btn-mode,
    .tab-row .btn-generate,
    .mode-bar .btn-mode {
      min-height: 40px;
    }
    .card-grid,
    .adv-grid {
      grid-template-columns: 1fr;
    }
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

function normalizeInstitution(raw: Institution): Institution {
  const pCount = raw.config.periods.length;
  const dCount = raw.config.workingDays.length;
  const cloned = structuredClone(raw);
  return {
    ...cloned,
    config: {
      ...cloned.config,
      periods: reindexPeriods(cloned.config.periods),
      halfDayStartPeriod: Math.min(cloned.config.halfDayStartPeriod ?? 0, pCount),
    },
    teachers: cloned.teachers.map((t) => ({
      ...t,
      availability: resizeAvailability(t.availability, dCount, pCount),
    })),
  };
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
  const [hasDraftChanges, setHasDraftChanges] = useState<boolean>(false);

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
  const [subjectClassIdInput, setSubjectClassIdInput] = useState<string>('ALL');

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

  const stageDraft = useCallback((updater: (prev: Institution) => Institution, msg?: string): void => {
    setValidationError('');
    setDraft((prevDraft) => normalizeInstitution(updater(prevDraft)));
    setHasDraftChanges(true);
    if (msg) setStatusMessage(msg);
  }, []);

  const teachingPeriodsCount = useMemo(
    () => institution.config.periods.filter((p) => p.kind === 'teaching').length,
    [institution.config.periods],
  );

  const getSubjectPeriodsPerWeek = (inst: Institution, subjectId: string): number => {
    const found = inst.allocations.find((a) => a.subjectId === subjectId);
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

  const handleGenerate = (): void => {
    setValidationError('');
    if (hasDraftChanges) {
      triggerShake('Click Save before generating to apply draft changes.');
      return;
    }
    if (institution.config.periods.length === 0 || teachingPeriodsCount === 0) {
      triggerShake('Add at least one teaching period in Actions -> Periods and click Save before generating.');
      return;
    }
    if (institution.classes.length === 0) {
      triggerShake('Add at least one class and click Save before generating.');
      return;
    }
    if (institution.teachers.length === 0) {
      triggerShake('Add at least one teacher and click Save before generating.');
      return;
    }
    if (institution.subjects.length === 0) {
      triggerShake('Add at least one subject and click Save before generating.');
      return;
    }
    setConfirmResetOpen(false);
    solver.start({ institution, lockedSlots });
  };

  const handleSaveDraft = (): void => {
    const normalized = normalizeInstitution(draft);
    setInstitution(normalized);
    setDraft(cloneInstitution(normalized));
    setHasDraftChanges(false);
    setValidationError('');
    setStatusMessage('Changes saved.');
  };

  const handleConfirmReset = (): void => {
    const fresh = createBlankInstitution();
    setInstitution(fresh);
    setLockedSlots([]);
    setDraft(cloneInstitution(fresh));
    setHasDraftChanges(false);
    setSelectedTeacherId('');
    setClassNameInput('');
    setTeacherNameInput('');
    setTeacherCodeInput('');
    setSubjectNameInput('');
    setSubjectCodeInput('');
    setSubjectPeriodsInput('');
    setSubjectClassIdInput('ALL');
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

  const buildAllocationsForSubject = (
    subjectId: string,
    periodsPerWeek: number,
    classes: ClassGroup[],
    teachers: Teacher[],
    selectedClassScope: string,
    subjectIndex = 0,
  ): LessonAllocation[] => {
    const clamped = clampPeriods(periodsPerWeek, DEFAULT_SUBJECT_PERIODS);
    const targetClasses =
      selectedClassScope && selectedClassScope !== 'ALL'
        ? classes.filter((c) => c.id === selectedClassScope)
        : classes;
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
    selectedClassScope = 'ALL',
    subjectIndex = 0,
  ): LessonAllocation[] => {
    const clamped = clampPeriods(periodsPerWeek, DEFAULT_SUBJECT_PERIODS);
    const existingForSub = allocations.filter((a) => a.subjectId === subjectId);
    if (existingForSub.length > 0) {
      const desiredClassIds =
        selectedClassScope && selectedClassScope !== 'ALL'
          ? [selectedClassScope]
          : classes.map((c) => c.id);

      const updatedExisting = allocations.map((a) =>
        a.subjectId === subjectId ? { ...a, periodsPerWeek: clamped } : a,
      );

      if (desiredClassIds.length === 0) return updatedExisting;

      const presentClassIds = new Set(
        existingForSub.flatMap((a) => a.target.classIds),
      );
      const missingClassIds = desiredClassIds.filter((cid) => !presentClassIds.has(cid));
      if (missingClassIds.length === 0) return updatedExisting;

      const fallbackTeacherId =
        existingForSub[0].teacherIds[0] ??
        teachers[subjectIndex % Math.max(1, teachers.length)]?.id ??
        'tch_default';

      const extraAllocs: LessonAllocation[] = missingClassIds.map((cid, idx) => ({
        id: `alloc_sub_${subjectId}_${cid}_${Date.now()}_${idx}`,
        subjectId,
        teacherIds: [fallbackTeacherId],
        target: { classIds: [cid], subBatchIds: [] },
        periodsPerWeek: clamped,
        blockSize: toBlockSize(1),
      }));

      return [...updatedExisting, ...extraAllocs];
    }

    const created = buildAllocationsForSubject(
      subjectId,
      clamped,
      classes,
      teachers,
      selectedClassScope,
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
      .map((r) => r.name || r.class || r.classname || r['class name'] || '')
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
      const teacher: Teacher = {
        id,
        name: trimmed,
        code,
        subjectIds: [],
        maxPeriodsPerDay: 6,
        maxPeriodsPerWeek: 30,
        maxConsecutivePeriods: 3,
        availability: makeAvailability(prev.config.workingDays.length, prev.config.periods.length, true),
      };
      return { ...prev, teachers: [...prev.teachers, teacher] };
    }, `Added "${trimmed}" to draft — click Save.`);
    setSelectedTeacherId(id);
    setTeacherNameInput('');
    setTeacherCodeInput('');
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
    const chosenClassScope = subjectClassIdInput;
    stageDraft(
      (prev, ) => ({
        ...prev,
        subjects: [...prev.subjects, buildSubjectRecord(subId, trimmed, code, prev.subjects)],
        allocations: upsertSubjectAllocation(
          prev.allocations,
          subId,
          periodsVal,
          prev.classes,
          prev.teachers,
          chosenClassScope,
          prev.subjects.length,
        ),
      }),
      `Added "${trimmed}" to draft — click Save.`,
    );
    setSubjectNameInput('');
    setSubjectCodeInput('');
    setSubjectPeriodsInput('');
  };

  const handleImportSubjects = async (e: React.ChangeEvent<HTMLInputElement>): Promise<void> => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    const rows = parseSpreadsheetRows(await file.arrayBuffer());
    const added: Subject[] = [];
    const periodMap = new Map<string, number>();
    const classScopeMap = new Map<string, string>();
    rows.forEach((r, idx) => {
      const name = (r.name || r.subject || r.subjectname || r['subject name'] || '').trim();
      if (!name) return;
      const code = (r.code || name.slice(0, 3)).trim().toUpperCase();
      const rawPeriods =
        r.periods || r.periodsperweek || r.periods_per_week || r['max periods'] || r.maxweek || '';
      const rawClass = (r.class || r.classname || r['class name'] || '').trim().toLowerCase();
      const matchedClass = rawClass
        ? draft.classes.find((c) => c.name.trim().toLowerCase() === rawClass)
        : undefined;
      const id = `sub_${Date.now()}_${idx}`;
      added.push(buildSubjectRecord(id, name, code, draft.subjects));
      periodMap.set(id, clampPeriods(rawPeriods, DEFAULT_SUBJECT_PERIODS));
      classScopeMap.set(id, matchedClass ? matchedClass.id : subjectClassIdInput);
    });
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
          classScopeMap.get(s.id) ?? 'ALL',
          prev.subjects.length + idx,
        );
      });
      return {
        ...prev,
        subjects: [...prev.subjects, ...added],
        allocations: nextAllocs,
      };
    }, `Added ${added.length} subjects to draft — click Save.`);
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
    stageDraft((prev) => {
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
    }, `Added "${label}" to draft — click Save.`);
    setNewPeriodLabel('');
  };

  const handleRemovePeriod = (indexToRemove: number): void => {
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
    stageDraft((prev) => {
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
    }, `Removed "${target.label}" in draft — click Save.`);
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

  const listTabs: { id: ListTab; label: string }[] = [
    { id: 'classes', label: `Classes (${institution.classes.length})` },
    { id: 'teachers', label: `Teachers (${institution.teachers.length})` },
    { id: 'subjects', label: `Subjects (${institution.subjects.length})` },
    { id: 'days', label: `Days (${institution.config.workingDays.length})` },
    { id: 'periods', label: `Periods (${institution.config.periods.length})` },
  ];

  const actionTabs: { id: ActionTab; label: string }[] = [
    { id: 'classes', label: `Classes (${draft.classes.length})` },
    { id: 'teachers', label: `Teachers (${draft.teachers.length})` },
    { id: 'subjects', label: `Subjects (${draft.subjects.length})` },
    { id: 'days', label: 'Days' },
    { id: 'periods', label: 'Periods' },
  ];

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
                <button type="button" onClick={solver.cancel} className="btn-remove-item">
                  Stop
                </button>
              ) : (
                <button type="button" onClick={handleGenerate} className="btn-generate">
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
              <button
                type="button"
                onClick={handleSaveDraft}
                className="btn-mode active-add"
              >
                Save
              </button>
            </div>
          </div>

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
                        stageDraft((prev) => ({
                          ...prev,
                          classes: prev.classes.map((item) =>
                            item.id === c.id ? { ...item, name: val } : item,
                          ),
                        }));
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
                      onClick={() =>
                        stageDraft(
                          (prev) => ({
                            ...prev,
                            classes: prev.classes.filter((item) => item.id !== c.id),
                            allocations: prev.allocations.filter(
                              (a) => !a.target.classIds.includes(c.id),
                            ),
                          }),
                          `Removed "${c.name}" from draft — click Save.`,
                        )
                      }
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
                    <div className="action-form">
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
                      onClick={() =>
                        stageDraft(
                          (prev) => ({
                            ...prev,
                            teachers: prev.teachers.filter((item) => item.id !== t.id),
                            allocations: prev.allocations.map((a) => ({
                              ...a,
                              teacherIds: a.teacherIds.filter((tid) => tid !== t.id),
                            })),
                          }),
                          `Removed "${t.name}" from draft — click Save.`,
                        )
                      }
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
                value={subjectClassIdInput}
                onChange={(e) => setSubjectClassIdInput(e.target.value)}
                aria-label="Select class for subject"
                className="field-select"
                style={{ minWidth: 140 }}
              >
                <option value="ALL">All classes</option>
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
            <div className="card-grid">
              {draft.subjects.length === 0 ? (
                <div style={{ fontSize: 13, color: '#64748b' }}>No subjects to edit.</div>
              ) : (
                draft.subjects.map((s) => (
                  <div
                    key={s.id}
                    className="item-card"
                    style={{ flexDirection: 'column', alignItems: 'stretch' }}
                  >
                    <input
                      type="text"
                      value={s.name}
                      onChange={(e) => {
                        const val = e.target.value;
                        stageDraft((prev) => ({
                          ...prev,
                          subjects: prev.subjects.map((item) =>
                            item.id === s.id ? { ...item, name: val } : item,
                          ),
                        }));
                      }}
                      className="field-input"
                    />
                    <div className="tab-row">
                      <input
                        type="text"
                        value={s.code}
                        onChange={(e) => {
                          const val = e.target.value.toUpperCase();
                          stageDraft((prev) => ({
                            ...prev,
                            subjects: prev.subjects.map((item) =>
                              item.id === s.id ? { ...item, code: val } : item,
                            ),
                          }));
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
                          stageDraft((prev) => ({
                            ...prev,
                            allocations: upsertSubjectAllocation(
                              prev.allocations,
                              s.id,
                              pVal,
                              prev.classes,
                              prev.teachers,
                              'ALL',
                            ),
                          }));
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
                      onClick={() =>
                        stageDraft(
                          (prev) => ({
                            ...prev,
                            subjects: prev.subjects.filter((item) => item.id !== s.id),
                            allocations: prev.allocations.filter((a) => a.subjectId !== s.id),
                            teachers: prev.teachers.map((t) => ({
                              ...t,
                              subjectIds: t.subjectIds.filter((sid) => sid !== s.id),
                            })),
                          }),
                          `Removed "${s.name}" from draft — click Save.`,
                        )
                      }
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
              <form onSubmit={handleAddPeriod} className="action-form" style={{ marginBottom: 14 }}>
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
                  Add Period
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
                            stageDraft((prev) => ({
                              ...prev,
                              config: {
                                ...prev.config,
                                periods: prev.config.periods.map((item, i) =>
                                  i === idx ? { ...item, label: val } : item,
                                ),
                              },
                            }));
                          }}
                          className="field-input"
                          style={{ width: 130 }}
                        />
                        <select
                          value={p.kind}
                          onChange={(e) => {
                            const kindVal = e.target.value as PeriodKind;
                            stageDraft((prev) => ({
                              ...prev,
                              config: {
                                ...prev.config,
                                periods: prev.config.periods.map((item, i) =>
                                  i === idx ? { ...item, kind: kindVal } : item,
                                ),
                              },
                            }));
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
                            stageDraft((prev) => ({
                              ...prev,
                              config: {
                                ...prev.config,
                                periods: prev.config.periods.map((item, i) =>
                                  i === idx ? { ...item, startTime: val } : item,
                                ),
                              },
                            }));
                          }}
                          className="field-input"
                        />
                        <input
                          type="time"
                          value={p.endTime}
                          onChange={(e) => {
                            const val = e.target.value;
                            stageDraft((prev) => ({
                              ...prev,
                              config: {
                                ...prev.config,
                                periods: prev.config.periods.map((item, i) =>
                                  i === idx ? { ...item, endTime: val } : item,
                                ),
                              },
                            }));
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
                    <label
                      style={{
                        fontSize: 12,
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                      }}
                    >
                      <span>Max / Day</span>
                      <input
                        type="number"
                        min={0}
                        max={20}
                        value={t.maxPeriodsPerDay}
                        onChange={(e) => {
                          const val = clampLimit(e.target.value, 0, 20, 6);
                          stageDraft((prev) => ({
                            ...prev,
                            teachers: prev.teachers.map((item) =>
                              item.id === t.id ? { ...item, maxPeriodsPerDay: val } : item,
                            ),
                          }));
                        }}
                        className="field-input"
                        style={{ width: 72 }}
                      />
                    </label>
                    <label
                      style={{
                        fontSize: 12,
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                      }}
                    >
                      <span>Max / Week</span>
                      <input
                        type="number"
                        min={0}
                        max={80}
                        value={t.maxPeriodsPerWeek}
                        onChange={(e) => {
                          const val = clampLimit(e.target.value, 0, 80, 30);
                          stageDraft((prev) => ({
                            ...prev,
                            teachers: prev.teachers.map((item) =>
                              item.id === t.id ? { ...item, maxPeriodsPerWeek: val } : item,
                            ),
                          }));
                        }}
                        className="field-input"
                        style={{ width: 72 }}
                      />
                    </label>
                    <label
                      style={{
                        fontSize: 12,
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                      }}
                    >
                      <span>Max Consecutive</span>
                      <input
                        type="number"
                        min={1}
                        max={10}
                        value={t.maxConsecutivePeriods}
                        onChange={(e) => {
                          const val = clampLimit(e.target.value, 1, 10, 3);
                          stageDraft((prev) => ({
                            ...prev,
                            teachers: prev.teachers.map((item) =>
                              item.id === t.id ? { ...item, maxConsecutivePeriods: val } : item,
                            ),
                          }));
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
                      <label
                        style={{
                          fontSize: 12,
                          display: 'flex',
                          justifyContent: 'space-between',
                          alignItems: 'center',
                        }}
                      >
                        <span>Block Size</span>
                        <select
                          value={String(alloc.blockSize ?? 1)}
                          onChange={(e) => {
                            const val = toBlockSize(e.target.value);
                            stageDraft((prev) => ({
                              ...prev,
                              allocations: prev.allocations.map((item) =>
                                item.id === alloc.id ? { ...item, blockSize: val } : item,
                              ),
                            }));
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
    </div>
  );
}