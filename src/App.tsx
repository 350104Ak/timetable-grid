import React, { useMemo, useState } from 'react';
import { useTimetableSolver } from './hooks/useTimetableSolver';
import { ManualSlotEditor } from './ManualSlotEditor';
import {
  BlockSize,
  Institution,
  LessonAllocation,
  PeriodDefinition,
  Teacher,
  TimetableSlot,
} from './types/timetable';

type SubjectItem = Institution['subjects'][number];

const DEFAULT_SUBJECT_PERIODS = 4;

const ALL_WEEK_DAYS = [
  'Monday',
  'Tuesday',
  'Wednesday',
  'Thursday',
  'Friday',
  'Saturday',
  'Sunday',
] as const;

const PHASE_LABEL: Record<string, string> = {
  preparing: 'Preparing',
  hard: 'Hard constraints (backtracking)',
  repair: 'Repairing',
  soft: 'Soft constraints (annealing)',
  finalizing: 'Finalising',
};

const LAYOUT_STYLES = `
  @keyframes subtleShake {
    0%, 100% { transform: translateX(0); }
    18% { transform: translateX(-7px) rotate(-0.4deg); }
    36% { transform: translateX(7px) rotate(0.4deg); }
    54% { transform: translateX(-5px); }
    72% { transform: translateX(5px); }
    90% { transform: translateX(-2px); }
  }

  @keyframes smoothReveal {
    from {
      opacity: 0;
      transform: translateY(-8px) scale(0.99);
    }
    to {
      opacity: 1;
      transform: translateY(0) scale(1);
    }
  }

  @keyframes pulseAttention {
    0%, 100% { box-shadow: 0 0 0 0 rgba(5, 150, 105, 0.35); }
    50% { box-shadow: 0 0 0 6px rgba(5, 150, 105, 0); }
  }

  .planner-shell {
    max-width: 1280px;
    margin: 0 auto;
    padding: 24px 20px 56px;
    font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
    color: #0f172a;
    background: linear-gradient(180deg, #f8fafc 0%, #f1f5f9 100%);
    min-height: 100vh;
  }
  .planner-section {
    background: #ffffff;
    border: 1px solid #cbd5e1;
    border-radius: 12px;
    padding: 18px 20px;
    margin-bottom: 20px;
    box-shadow: 0 2px 6px rgba(15, 23, 42, 0.04);
    transition: border-color 0.2s ease, box-shadow 0.2s ease;
  }
  .planner-section:hover {
    border-color: #94a3b8;
    box-shadow: 0 8px 20px rgba(15, 23, 42, 0.06);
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
    font-size: 18px;
    font-weight: 700;
    line-height: 1.3;
    color: #0f172a;
    letter-spacing: -0.01em;
  }
  .sub-heading {
    margin: 14px 0 8px;
    font-size: 14px;
    font-weight: 700;
    line-height: 1.35;
    color: #1e293b;
  }
  .tab-row {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
    align-items: center;
  }
  .btn-tab {
    padding: 6px 12px;
    font-size: 13px;
    font-weight: 600;
    border-radius: 7px;
    border: 1px solid #94a3b8;
    background: #ffffff;
    color: #0f172a;
    cursor: pointer;
    transition: all 0.16s ease;
  }
  .btn-tab:hover {
    background: #f1f5f9;
    border-color: #64748b;
    color: #0f172a;
    transform: translateY(-1px);
  }
  .btn-tab:active {
    transform: scale(0.97);
  }
  .btn-tab.active {
    background: #0f172a;
    color: #ffffff;
    border-color: #0f172a;
    box-shadow: 0 2px 6px rgba(15, 23, 42, 0.2);
  }
  .btn-tab.active:hover {
    background: #1e293b;
    color: #ffffff;
  }
  .mode-bar {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
    padding: 10px 12px;
    background: #f1f5f9;
    border-radius: 8px;
    margin-bottom: 14px;
  }
  .btn-mode {
    padding: 6px 12px;
    font-size: 12px;
    font-weight: 600;
    border-radius: 6px;
    border: 1px solid #cbd5e1;
    background: #ffffff;
    color: #1e293b;
    cursor: pointer;
    transition: all 0.16s ease;
  }
  .btn-mode:hover {
    transform: translateY(-1px);
    box-shadow: 0 2px 6px rgba(15, 23, 42, 0.08);
    color: #0f172a;
  }
  .btn-mode:active {
    transform: scale(0.97);
  }
  .btn-mode.active-add {
    background: #059669;
    border-color: #059669;
    color: #ffffff;
  }
  .btn-mode.active-add:hover {
    background: #047857;
    border-color: #047857;
    color: #ffffff;
  }
  .btn-mode.active-remove {
    background: #dc2626;
    border-color: #dc2626;
    color: #ffffff;
  }
  .btn-mode.active-edit {
    background: #4f46e5;
    border-color: #4f46e5;
    color: #ffffff;
  }
  .pulse-save {
    animation: pulseAttention 1.6s infinite;
  }
  .btn-shake {
    animation: subtleShake 0.45s cubic-bezier(0.36, 0.07, 0.19, 0.97) both;
    background: #b91c1c !important;
    border-color: #b91c1c !important;
    color: #ffffff !important;
  }
  .validation-alert-box {
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
    gap: 14px;
    padding: 14px 16px;
    margin-bottom: 18px;
    border-radius: 10px;
    border: 1px solid #f59e0b;
    border-left: 5px solid #d97706;
    background: linear-gradient(135deg, #fffbeb 0%, #fef3c7 100%);
    color: #78350f;
    box-shadow: 0 8px 20px rgba(217, 119, 6, 0.14);
    animation: smoothReveal 0.25s ease-out forwards, subtleShake 0.42s ease-in-out;
  }
  .unsaved-note {
    padding: 9px 12px;
    margin-bottom: 14px;
    border-radius: 7px;
    border: 1px solid #fcd34d;
    background: #fffbeb;
    color: #92400e;
    font-size: 12px;
    font-weight: 600;
    animation: smoothReveal 0.2s ease-out forwards;
  }
  .confirm-reset-box {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    padding: 12px 14px;
    margin-bottom: 18px;
    border-radius: 8px;
    border: 1px solid #fca5a5;
    background: #fef2f2;
    color: #7f1d1d;
    font-size: 13px;
    font-weight: 600;
    animation: smoothReveal 0.2s ease-out forwards;
  }
  .card-grid {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(240px, 1fr));
    gap: 10px;
  }
  .item-card {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    padding: 10px 12px;
    border: 1px solid #e2e8f0;
    border-radius: 8px;
    background: #f8fafc;
    font-size: 13px;
    transition: all 0.16s ease;
    animation: smoothReveal 0.2s ease-out forwards;
  }
  .item-card:hover {
    border-color: #cbd5e1;
    background: #ffffff;
    transform: translateY(-1px);
    box-shadow: 0 3px 10px rgba(15, 23, 42, 0.05);
  }
  .subject-edit-card {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px;
    padding: 10px 12px;
    border: 1px solid #cbd5e1;
    border-radius: 8px;
    background: #f8fafc;
    font-size: 12px;
    transition: all 0.16s ease;
  }
  .subject-edit-card:hover {
    border-color: #94a3b8;
    background: #ffffff;
  }
  .days-grid {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(165px, 1fr));
    gap: 10px;
  }
  .day-toggle-btn {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 10px 12px;
    border-radius: 8px;
    border: 1px solid #cbd5e1;
    font-size: 13px;
    font-weight: 600;
    cursor: pointer;
    background: #ffffff;
    color: #0f172a;
    transition: all 0.16s ease;
  }
  .day-toggle-btn:hover {
    transform: translateY(-1px);
    box-shadow: 0 3px 8px rgba(15, 23, 42, 0.06);
  }
  .day-toggle-btn:active {
    transform: scale(0.98);
  }
  .day-toggle-btn.active-day {
    border-color: #059669;
    background: #ecfdf5;
    color: #065f46;
  }
  .day-toggle-btn.leave-day {
    border-color: #e2e8f0;
    background: #f8fafc;
    color: #64748b;
  }
  .periods-list {
    display: flex;
    flex-direction: column;
    gap: 10px;
  }
  .period-row-card {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    padding: 10px 14px;
    border-radius: 9px;
    border: 1px solid #cbd5e1;
    background: #f8fafc;
    transition: all 0.16s ease;
    animation: smoothReveal 0.2s ease-out forwards;
  }
  .period-row-card:hover {
    background: #ffffff;
    border-color: #94a3b8;
    box-shadow: 0 3px 10px rgba(15, 23, 42, 0.05);
  }
  .period-row-card.is-break {
    background: #fffbeb;
    border-color: #fcd34d;
  }
  .period-badge {
    display: inline-flex;
    align-items: center;
    padding: 3px 9px;
    border-radius: 999px;
    font-size: 11px;
    font-weight: 700;
  }
  .badge-teaching {
    background: #e0e7ff;
    color: #3730a3;
  }
  .badge-break {
    background: #fef3c7;
    color: #92400e;
  }
  .time-input {
    padding: 5px 8px;
    border: 1px solid #94a3b8;
    border-radius: 6px;
    font-size: 12px;
    font-weight: 600;
    color: #0f172a;
    background: #ffffff;
  }
  .btn-remove-item {
    padding: 5px 10px;
    font-size: 12px;
    font-weight: 600;
    border-radius: 6px;
    border: 1px solid #fca5a5;
    background: #fef2f2;
    color: #b91c1c;
    cursor: pointer;
    white-space: nowrap;
    transition: all 0.15s ease;
  }
  .btn-remove-item:hover {
    background: #fee2e2;
    transform: translateY(-1px);
  }
  .btn-remove-item:active {
    transform: scale(0.96);
  }
  .matrix-table {
    width: 100%;
    border-collapse: collapse;
    font-size: 12px;
  }
  .matrix-table th,
  .matrix-table td {
    border: 1px solid #cbd5e1;
    padding: 8px;
    vertical-align: top;
  }
  .matrix-table th {
    background: #f1f5f9;
    font-weight: 700;
    text-align: center;
  }
  .reveal-panel {
    animation: smoothReveal 0.28s ease-out forwards;
  }
`;

function reindexPeriods(list: PeriodDefinition[]): PeriodDefinition[] {
  return list.map((p, idx) => ({
    ...p,
    index: idx,
  }));
}

function defaultPeriods(): PeriodDefinition[] {
  return reindexPeriods([
    { index: 0, label: 'P1', startTime: '09:00', endTime: '09:45', kind: 'teaching' },
    { index: 1, label: 'P2', startTime: '09:45', endTime: '10:30', kind: 'teaching' },
    { index: 2, label: 'P3', startTime: '10:30', endTime: '11:15', kind: 'teaching' },
    { index: 3, label: 'P4', startTime: '11:15', endTime: '12:00', kind: 'teaching' },
    { index: 4, label: 'Break', startTime: '12:00', endTime: '12:30', kind: 'break' },
    { index: 5, label: 'P5', startTime: '12:30', endTime: '13:15', kind: 'teaching' },
    { index: 6, label: 'P6', startTime: '13:15', endTime: '14:00', kind: 'teaching' },
    { index: 7, label: 'P7', startTime: '14:00', endTime: '14:45', kind: 'teaching' },
  ]);
}

function createBlankInstitution(): Institution {
  const workingDays = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday'];
  const periods = defaultPeriods();

  return {
    id: 'inst_custom',
    name: 'Timetable Workspace',
    config: {
      workingDays,
      periods,
      halfDayStartPeriod: 4,
    },
    classes: [],
    teachers: [],
    subjects: [],
    rooms: [
      { id: 'room_default_1', name: 'Room 1', type: 'classroom', capacity: 60 },
      { id: 'room_default_2', name: 'Room 2', type: 'classroom', capacity: 60 },
    ],
    allocations: [],
    constraints: {},
  } as unknown as Institution;
}

function clampPeriods(val: unknown, fallback = DEFAULT_SUBJECT_PERIODS): number {
  const num = typeof val === 'number' ? val : Number(val);
  if (!Number.isFinite(num) || num <= 0) return fallback;
  return Math.max(1, Math.min(20, Math.round(num)));
}

function cloneInstitution(src: Institution): Institution {
  return JSON.parse(JSON.stringify(src)) as Institution;
}

function makeAvailability(daysCount: number, periodsCount: number, defaultValue = true): boolean[][] {
  return Array.from({ length: daysCount }, () => Array.from({ length: periodsCount }, () => defaultValue));
}

function resizeAvailability(
  current: boolean[][] | undefined,
  daysCount: number,
  periodsCount: number
): boolean[][] {
  return Array.from({ length: daysCount }, (_, d) =>
    Array.from({ length: periodsCount }, (_, p) => {
      const val = current?.[d]?.[p];
      return typeof val === 'boolean' ? val : true;
    })
  );
}

function parseDelimitedLine(line: string, delimiter: string): string[] {
  const result: string[] = [];
  let current = '';
  let inQuotes = false;

  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        current += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === delimiter && !inQuotes) {
      result.push(current.trim());
      current = '';
    } else {
      current += ch;
    }
  }
  result.push(current.trim());
  return result;
}

async function parseSpreadsheetRows(file: File): Promise<Record<string, string>[]> {
  const rawText = await file.text();
  const trimmed = rawText.trim();
  if (!trimmed) return [];

  if (trimmed.toLowerCase().includes('<table')) {
    const doc = new DOMParser().parseFromString(rawText, 'text/html');
    const trList = Array.from(doc.querySelectorAll('tr'));
    if (trList.length < 2) return [];
    const headers = Array.from(trList[0].querySelectorAll('th,td')).map((c) =>
      (c.textContent ?? '').trim().toLowerCase()
    );
    return trList.slice(1).map((tr) => {
      const cells = Array.from(tr.querySelectorAll('td,th')).map((c) => (c.textContent ?? '').trim());
      const rowObj: Record<string, string> = {};
      headers.forEach((h, idx) => {
        if (h) rowObj[h] = cells[idx] ?? '';
      });
      return rowObj;
    });
  }

  const lines = rawText
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);

  if (lines.length === 0) return [];
  const delimiter = lines[0].includes('\t') ? '\t' : ',';
  const firstCells = parseDelimitedLine(lines[0], delimiter);
  const firstLower = firstCells.map((c) => c.toLowerCase());

  const knownHeaders = new Set([
    'name',
    'class',
    'classname',
    'class name',
    'subject',
    'subjectname',
    'subject name',
    'teacher',
    'teachername',
    'teacher name',
    'code',
    'periods',
    'periodsperweek',
    'periods_per_week',
    'maxweek',
    'max_week',
    'max periods',
    'concession',
    'noconsecutive',
    'no_consecutive',
    'continuous',
  ]);

  const hasHeaderRow = firstLower.some((h) => knownHeaders.has(h));
  const headers = hasHeaderRow ? firstLower : ['name', 'code', 'periods'];
  const dataLines = hasHeaderRow ? lines.slice(1) : lines;

  return dataLines.map((line) => {
    const vals = parseDelimitedLine(line, delimiter);
    const rowObj: Record<string, string> = {};
    headers.forEach((h, idx) => {
      if (h) rowObj[h] = vals[idx] ?? '';
    });
    return rowObj;
  });
}

function buildSubjectItem(
  id: string,
  name: string,
  code: string,
  existingSubjects: SubjectItem[]
): SubjectItem {
  const base = existingSubjects[0];
  return {
    ...(base ?? {}),
    id,
    name,
    code,
    color: base?.color ?? '#2563eb',
    category: base?.category ?? 'theory',
    requiredRoomType: base?.requiredRoomType ?? 'classroom',
    preferredWindow: base?.preferredWindow ?? 'any',
  } as SubjectItem;
}

export default function App() {
  const [institution, setInstitution] = useState<Institution>(() => createBlankInstitution());
  const [lockedSlots, setLockedSlots] = useState<TimetableSlot[]>([]);
  const [notice, setNotice] = useState<string>('');
  const [confirmResetOpen, setConfirmResetOpen] = useState<boolean>(false);

  const [generateWarning, setGenerateWarning] = useState<{
    title: string;
    missing: string[];
    targetTab: 'classes' | 'teachers' | 'subjects';
  } | null>(null);
  const [shakeGenerateBtn, setShakeGenerateBtn] = useState<boolean>(false);

  const [actionsDraft, setActionsDraft] = useState<Institution>(() => cloneInstitution(institution));
  const [hasUnsavedActions, setHasUnsavedActions] = useState<boolean>(false);

  const [detailTab, setDetailTab] = useState<'classes' | 'teachers' | 'subjects' | 'days' | 'periods'>('classes');
  const [actionEntity, setActionEntity] = useState<'classes' | 'teachers' | 'subjects' | 'days' | 'periods'>('teachers');
  const [actionMode, setActionMode] = useState<'add' | 'remove' | 'edit'>('add');

  const [selectedActionTeacherId, setSelectedActionTeacherId] = useState<string>('');

  const [newClassName, setNewClassName] = useState('');
  const [newTeacherName, setNewTeacherName] = useState('');
  const [newTeacherCode, setNewTeacherCode] = useState('');
  const [newSubjectName, setNewSubjectName] = useState('');
  const [newSubjectCode, setNewSubjectCode] = useState('');
  const [newSubjectPeriods, setNewSubjectPeriods] = useState<string>('');

  // Period creation states (including Break support)
  const [newPeriodLabel, setNewPeriodLabel] = useState('');
  const [newPeriodStart, setNewPeriodStart] = useState('15:00');
  const [newPeriodEnd, setNewPeriodEnd] = useState('15:45');
  const [newPeriodKind, setNewPeriodKind] = useState<'teaching' | 'break'>('teaching');

  const solver = useTimetableSolver();
  const { progress, result } = solver;

  const teachingPeriods = useMemo(
    () => institution.config.periods.filter((p) => p.kind === 'teaching'),
    [institution.config.periods]
  );

  const breakPeriodsCount = useMemo(
    () => institution.config.periods.filter((p) => p.kind === 'break').length,
    [institution.config.periods]
  );

  const pct =
    progress && progress.totalSessions > 0
      ? Math.round((progress.placedSessions / progress.totalSessions) * 100)
      : 0;

  const getSubjectAllowedPeriods = (inst: Institution, subjectId: string): number => {
    const match = inst.allocations.find((a) => a.subjectId === subjectId);
    return clampPeriods(match?.periodsPerWeek, DEFAULT_SUBJECT_PERIODS);
  };

  const discardUnsavedChanges = (reasonMessage?: string) => {
    if (hasUnsavedActions) {
      setActionsDraft(cloneInstitution(institution));
      setHasUnsavedActions(false);
      if (reasonMessage) {
        setNotice(reasonMessage);
      }
    }
  };

  const syncDraftsFromCommitted = (nextInst: Institution) => {
    setActionsDraft(cloneInstitution(nextInst));
    setHasUnsavedActions(false);
  };

  const handleGenerate = () => {
    setConfirmResetOpen(false);
    setNotice('');

    const missing: string[] = [];
    let firstMissingTab: 'classes' | 'teachers' | 'subjects' = 'classes';

    if (institution.classes.length === 0) {
      missing.push('Classes');
      firstMissingTab = 'classes';
    }
    if (institution.teachers.length === 0) {
      missing.push('Teachers');
      if (missing.length === 1) firstMissingTab = 'teachers';
    }
    if (institution.subjects.length === 0) {
      missing.push('Subjects');
      if (missing.length === 1) firstMissingTab = 'subjects';
    }

    if (missing.length > 0) {
      setGenerateWarning({
        title: 'Cannot generate timetable yet — required setup data is missing',
        missing,
        targetTab: firstMissingTab,
      });
      setShakeGenerateBtn(true);
      setTimeout(() => setShakeGenerateBtn(false), 500);
      return;
    }

    setGenerateWarning(null);
    discardUnsavedChanges('Unsaved changes discarded before generating.');
    solver.start({ institution, lockedSlots });
  };

  const handleQuickJumpToMissingSetup = (tab: 'classes' | 'teachers' | 'subjects') => {
    setActionEntity(tab);
    setActionMode('add');
    setGenerateWarning(null);
    const el = document.getElementById('actions-section');
    el?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  const handleSaveActions = () => {
    const reindexed = reindexPeriods(actionsDraft.config.periods);
    const periodsCount = reindexed.length;
    const daysCount = actionsDraft.config.workingDays.length;
    const firstBreakIdx = reindexed.findIndex((p) => p.kind === 'break');

    const normalized: Institution = {
      ...cloneInstitution(actionsDraft),
      config: {
        ...actionsDraft.config,
        periods: reindexed,
        halfDayStartPeriod: firstBreakIdx >= 0 ? firstBreakIdx : Math.floor(periodsCount / 2),
      },
      teachers: actionsDraft.teachers.map((t) => ({
        ...t,
        availability: resizeAvailability(t.availability, daysCount, periodsCount),
      })),
    };
    setInstitution(normalized);
    syncDraftsFromCommitted(normalized);
    setGenerateWarning(null);
    setNotice('Changes saved.');
  };

  const handleAddPeriodOrBreak = (e: React.FormEvent) => {
    e.preventDefault();
    const teachingCount = actionsDraft.config.periods.filter((p) => p.kind === 'teaching').length;
    const defaultLabel =
      newPeriodKind === 'break'
        ? 'Break'
        : `P${teachingCount + 1}`;
    const label = newPeriodLabel.trim() || defaultLabel;

    setActionsDraft((prev) => {
      const nextPeriods = reindexPeriods([
        ...prev.config.periods,
        {
          index: prev.config.periods.length,
          label,
          startTime: newPeriodStart || '09:00',
          endTime: newPeriodEnd || '09:45',
          kind: newPeriodKind,
        },
      ]);
      return {
        ...prev,
        config: {
          ...prev.config,
          periods: nextPeriods,
        },
      };
    });

    setNewPeriodLabel('');
    setHasUnsavedActions(true);
    setNotice(
      `Added ${newPeriodKind === 'break' ? 'Break' : 'Period'} "${label}" (${newPeriodStart} – ${newPeriodEnd}). Click Save to apply.`
    );
  };

  const handleUpdatePeriodField = (
    periodIdx: number,
    patch: Partial<PeriodDefinition>
  ) => {
    setActionsDraft((prev) => ({
      ...prev,
      config: {
        ...prev.config,
        periods: prev.config.periods.map((p, idx) =>
          idx === periodIdx ? { ...p, ...patch } : p
        ),
      },
    }));
    setHasUnsavedActions(true);
  };

  const handleRemovePeriod = (periodIdx: number) => {
    setActionsDraft((prev) => {
      const target = prev.config.periods[periodIdx];
      if (!target) return prev;
      const remainingTeaching = prev.config.periods.filter(
        (p, idx) => idx !== periodIdx && p.kind === 'teaching'
      );
      if (target.kind === 'teaching' && remainingTeaching.length === 0) {
        setNotice('At least one teaching period must remain.');
        return prev;
      }
      const nextPeriods = reindexPeriods(
        prev.config.periods.filter((_, idx) => idx !== periodIdx)
      );
      return {
        ...prev,
        config: {
          ...prev.config,
          periods: nextPeriods,
        },
      };
    });
    setHasUnsavedActions(true);
  };

  const activeActionTeacher = useMemo(
    () =>
      actionsDraft.teachers.find((t) => t.id === selectedActionTeacherId) ??
      actionsDraft.teachers[0] ??
      null,
    [actionsDraft.teachers, selectedActionTeacherId]
  );

  const getAssignedTeacherForClassSubject = (classId: string, subjectId: string): Teacher | null => {
    const matchingAlloc = actionsDraft.allocations.find(
      (a) => a.subjectId === subjectId && a.target.classIds.includes(classId)
    );
    if (!matchingAlloc || matchingAlloc.teacherIds.length === 0) return null;
    const tid = matchingAlloc.teacherIds[0];
    return actionsDraft.teachers.find((t) => t.id === tid) ?? null;
  };

  const handleToggleClassSubjectForTeacher = (
    teacherId: string,
    classId: string,
    subjectId: string
  ) => {
    const currentOwner = getAssignedTeacherForClassSubject(classId, subjectId);

    if (currentOwner && currentOwner.id !== teacherId) {
      const clsName = actionsDraft.classes.find((c) => c.id === classId)?.name ?? 'Class';
      const subName = actionsDraft.subjects.find((s) => s.id === subjectId)?.name ?? 'Subject';
      setNotice(
        `"${subName}" in "${clsName}" is already assigned to ${currentOwner.name} (${currentOwner.code}). Another teacher cannot select it.`
      );
      return;
    }

    const subjectPeriods = getSubjectAllowedPeriods(actionsDraft, subjectId);

    setActionsDraft((prev) => {
      const alreadyMine = prev.allocations.some(
        (a) =>
          a.subjectId === subjectId &&
          a.target.classIds.includes(classId) &&
          a.teacherIds.includes(teacherId)
      );

      let nextAllocations: LessonAllocation[];
      if (alreadyMine) {
        nextAllocations = prev.allocations
          .map((a) => {
            if (a.subjectId === subjectId && a.target.classIds.includes(classId)) {
              const remainingTeachers = a.teacherIds.filter((id) => id !== teacherId);
              if (a.target.classIds.length === 1) {
                return remainingTeachers.length > 0 ? { ...a, teacherIds: remainingTeachers } : null;
              }
              return {
                ...a,
                target: {
                  ...a.target,
                  classIds: a.target.classIds.filter((cid) => cid !== classId),
                },
              };
            }
            return a;
          })
          .filter((a): a is LessonAllocation => a !== null);
      } else {
        const singleClassAllocIndex = prev.allocations.findIndex(
          (a) =>
            a.subjectId === subjectId &&
            a.target.classIds.length === 1 &&
            a.target.classIds[0] === classId
        );

        if (singleClassAllocIndex >= 0) {
          nextAllocations = prev.allocations.map((a, idx) =>
            idx === singleClassAllocIndex
              ? { ...a, teacherIds: [teacherId], periodsPerWeek: subjectPeriods }
              : a
          );
        } else {
          nextAllocations = prev.allocations.map((a) => {
            if (a.subjectId === subjectId && a.target.classIds.includes(classId)) {
              return {
                ...a,
                target: {
                  ...a.target,
                  classIds: a.target.classIds.filter((cid) => cid !== classId),
                },
              };
            }
            return a;
          });

          nextAllocations.push({
            id: `alloc_${classId}_${subjectId}_${teacherId}_${Date.now()}`,
            subjectId,
            teacherIds: [teacherId],
            target: { classIds: [classId], subBatchIds: [] },
            periodsPerWeek: subjectPeriods,
            blockSize: 1 as BlockSize,
          });
        }
      }

      const teacherAssignedSubjIds = Array.from(
        new Set(
          nextAllocations
            .filter((a) => a.teacherIds.includes(teacherId))
            .map((a) => a.subjectId)
        )
      );

      const nextTeachers = prev.teachers.map((t) =>
        t.id === teacherId ? { ...t, subjectIds: teacherAssignedSubjIds } : t
      );

      return {
        ...prev,
        teachers: nextTeachers,
        allocations: nextAllocations,
      };
    });
    setHasUnsavedActions(true);
  };

  const buildClassAllocations = (
    classId: string,
    subjectsList: Institution['subjects'],
    teachersList: Institution['teachers'],
    classIndexOffset: number,
    existingAllocations: LessonAllocation[] = []
  ): LessonAllocation[] => {
    return subjectsList.flatMap((subj, idx) => {
      const matchingTeacher =
        teachersList.find((t) => t.subjectIds.includes(subj.id)) ??
        teachersList[(idx + classIndexOffset) % Math.max(1, teachersList.length)];
      if (!matchingTeacher) return [];
      const existingPeriods = existingAllocations.find((a) => a.subjectId === subj.id)?.periodsPerWeek;
      return [
        {
          id: `alloc_${classId}_${subj.id}_${Math.random().toString(36).slice(2, 6)}`,
          subjectId: subj.id,
          teacherIds: [matchingTeacher.id],
          target: { classIds: [classId], subBatchIds: [] },
          periodsPerWeek: clampPeriods(existingPeriods, DEFAULT_SUBJECT_PERIODS),
          blockSize: 1 as BlockSize,
        },
      ];
    });
  };

  const handleAddClass = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = newClassName.trim();
    if (!trimmed) return;
    const id = `cls_${Date.now()}`;
    const defaultRoomId = actionsDraft.rooms.find((r) => r.type === 'classroom')?.id;

    setActionsDraft((prev) => {
      const autoAllocs = buildClassAllocations(
        id,
        prev.subjects,
        prev.teachers,
        prev.classes.length,
        prev.allocations
      );
      return {
        ...prev,
        classes: [
          ...prev.classes,
          { id, name: trimmed, level: 10, studentCount: 0, homeRoomId: defaultRoomId },
        ],
        allocations: [...prev.allocations, ...autoAllocs],
      };
    });
    setNewClassName('');
    setHasUnsavedActions(true);
    setNotice(`Added class "${trimmed}" (click Save to keep).`);
  };

  const handleUploadClassesFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    const rows = await parseSpreadsheetRows(file);
    const names = rows
      .map((r) => r.name || r.class || r.classname || r['class name'] || '')
      .map((s) => s.trim())
      .filter(Boolean);
    if (!names.length) {
      setNotice('No valid class names found in file.');
      return;
    }
    const defaultRoomId = actionsDraft.rooms.find((r) => r.type === 'classroom')?.id;
    setActionsDraft((prev) => {
      const added = names.map((name, idx) => ({
        id: `cls_${Date.now()}_${idx}`,
        name,
        level: 10,
        studentCount: 0,
        homeRoomId: defaultRoomId,
      }));
      const allocs = added.flatMap((c, idx) =>
        buildClassAllocations(
          c.id,
          prev.subjects,
          prev.teachers,
          prev.classes.length + idx,
          prev.allocations
        )
      );
      return {
        ...prev,
        classes: [...prev.classes, ...added],
        allocations: [...prev.allocations, ...allocs],
      };
    });
    setHasUnsavedActions(true);
    setNotice(`Imported ${names.length} classes from ${file.name} (click Save to keep).`);
  };

  const handleEditClass = (classId: string, name: string) => {
    setActionsDraft((prev) => ({
      ...prev,
      classes: prev.classes.map((c) => (c.id === classId ? { ...c, name } : c)),
    }));
    setHasUnsavedActions(true);
  };

  const handleRemoveClass = (classId: string) => {
    setActionsDraft((prev) => ({
      ...prev,
      classes: prev.classes.filter((c) => c.id !== classId),
      allocations: prev.allocations.filter((a) => !a.target.classIds.includes(classId)),
    }));
    setHasUnsavedActions(true);
  };

  const handleAddTeacher = (e: React.FormEvent) => {
    e.preventDefault();
    const name = newTeacherName.trim();
    if (!name) return;
    const code = (newTeacherCode.trim() || name.slice(0, 3)).toUpperCase();
    const created: Teacher = {
      id: `tch_${Date.now()}`,
      name,
      code,
      subjectIds: [],
      maxPeriodsPerDay: 5,
      maxPeriodsPerWeek: 20,
      maxConsecutivePeriods: 2,
      availability: makeAvailability(
        actionsDraft.config.workingDays.length,
        actionsDraft.config.periods.length,
        true
      ),
    };
    setActionsDraft((prev) => ({ ...prev, teachers: [...prev.teachers, created] }));
    setSelectedActionTeacherId(created.id);
    setNewTeacherName('');
    setNewTeacherCode('');
    setHasUnsavedActions(true);
    setNotice(`Added teacher "${name}" (click Save to keep).`);
  };

  const handleUploadTeachersFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    const rows = await parseSpreadsheetRows(file);
    const parsed: Teacher[] = rows
      .map((r, idx) => {
        const name = (r.name || r.teacher || r.teachername || r['teacher name'] || '').trim();
        if (!name) return null;
        const code = (r.code || name.slice(0, 3)).trim().toUpperCase();
        return {
          id: `tch_${Date.now()}_${idx}`,
          name,
          code,
          subjectIds: [],
          maxPeriodsPerDay: 5,
          maxPeriodsPerWeek: 20,
          maxConsecutivePeriods: 2,
          availability: makeAvailability(
            actionsDraft.config.workingDays.length,
            actionsDraft.config.periods.length,
            true
          ),
        };
      })
      .filter((t): t is Teacher => t !== null);
    if (!parsed.length) {
      setNotice('No valid teacher names found in file.');
      return;
    }
    setActionsDraft((prev) => ({ ...prev, teachers: [...prev.teachers, ...parsed] }));
    setSelectedActionTeacherId((curr) => curr || parsed[0].id);
    setHasUnsavedActions(true);
    setNotice(`Imported ${parsed.length} teachers from ${file.name} (click Save to keep).`);
  };

  const handleEditTeacher = (teacherId: string, name: string, code: string) => {
    setActionsDraft((prev) => ({
      ...prev,
      teachers: prev.teachers.map((t) =>
        t.id === teacherId ? { ...t, name, code: code.toUpperCase() } : t
      ),
    }));
    setHasUnsavedActions(true);
  };

  const handleRemoveTeacher = (teacherId: string) => {
    setActionsDraft((prev) => {
      const remaining = prev.teachers.filter((t) => t.id !== teacherId);
      if (selectedActionTeacherId === teacherId) {
        setSelectedActionTeacherId(remaining[0]?.id ?? '');
      }
      return {
        ...prev,
        teachers: remaining,
        allocations: prev.allocations.map((a) => ({
          ...a,
          teacherIds: a.teacherIds.filter((id) => id !== teacherId),
        })),
      };
    });
    setHasUnsavedActions(true);
  };

  const ensureSubjectAllocations = (
    allocations: LessonAllocation[],
    subjectId: string,
    periodsPerWeek: number,
    classesList: Institution['classes'],
    teachersList: Institution['teachers']
  ): LessonAllocation[] => {
    const safePeriods = clampPeriods(periodsPerWeek, DEFAULT_SUBJECT_PERIODS);
    const hasAlloc = allocations.some((a) => a.subjectId === subjectId);

    if (hasAlloc) {
      return allocations.map((a) =>
        a.subjectId === subjectId ? { ...a, periodsPerWeek: safePeriods } : a
      );
    }

    const fallbackTeacherId = teachersList[0]?.id;
    const fallbackClassId = classesList[0]?.id;
    if (!fallbackTeacherId || !fallbackClassId) {
      return allocations;
    }

    return [
      ...allocations,
      {
        id: `alloc_sub_${subjectId}_${Date.now()}`,
        subjectId,
        teacherIds: [fallbackTeacherId],
        target: { classIds: [fallbackClassId], subBatchIds: [] },
        periodsPerWeek: safePeriods,
        blockSize: 1 as BlockSize,
      },
    ];
  };

  const handleAddSubject = (e: React.FormEvent) => {
    e.preventDefault();
    const name = newSubjectName.trim();
    if (!name) return;
    const code = (newSubjectCode.trim() || name.slice(0, 3)).toUpperCase();
    const hasCustomPeriods = newSubjectPeriods.trim() !== '';
    const allowedPeriods = clampPeriods(newSubjectPeriods, DEFAULT_SUBJECT_PERIODS);
    const subjId = `sub_${Date.now()}`;

    setActionsDraft((prev) => ({
      ...prev,
      subjects: [...prev.subjects, buildSubjectItem(subjId, name, code, prev.subjects)],
      allocations: ensureSubjectAllocations(
        prev.allocations,
        subjId,
        allowedPeriods,
        prev.classes,
        prev.teachers
      ),
    }));

    setNewSubjectName('');
    setNewSubjectCode('');
    setNewSubjectPeriods('');
    setHasUnsavedActions(true);
    setNotice(
      hasCustomPeriods
        ? `Added subject "${name}" (${code}) with ${allowedPeriods} periods/wk (click Save to keep).`
        : `Added subject "${name}" (${code}) with default ${allowedPeriods} periods/wk — you can edit periods anytime (click Save to keep).`
    );
  };

  const handleUploadSubjectsFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    const rows = await parseSpreadsheetRows(file);
    const parsedSubjects: SubjectItem[] = [];
    const parsedPeriodsMap = new Map<string, number>();

    rows.forEach((r, idx) => {
      const name = (r.name || r.subject || r.subjectname || r['subject name'] || '').trim();
      if (!name) return;
      const code = (r.code || name.slice(0, 3)).trim().toUpperCase();
      const rawPrd =
        r.periods ||
        r.periodsperweek ||
        r.periods_per_week ||
        r['max periods'] ||
        r.maxweek ||
        '';
      const subId = `sub_${Date.now()}_${idx}`;
      parsedSubjects.push(buildSubjectItem(subId, name, code, actionsDraft.subjects));
      parsedPeriodsMap.set(subId, clampPeriods(rawPrd, DEFAULT_SUBJECT_PERIODS));
    });

    if (!parsedSubjects.length) {
      setNotice('No valid subjects found in file.');
      return;
    }

    setActionsDraft((prev) => {
      let nextAllocs = [...prev.allocations];
      for (const s of parsedSubjects) {
        const prd = parsedPeriodsMap.get(s.id) ?? DEFAULT_SUBJECT_PERIODS;
        nextAllocs = ensureSubjectAllocations(
          nextAllocs,
          s.id,
          prd,
          prev.classes,
          prev.teachers
        );
      }
      return {
        ...prev,
        subjects: [...prev.subjects, ...parsedSubjects],
        allocations: nextAllocs,
      };
    });
    setHasUnsavedActions(true);
    setNotice(`Imported ${parsedSubjects.length} subjects from ${file.name} (click Save to keep).`);
  };

  const handleEditSubject = (subjectId: string, name: string, code: string) => {
    setActionsDraft((prev) => ({
      ...prev,
      subjects: prev.subjects.map((s) =>
        s.id === subjectId ? { ...s, name, code: code.toUpperCase() } : s
      ),
    }));
    setHasUnsavedActions(true);
  };

  const handleEditSubjectAllowedPeriods = (subjectId: string, nextPeriods: number) => {
    const safePeriods = clampPeriods(nextPeriods, DEFAULT_SUBJECT_PERIODS);
    setActionsDraft((prev) => ({
      ...prev,
      allocations: ensureSubjectAllocations(
        prev.allocations,
        subjectId,
        safePeriods,
        prev.classes,
        prev.teachers
      ),
    }));
    setHasUnsavedActions(true);
  };

  const handleRemoveSubject = (subjectId: string) => {
    setActionsDraft((prev) => ({
      ...prev,
      subjects: prev.subjects.filter((s) => s.id !== subjectId),
      allocations: prev.allocations.filter((a) => a.subjectId !== subjectId),
      teachers: prev.teachers.map((t) => ({
        ...t,
        subjectIds: t.subjectIds.filter((id) => id !== subjectId),
      })),
    }));
    setHasUnsavedActions(true);
  };

  const handleToggleWorkingDay = (dayName: string) => {
    setActionsDraft((prev) => {
      const exists = prev.config.workingDays.includes(dayName);
      if (exists && prev.config.workingDays.length <= 1) {
        setNotice('At least one working day must remain active.');
        return prev;
      }
      const nextDays = exists
        ? prev.config.workingDays.filter((d) => d !== dayName)
        : ALL_WEEK_DAYS.filter((d) => prev.config.workingDays.includes(d) || d === dayName);

      const periodsCount = prev.config.periods.length;
      return {
        ...prev,
        config: {
          ...prev.config,
          workingDays: [...nextDays],
        },
        teachers: prev.teachers.map((t) => ({
          ...t,
          availability: resizeAvailability(t.availability, nextDays.length, periodsCount),
        })),
      };
    });
    setHasUnsavedActions(true);
  };

  const handleRequestReset = () => {
    setConfirmResetOpen(true);
  };

  const handleCancelReset = () => {
    setConfirmResetOpen(false);
  };

  const handleConfirmReset = () => {
    const blank = createBlankInstitution();
    setInstitution(blank);
    setLockedSlots([]);
    syncDraftsFromCommitted(blank);
    setSelectedActionTeacherId('');
    setNewClassName('');
    setNewTeacherName('');
    setNewTeacherCode('');
    setNewSubjectName('');
    setNewSubjectCode('');
    setNewSubjectPeriods('');
    setGenerateWarning(null);
    setConfirmResetOpen(false);
    setNotice('All entered details have been cleared.');
  };

  return (
    <main className="planner-shell">
      <style>{LAYOUT_STYLES}</style>

      <header className="planner-section">
        <div className="section-header-bar" style={{ borderBottom: 'none', marginBottom: 0, paddingBottom: 0 }}>
          <div>
            <h1 style={{ margin: 0, fontSize: 24, fontWeight: 800 }}>Timetable Planner</h1>
            <p style={{ margin: '4px 0 0', fontSize: 12, color: '#475569' }}>
              {institution.name} · {institution.config.workingDays.length} Working Days ({institution.config.workingDays.join(', ')}) ·{' '}
              {institution.classes.length} Classes · {institution.teachers.length} Teachers ·{' '}
              {institution.subjects.length} Subjects · {teachingPeriods.length} Teaching Periods
              {breakPeriodsCount > 0 ? ` · ${breakPeriodsCount} Break` : ''}
            </p>
          </div>

          <div className="tab-row">
            {!solver.isRunning ? (
              <button
                type="button"
                onClick={handleGenerate}
                className={`btn-tab active ${shakeGenerateBtn ? 'btn-shake' : ''}`}
              >
                Generate
              </button>
            ) : (
              <button
                type="button"
                onClick={() => {
                  const s = solver as unknown as { cancel?: () => void; stop?: () => void };
                  s.cancel?.() ?? s.stop?.();
                }}
                className="btn-remove-item"
              >
                Stop
              </button>
            )}
            <button type="button" onClick={handleRequestReset} className="btn-tab">
              Reset
            </button>
          </div>
        </div>
      </header>

      {generateWarning && (
        <div className="validation-alert-box" role="alert">
          <div style={{ display: 'flex', alignItems: 'flex-start', gap: 12 }}>
            <span
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                width: 26,
                height: 26,
                borderRadius: '50%',
                background: '#f59e0b',
                color: '#ffffff',
                fontWeight: 800,
                fontSize: 14,
                flexShrink: 0,
                marginTop: 1,
              }}
            >
              !
            </span>
            <div>
              <div style={{ fontWeight: 700, fontSize: 14, marginBottom: 4 }}>
                {generateWarning.title}
              </div>
              <div style={{ fontSize: 13, marginBottom: 10 }}>
                Please add at least one item in:{' '}
                <strong>{generateWarning.missing.join(', ')}</strong>, and click <strong>Save</strong> before generating.
              </div>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                {generateWarning.missing.map((item) => {
                  const tabKey =
                    item === 'Classes' ? 'classes' : item === 'Teachers' ? 'teachers' : 'subjects';
                  return (
                    <button
                      key={item}
                      type="button"
                      onClick={() => handleQuickJumpToMissingSetup(tabKey)}
                      style={{
                        padding: '5px 11px',
                        fontSize: 12,
                        fontWeight: 700,
                        borderRadius: 6,
                        border: '1px solid #d97706',
                        background: '#ffffff',
                        color: '#92400e',
                        cursor: 'pointer',
                      }}
                    >
                      + Add {item}
                    </button>
                  );
                })}
              </div>
            </div>
          </div>

          <button
            type="button"
            onClick={() => setGenerateWarning(null)}
            aria-label="Dismiss warning"
            style={{
              background: 'transparent',
              border: 'none',
              color: '#92400e',
              fontWeight: 700,
              fontSize: 16,
              cursor: 'pointer',
              padding: '2px 6px',
            }}
          >
            ✕
          </button>
        </div>
      )}

      {confirmResetOpen && (
        <div className="confirm-reset-box" role="alertdialog" aria-label="Confirm Reset">
          <span>
            Are you sure you want to clear all entered details? This action cannot be undone.
          </span>
          <div className="tab-row">
            <button type="button" onClick={handleConfirmReset} className="btn-mode active-remove">
              Confirm Reset
            </button>
            <button type="button" onClick={handleCancelReset} className="btn-tab">
              Cancel
            </button>
          </div>
        </div>
      )}

      {notice && (
        <div
          className="reveal-panel"
          style={{
            padding: '10px 14px',
            marginBottom: 18,
            borderRadius: 8,
            border: '1px solid #86efac',
            background: '#f0fdf4',
            color: '#166534',
            fontSize: 13,
            fontWeight: 500,
          }}
        >
          {notice}
        </div>
      )}

      <section className="planner-section">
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
            ).map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => {
                  discardUnsavedChanges('Unsaved changes discarded because you switched without saving.');
                  setDetailTab(item.id);
                }}
                className={`btn-tab ${detailTab === item.id ? 'active' : ''}`}
              >
                {item.label}
              </button>
            ))}
          </div>
        </div>

        {detailTab === 'classes' && (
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

        {detailTab === 'teachers' && (
          <div className="card-grid">
            {institution.teachers.length === 0 ? (
              <div style={{ fontSize: 13, color: '#64748b' }}>No teachers added yet.</div>
            ) : (
              institution.teachers.map((t) => {
                const subjNames = t.subjectIds
                  .map(
                    (sid) =>
                      institution.subjects.find((s) => s.id === sid)?.code ||
                      institution.subjects.find((s) => s.id === sid)?.name
                  )
                  .filter(Boolean)
                  .join(', ');
                return (
                  <div key={t.id} className="item-card">
                    <div>
                      <strong>{t.name}</strong> ({t.code})
                      {subjNames ? <div style={{ fontSize: 11, color: '#475569' }}>{subjNames}</div> : null}
                    </div>
                  </div>
                );
              })
            )}
          </div>
        )}

        {detailTab === 'subjects' && (
          <div className="card-grid">
            {institution.subjects.length === 0 ? (
              <div style={{ fontSize: 13, color: '#64748b' }}>No subjects added yet.</div>
            ) : (
              institution.subjects.map((s) => {
                const prdCount = getSubjectAllowedPeriods(institution, s.id);
                return (
                  <div key={s.id} className="item-card">
                    <div>
                      <strong>
                        {s.name} ({s.code})
                      </strong>
                      <div style={{ fontSize: 11, color: '#475569' }}>{prdCount} periods/wk</div>
                    </div>
                  </div>
                );
              })
            )}
          </div>
        )}

        {detailTab === 'days' && (
          <div className="days-grid">
            {ALL_WEEK_DAYS.map((dayName) => {
              const isActive = institution.config.workingDays.includes(dayName);
              return (
                <div
                  key={dayName}
                  className={`day-toggle-btn ${isActive ? 'active-day' : 'leave-day'}`}
                >
                  <span>{dayName}</span>
                  <span>{isActive ? 'Class Day' : 'Leave / Off'}</span>
                </div>
              );
            })}
          </div>
        )}

        {detailTab === 'periods' && (
          <div className="periods-list">
            {institution.config.periods.map((p) => (
              <div
                key={`${p.index}_${p.label}`}
                className={`period-row-card ${p.kind === 'break' ? 'is-break' : ''}`}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                  <strong>{p.label}</strong>
                  <span
                    className={`period-badge ${
                      p.kind === 'break' ? 'badge-break' : 'badge-teaching'
                    }`}
                  >
                    {p.kind === 'break' ? 'Break' : 'Teaching'}
                  </span>
                </div>
                <div style={{ fontSize: 12, fontWeight: 600, color: '#334155' }}>
                  {p.startTime || '--:--'} – {p.endTime || '--:--'}
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      <section id="actions-section" className="planner-section">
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
            ).map((ent) => (
              <button
                key={ent.id}
                type="button"
                onClick={() => {
                  discardUnsavedChanges('Unsaved changes discarded because you switched filter without saving.');
                  setActionEntity(ent.id);
                }}
                className={`btn-tab ${actionEntity === ent.id ? 'active' : ''}`}
              >
                {ent.label}
              </button>
            ))}

            <button
              type="button"
              onClick={handleSaveActions}
              className={`btn-mode active-add ${hasUnsavedActions ? 'pulse-save' : ''}`}
            >
              Save
            </button>
          </div>
        </div>

        {hasUnsavedActions && (
          <div className="unsaved-note">
            Unsaved changes in Actions — click Save to keep them, or switching tabs without saving will discard them.
          </div>
        )}

        {actionEntity !== 'days' && actionEntity !== 'periods' && (
          <div className="mode-bar">
            <button
              type="button"
              onClick={() => {
                discardUnsavedChanges('Unsaved changes discarded because you switched mode without saving.');
                setActionMode('add');
              }}
              className={`btn-mode ${actionMode === 'add' ? 'active-add' : ''}`}
            >
              Add / Upload / Assign
            </button>
            <button
              type="button"
              onClick={() => {
                discardUnsavedChanges('Unsaved changes discarded because you switched mode without saving.');
                setActionMode('remove');
              }}
              className={`btn-mode ${actionMode === 'remove' ? 'active-remove' : ''}`}
            >
              Remove
            </button>
            <button
              type="button"
              onClick={() => {
                discardUnsavedChanges('Unsaved changes discarded because you switched mode without saving.');
                setActionMode('edit');
              }}
              className={`btn-mode ${actionMode === 'edit' ? 'active-edit' : ''}`}
            >
              {actionEntity === 'subjects' ? 'Edit Name / Code / Periods' : 'Edit Name / Code'}
            </button>
          </div>
        )}

        {actionEntity === 'classes' && actionMode === 'add' && (
          <div>
            <h3 className="sub-heading">Add or Import Class</h3>
            <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', gap: 12 }}>
              <form onSubmit={handleAddClass} style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                <input
                  type="text"
                  value={newClassName}
                  onChange={(e) => setNewClassName(e.target.value)}
                  placeholder="Class name (e.g. Std 10)"
                  style={{ padding: '6px 10px', border: '1px solid #cbd5e1', borderRadius: 6 }}
                />
                <button type="submit" className="btn-mode active-add">
                  + Add Class
                </button>
              </form>
              <label className="btn-tab">
                Upload File (CSV / Excel)
                <input
                  type="file"
                  accept=".xlsx,.xls,.csv,.txt"
                  onChange={handleUploadClassesFile}
                  style={{ display: 'none' }}
                />
              </label>
            </div>
          </div>
        )}

        {actionEntity === 'classes' && actionMode === 'edit' && (
          <div>
            <h3 className="sub-heading">Edit Classes</h3>
            <div className="card-grid">
              {actionsDraft.classes.map((c) => (
                <div key={c.id} className="item-card">
                  <input
                    type="text"
                    value={c.name}
                    onChange={(e) => handleEditClass(c.id, e.target.value)}
                    style={{ width: '100%', padding: '4px 8px', border: '1px solid #cbd5e1', borderRadius: 4 }}
                  />
                </div>
              ))}
            </div>
          </div>
        )}

        {actionEntity === 'classes' && actionMode === 'remove' && (
          <div>
            <h3 className="sub-heading">Remove Classes</h3>
            <div className="card-grid">
              {actionsDraft.classes.map((c) => (
                <div key={c.id} className="item-card">
                  <span>{c.name}</span>
                  <button type="button" onClick={() => handleRemoveClass(c.id)} className="btn-remove-item">
                    Remove
                  </button>
                </div>
              ))}
            </div>
          </div>
        )}

        {actionEntity === 'teachers' && actionMode === 'add' && (
          <div>
            <h3 className="sub-heading">Add or Import Teacher</h3>
            <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', gap: 12 }}>
              <form onSubmit={handleAddTeacher} style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                <input
                  type="text"
                  value={newTeacherName}
                  onChange={(e) => setNewTeacherName(e.target.value)}
                  placeholder="Teacher name"
                  style={{ padding: '6px 10px', border: '1px solid #cbd5e1', borderRadius: 6 }}
                />
                <input
                  type="text"
                  value={newTeacherCode}
                  onChange={(e) => setNewTeacherCode(e.target.value)}
                  placeholder="Code"
                  style={{ width: 80, padding: '6px 10px', border: '1px solid #cbd5e1', borderRadius: 6 }}
                />
                <button type="submit" className="btn-mode active-add">
                  + Add Teacher
                </button>
              </form>
              <label className="btn-tab">
                Upload File (CSV / Excel)
                <input
                  type="file"
                  accept=".xlsx,.xls,.csv,.txt"
                  onChange={handleUploadTeachersFile}
                  style={{ display: 'none' }}
                />
              </label>
            </div>

            {activeActionTeacher && actionsDraft.classes.length > 0 && actionsDraft.subjects.length > 0 && (
              <>
                <h3 className="sub-heading" style={{ marginTop: 20 }}>
                  Assign Class Subjects to Selected Teacher
                </h3>
                <div
                  style={{
                    display: 'flex',
                    flexWrap: 'wrap',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 10,
                    marginBottom: 12,
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <label htmlFor="single-teacher-select" style={{ fontSize: 13, fontWeight: 600 }}>
                      Teacher:
                    </label>
                    <select
                      id="single-teacher-select"
                      value={activeActionTeacher.id}
                      onChange={(e) => {
                        discardUnsavedChanges('Unsaved changes discarded because you changed teacher without saving.');
                        setSelectedActionTeacherId(e.target.value);
                      }}
                      style={{ padding: '6px 10px', border: '1px solid #94a3b8', borderRadius: 6, fontWeight: 600 }}
                    >
                      {actionsDraft.teachers.map((t) => (
                        <option key={t.id} value={t.id}>
                          {t.name} ({t.code})
                        </option>
                      ))}
                    </select>
                  </div>
                  <span style={{ fontSize: 12, color: '#64748b' }}>
                    Once a subject in a class is assigned to one teacher, other teachers cannot select it.
                  </span>
                </div>

                <div style={{ overflowX: 'auto' }}>
                  <table className="matrix-table">
                    <thead>
                      <tr>
                        {actionsDraft.classes.map((cls) => (
                          <th key={cls.id}>{cls.name}</th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      <tr>
                        {actionsDraft.classes.map((cls) => (
                          <td key={cls.id}>
                            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                              {actionsDraft.subjects.map((subj) => {
                                const assignedOwner = getAssignedTeacherForClassSubject(cls.id, subj.id);
                                const isMine = assignedOwner?.id === activeActionTeacher.id;
                                const isTakenByOther =
                                  assignedOwner !== null && assignedOwner.id !== activeActionTeacher.id;

                                return (
                                  <button
                                    key={subj.id}
                                    type="button"
                                    disabled={isTakenByOther}
                                    onClick={() =>
                                      handleToggleClassSubjectForTeacher(
                                        activeActionTeacher.id,
                                        cls.id,
                                        subj.id
                                      )
                                    }
                                    style={{
                                      display: 'flex',
                                      justifyContent: 'space-between',
                                      alignItems: 'center',
                                      width: '100%',
                                      padding: '6px 8px',
                                      borderRadius: 5,
                                      fontSize: 11,
                                      fontWeight: 600,
                                      textAlign: 'left',
                                      cursor: isTakenByOther ? 'not-allowed' : 'pointer',
                                      border: isMine ? '1px solid #3730a3' : '1px solid #e2e8f0',
                                      background: isMine ? '#4f46e5' : isTakenByOther ? '#f1f5f9' : '#ffffff',
                                      color: isMine ? '#ffffff' : isTakenByOther ? '#94a3b8' : '#0f172a',
                                      textDecoration: isTakenByOther ? 'line-through' : 'none',
                                      transition: 'all 0.14s ease',
                                    }}
                                  >
                                    <span>
                                      {subj.name} ({subj.code})
                                    </span>
                                    <span>
                                      {isMine ? '✓' : isTakenByOther ? assignedOwner.code : ''}
                                    </span>
                                  </button>
                                );
                              })}
                            </div>
                          </td>
                        ))}
                      </tr>
                    </tbody>
                  </table>
                </div>
              </>
            )}
          </div>
        )}

        {actionEntity === 'teachers' && actionMode === 'edit' && (
          <div>
            <h3 className="sub-heading">Edit Teachers</h3>
            <div className="card-grid">
              {actionsDraft.teachers.map((t) => (
                <div key={t.id} className="item-card">
                  <input
                    type="text"
                    value={t.name}
                    onChange={(e) => handleEditTeacher(t.id, e.target.value, t.code)}
                    style={{ flex: 1, minWidth: 0, padding: '4px 8px', border: '1px solid #cbd5e1', borderRadius: 4 }}
                  />
                  <input
                    type="text"
                    value={t.code}
                    onChange={(e) => handleEditTeacher(t.id, t.name, e.target.value)}
                    style={{ width: 56, padding: '4px 6px', border: '1px solid #cbd5e1', borderRadius: 4 }}
                  />
                </div>
              ))}
            </div>
          </div>
        )}

        {actionEntity === 'teachers' && actionMode === 'remove' && (
          <div>
            <h3 className="sub-heading">Remove Teachers</h3>
            <div className="card-grid">
              {actionsDraft.teachers.map((t) => (
                <div key={t.id} className="item-card">
                  <span>
                    <strong>{t.name}</strong> ({t.code})
                  </span>
                  <button type="button" onClick={() => handleRemoveTeacher(t.id)} className="btn-remove-item">
                    Remove
                  </button>
                </div>
              ))}
            </div>
          </div>
        )}

        {actionEntity === 'subjects' && actionMode === 'add' && (
          <div>
            <h3 className="sub-heading">Add or Import Subject</h3>
            <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', gap: 12 }}>
              <form
                onSubmit={handleAddSubject}
                style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}
              >
                <input
                  type="text"
                  value={newSubjectName}
                  onChange={(e) => setNewSubjectName(e.target.value)}
                  placeholder="Subject name"
                  style={{ padding: '6px 10px', border: '1px solid #cbd5e1', borderRadius: 6 }}
                />
                <input
                  type="text"
                  value={newSubjectCode}
                  onChange={(e) => setNewSubjectCode(e.target.value)}
                  placeholder="Code"
                  style={{ width: 80, padding: '6px 10px', border: '1px solid #cbd5e1', borderRadius: 6 }}
                />
                <input
                  type="number"
                  min={1}
                  max={20}
                  value={newSubjectPeriods}
                  onChange={(e) => setNewSubjectPeriods(e.target.value)}
                  placeholder={`Periods/wk (opt, ${DEFAULT_SUBJECT_PERIODS})`}
                  aria-label="Allowed periods per week (optional)"
                  style={{ width: 175, padding: '6px 10px', border: '1px solid #cbd5e1', borderRadius: 6 }}
                />
                <button type="submit" className="btn-mode active-add">
                  + Add Subject
                </button>
              </form>
              <label className="btn-tab">
                Upload File (CSV / Excel)
                <input
                  type="file"
                  accept=".xlsx,.xls,.csv,.txt"
                  onChange={handleUploadSubjectsFile}
                  style={{ display: 'none' }}
                />
              </label>
            </div>
            <p style={{ margin: '8px 0 0', fontSize: 12, color: '#64748b' }}>
              You can add a subject name right away without setting periods, and edit allowed periods anytime.
            </p>
          </div>
        )}

        {actionEntity === 'subjects' && actionMode === 'edit' && (
          <div>
            <h3 className="sub-heading">Edit Subjects &amp; Allowed Periods</h3>
            <div className="card-grid">
              {actionsDraft.subjects.map((s) => {
                const allowedPeriods = getSubjectAllowedPeriods(actionsDraft, s.id);
                return (
                  <div key={s.id} className="subject-edit-card">
                    <input
                      type="text"
                      value={s.name}
                      onChange={(e) => handleEditSubject(s.id, e.target.value, s.code)}
                      placeholder="Subject name"
                      style={{ flex: '1 1 120px', minWidth: 0, padding: '4px 8px', border: '1px solid #cbd5e1', borderRadius: 4 }}
                    />
                    <input
                      type="text"
                      value={s.code}
                      onChange={(e) => handleEditSubject(s.id, s.name, e.target.value)}
                      placeholder="Code"
                      style={{ width: 58, padding: '4px 6px', border: '1px solid #cbd5e1', borderRadius: 4 }}
                    />
                    <label style={{ display: 'flex', alignItems: 'center', gap: 4, fontWeight: 600 }}>
                      <span>Periods:</span>
                      <input
                        type="number"
                        min={1}
                        max={20}
                        value={allowedPeriods}
                        onChange={(e) => handleEditSubjectAllowedPeriods(s.id, Number(e.target.value))}
                        style={{ width: 54, padding: '4px 6px', border: '1px solid #94a3b8', borderRadius: 4, background: '#ffffff' }}
                      />
                    </label>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {actionEntity === 'subjects' && actionMode === 'remove' && (
          <div>
            <h3 className="sub-heading">Remove Subjects</h3>
            <div className="card-grid">
              {actionsDraft.subjects.map((s) => (
                <div key={s.id} className="item-card">
                  <span>
                    <strong>{s.name}</strong> ({s.code}) · {getSubjectAllowedPeriods(actionsDraft, s.id)} prd/wk
                  </span>
                  <button type="button" onClick={() => handleRemoveSubject(s.id)} className="btn-remove-item">
                    Remove
                  </button>
                </div>
              ))}
            </div>
          </div>
        )}

        {actionEntity === 'days' && (
          <div>
            <h3 className="sub-heading">Configure Working Days &amp; Leave Days</h3>
            <p style={{ margin: '0 0 12px', fontSize: 12, color: '#64748b' }}>
              Select which days have classes (e.g., include Sunday or Saturday if applicable) and keep other days as Leave / Off. Click Save to apply.
            </p>
            <div className="days-grid">
              {ALL_WEEK_DAYS.map((dayName) => {
                const isActive = actionsDraft.config.workingDays.includes(dayName);
                return (
                  <button
                    key={dayName}
                    type="button"
                    onClick={() => handleToggleWorkingDay(dayName)}
                    className={`day-toggle-btn ${isActive ? 'active-day' : 'leave-day'}`}
                  >
                    <span>{dayName}</span>
                    <span>{isActive ? '✓ Class Day' : 'Leave / Off'}</span>
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {actionEntity === 'periods' && (
          <div>
            <h3 className="sub-heading">Create, Edit Time &amp; Manage Breaks</h3>
            <p style={{ margin: '0 0 12px', fontSize: 12, color: '#64748b' }}>
              Add or remove teaching periods and breaks, edit start/end times, and click <strong>Save</strong> to apply.
            </p>

            <form
              onSubmit={handleAddPeriodOrBreak}
              style={{
                display: 'flex',
                flexWrap: 'wrap',
                alignItems: 'center',
                gap: 8,
                padding: 12,
                borderRadius: 8,
                background: '#f8fafc',
                border: '1px solid #e2e8f0',
                marginBottom: 14,
              }}
            >
              <select
                value={newPeriodKind}
                onChange={(e) => {
                  const nextKind = e.target.value as 'teaching' | 'break';
                  setNewPeriodKind(nextKind);
                  if (nextKind === 'break' && !newPeriodLabel) {
                    setNewPeriodLabel('Break');
                  } else if (nextKind === 'teaching' && newPeriodLabel === 'Break') {
                    setNewPeriodLabel('');
                  }
                }}
                className="time-input"
              >
                <option value="teaching">Teaching Period</option>
                <option value="break">Break</option>
              </select>

              <input
                type="text"
                value={newPeriodLabel}
                onChange={(e) => setNewPeriodLabel(e.target.value)}
                placeholder={newPeriodKind === 'break' ? 'Break label (e.g. Lunch)' : 'Label (e.g. P8)'}
                style={{ width: 145, padding: '5px 9px', border: '1px solid #cbd5e1', borderRadius: 6, fontSize: 12 }}
              />

              <label style={{ display: 'flex', alignItems: 'center', gap: 4, fontSize: 12, fontWeight: 600 }}>
                <span>Start:</span>
                <input
                  type="time"
                  value={newPeriodStart}
                  onChange={(e) => setNewPeriodStart(e.target.value)}
                  className="time-input"
                />
              </label>

              <label style={{ display: 'flex', alignItems: 'center', gap: 4, fontSize: 12, fontWeight: 600 }}>
                <span>End:</span>
                <input
                  type="time"
                  value={newPeriodEnd}
                  onChange={(e) => setNewPeriodEnd(e.target.value)}
                  className="time-input"
                />
              </label>

              <button type="submit" className="btn-mode active-add">
                + Add {newPeriodKind === 'break' ? 'Break' : 'Period'}
              </button>
            </form>

            <div className="periods-list">
              {actionsDraft.config.periods.map((p, idx) => (
                <div
                  key={`${idx}_${p.label}`}
                  className={`period-row-card ${p.kind === 'break' ? 'is-break' : ''}`}
                >
                  <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}>
                    <input
                      type="text"
                      value={p.label}
                      onChange={(e) => handleUpdatePeriodField(idx, { label: e.target.value })}
                      style={{ width: 92, padding: '5px 8px', border: '1px solid #cbd5e1', borderRadius: 6, fontSize: 12, fontWeight: 700 }}
                    />

                    <select
                      value={p.kind}
                      onChange={(e) =>
                        handleUpdatePeriodField(idx, {
                          kind: e.target.value as 'teaching' | 'break',
                        })
                      }
                      className="time-input"
                    >
                      <option value="teaching">Teaching</option>
                      <option value="break">Break</option>
                    </select>

                    <label style={{ display: 'flex', alignItems: 'center', gap: 4, fontSize: 12, fontWeight: 600 }}>
                      <span>From</span>
                      <input
                        type="time"
                        value={p.startTime ?? ''}
                        onChange={(e) => handleUpdatePeriodField(idx, { startTime: e.target.value })}
                        className="time-input"
                      />
                    </label>

                    <label style={{ display: 'flex', alignItems: 'center', gap: 4, fontSize: 12, fontWeight: 600 }}>
                      <span>To</span>
                      <input
                        type="time"
                        value={p.endTime ?? ''}
                        onChange={(e) => handleUpdatePeriodField(idx, { endTime: e.target.value })}
                        className="time-input"
                      />
                    </label>
                  </div>

                  <button
                    type="button"
                    onClick={() => handleRemovePeriod(idx)}
                    className="btn-remove-item"
                  >
                    Remove
                  </button>
                </div>
              ))}
            </div>
          </div>
        )}
      </section>

      {progress && solver.isRunning && (
        <section className="planner-section reveal-panel">
          <h2 className="section-heading">Generation Progress</h2>
          <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 13, marginTop: 8 }}>
            <span>{PHASE_LABEL[progress.phase] ?? progress.phase}</span>
            <span>{(progress.elapsedMs / 1000).toFixed(1)} s</span>
          </div>
          <div style={{ height: 8, background: '#e2e8f0', borderRadius: 4, overflow: 'hidden', margin: '8px 0' }}>
            <div style={{ width: `${pct}%`, height: '100%', background: '#4f46e5', transition: 'width 0.25s ease' }} />
          </div>
          <p style={{ margin: 0, fontSize: 13, color: '#475569' }}>
            {progress.placedSessions}/{progress.totalSessions} sessions placed, soft cost {progress.softCost.toFixed(1)}{' '}
            (best {progress.bestSoftCost.toFixed(1)}), {progress.nodesVisited} nodes, {progress.backtracks} backtracks,{' '}
            {progress.restarts} restarts
          </p>
        </section>
      )}

      {result && (
        <section className="planner-section reveal-panel">
          <h2 className="section-heading">Generation Summary</h2>
          <p style={{ fontWeight: 600, marginTop: 8 }}>
            {result.status === 'complete' ? 'Complete timetable' : 'Partial timetable'} in{' '}
            {(result.elapsedMs / 1000).toFixed(1)} s{result.stoppedByUser ? ' (stopped by you)' : ''}
          </p>
          <p style={{ fontSize: 13 }}>
            Placed {result.stats.placedSessions}/{result.stats.totalSessions} sessions. Soft cost at generation{' '}
            {result.softScore.total.toFixed(1)} (gaps {result.softScore.raw.gapPeriods}, uneven days{' '}
            {result.softScore.raw.duplicateDaySessions}, fatigue {result.softScore.raw.consecutiveOverflow}, time-of-day{' '}
            {result.softScore.raw.windowMismatchPeriods}).
          </p>
          {result.warnings.length > 0 && (
            <ul style={{ paddingLeft: 20, color: '#b45309', fontSize: 13 }}>
              {result.warnings.map((w) => (
                <li key={w}>{w}</li>
              ))}
            </ul>
          )}
        </section>
      )}

      <ManualSlotEditor
        institution={institution}
        solverSlots={result?.slots}
        onLockedSlotsChange={setLockedSlots}
        onGenerateTimetable={handleGenerate}
      />
    </main>
  );
}