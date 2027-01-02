import React, { useMemo, useState } from 'react';
import { formatTimeRange12h } from '../periods/periodClassRules';
import type {
  ClassGroup,
  Institution,
  LessonAllocation,
  PeriodDefinition,
  PeriodKind,
  Subject,
  Teacher,
} from '../types/timetable';

type WorkingDay = Institution['config']['workingDays'][number];

const ALL_DAYS: WorkingDay[] = [
  'Monday',
  'Tuesday',
  'Wednesday',
  'Thursday',
  'Friday',
  'Saturday',
  'Sunday',
];

export type ActionTab = 'classes' | 'teachers' | 'subjects' | 'days' | 'periods';
export type ActionMode = 'add' | 'remove' | 'edit';

interface ActionsSectionProps {
  draft: Institution;
  actionTab: ActionTab;
  actionMode: ActionMode;
  onSelectTab: (tab: ActionTab) => void;
  onSelectMode: (mode: ActionMode) => void;
  onSaveDraft: () => void;
  stageDraft: (updater: (prev: Institution) => Institution, msg?: string) => void;
  onTriggerShake: (msg: string) => void;
  getPeriodKey: (period: PeriodDefinition, idx: number) => string;
  getDisabledDaysForPeriod: (periodKey: string) => WorkingDay[];
  getDisabledClassesForPeriod: (periodKey: string) => string[];
  getSubjectPeriodsPerWeek: (inst: Institution, subjectId: string) => number;
  parseTimeToMinutes: (timeStr: string) => number | null;
  formatMinutesToTime: (totalMinutes: number) => string;
  getDurationMinutes: (startStr: string, endStr: string, fallback?: number) => number;
  computeNextEndTime: (startStr: string, gapMinutes: number) => string;
  orderPeriodsByTime: (periods: PeriodDefinition[]) => PeriodDefinition[];
  resizeAvailability: (
    existing: boolean[][] | undefined,
    daysCount: number,
    periodsCount: number,
  ) => boolean[][];
  makeAvailability: (daysCount: number, periodsCount: number, value?: boolean) => boolean[][];
  parseSpreadsheetRows: (textOrBuffer: ArrayBuffer) => Record<string, string>[];
  buildSubjectRecord: (id: string, name: string, code: string, existing: Subject[]) => Subject;
  createAutoAllocationsForClass: (
    classId: string,
    subjects: Subject[],
    teachers: Teacher[],
    classIndex: number,
    existingAllocations: LessonAllocation[],
  ) => LessonAllocation[];
  upsertSubjectAllocation: (
    allocations: LessonAllocation[],
    subjectId: string,
    periodsPerWeek: number,
    classes: ClassGroup[],
    teachers: Teacher[],
    selectedClassId: string,
    subjectIndex?: number,
  ) => LessonAllocation[];
  clampPeriods: (val: unknown, fallback?: number) => number;
  DEFAULT_SUBJECT_PERIODS: number;
  DEFAULT_MAX_CONSECUTIVE: number;
  readDisabledDaysByPeriod: (inst: Institution) => Record<string, WorkingDay[]>;
  writeDisabledDaysByPeriod: (
    inst: Institution,
    map: Record<string, WorkingDay[]>,
  ) => Institution;
  readDisabledClassesByPeriod: (inst: Institution) => Record<string, string[]>;
  writeDisabledClassesByPeriod: (
    inst: Institution,
    map: Record<string, string[]>,
  ) => Institution;
}

function EmptyActionNotice({ message }: { message: string }): React.ReactElement {
  return (
    <div className="empty-action-notice" role="status">
      <span className="empty-action-dot" aria-hidden="true" />
      <span>{message}</span>
    </div>
  );
}

export default function ActionsSection({
  draft,
  actionTab,
  actionMode,
  onSelectTab,
  onSelectMode,
  onSaveDraft,
  stageDraft,
  onTriggerShake,
  getPeriodKey,
  getDisabledDaysForPeriod,
  getDisabledClassesForPeriod,
  getSubjectPeriodsPerWeek,
  getDurationMinutes,
  computeNextEndTime,
  orderPeriodsByTime,
  resizeAvailability,
  makeAvailability,
  parseSpreadsheetRows,
  buildSubjectRecord,
  createAutoAllocationsForClass,
  upsertSubjectAllocation,
  clampPeriods,
  DEFAULT_SUBJECT_PERIODS,
  DEFAULT_MAX_CONSECUTIVE,
  readDisabledDaysByPeriod,
  writeDisabledDaysByPeriod,
  readDisabledClassesByPeriod,
  writeDisabledClassesByPeriod,
}: ActionsSectionProps): React.ReactElement {
  const [selectedTeacherId, setSelectedTeacherId] = useState<string>('');
  const [selectedEditClassId, setSelectedEditClassId] = useState<string>('');
  const [selectedRemoveClassId, setSelectedRemoveClassId] = useState<string>('');
  const [selectedRemoveTeacherId, setSelectedRemoveTeacherId] = useState<string>('');
  const [selectedEditSubjectId, setSelectedEditSubjectId] = useState<string>('');
  const [selectedRemoveSubjectId, setSelectedRemoveSubjectId] = useState<string>('');
  const [selectedEditPeriodIdx, setSelectedEditPeriodIdx] = useState<string>('');
  const [selectedRemovePeriodIdx, setSelectedRemovePeriodIdx] = useState<string>('');

  const [classNameInput, setClassNameInput] = useState<string>('');
  const [teacherNameInput, setTeacherNameInput] = useState<string>('');
  const [teacherCodeInput, setTeacherCodeInput] = useState<string>('');
  const [subjectNameInput, setSubjectNameInput] = useState<string>('');
  const [subjectCodeInput, setSubjectCodeInput] = useState<string>('');
  const [subjectPeriodsInput, setSubjectPeriodsInput] = useState<string>('');
  const [subjectClassIdInput, setSubjectClassIdInput] = useState<string>('');

  const [newPeriodClassSelection, setNewPeriodClassSelection] = useState<string>('ALL');
  const [editPeriodClassSelection, setEditPeriodClassSelection] = useState<string>('ALL');
  const [removePeriodClassSelection, setRemovePeriodClassSelection] = useState<string>('ALL');

  const [newPeriodStart, setNewPeriodStart] = useState<string>('09:00');
  const [newPeriodEnd, setNewPeriodEnd] = useState<string>('09:45');
  const [periodGapMinutes, setPeriodGapMinutes] = useState<number>(45);
  const [newPeriodKind, setNewPeriodKind] = useState<PeriodKind>('teaching');
  const [newPeriodUnselectedDays, setNewPeriodUnselectedDays] = useState<WorkingDay[]>([]);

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

  const setClassDisabledForPeriod = (
    periodKey: string,
    classId: string,
    disabled: boolean,
    msg: string,
  ): void => {
    stageDraft((prev) => {
      const currentMap = readDisabledClassesByPeriod(prev);
      const currentDisabled = currentMap[periodKey] ?? [];
      const nextDisabled = disabled
        ? Array.from(new Set([...currentDisabled, classId]))
        : currentDisabled.filter((id) => id !== classId);
      const nextMap: Record<string, string[]> = { ...currentMap };
      if (nextDisabled.length === 0) delete nextMap[periodKey];
      else nextMap[periodKey] = nextDisabled;
      return writeDisabledClassesByPeriod(prev, nextMap);
    }, msg);
  };

  const handleAddClass = (e: React.FormEvent): void => {
    e.preventDefault();
    const trimmed = classNameInput.trim();
    if (!trimmed) {
      onTriggerShake('Please enter a class name.');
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
      onTriggerShake('No valid class names found in file.');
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
      onTriggerShake('Please enter a teacher name.');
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
        maxConsecutivePeriods: DEFAULT_MAX_CONSECUTIVE,
        availability: makeAvailability(
          prev.config.workingDays.length,
          prev.config.periods.length,
          true,
        ),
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
      onTriggerShake('No valid teacher names found in file.');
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
      onTriggerShake('Please enter a subject name.');
      return;
    }
    if (!subjectClassIdInput) {
      onTriggerShake('Please select a class for this subject (class selection is mandatory).');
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
      onTriggerShake(
        'Select a class or include a valid "class" column in the file before importing subjects.',
      );
      return;
    }
    if (!added.length) {
      onTriggerShake('No valid subjects found in file.');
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
  };

  const handleAddPeriod = (e: React.FormEvent): void => {
    e.preventDefault();
    const teachingCount = draft.config.periods.filter((p) => p.kind === 'teaching').length;
    const label = newPeriodKind === 'break' ? 'Break' : `P${teachingCount + 1}`;
    const nextIdx = draft.config.periods.length;
    const startVal = newPeriodStart || '09:00';
    const gapVal = getDurationMinutes(startVal, newPeriodEnd, periodGapMinutes);
    const endVal = newPeriodEnd || computeNextEndTime(startVal, gapVal);
    const nextPeriod: PeriodDefinition = {
      index: nextIdx,
      label,
      startTime: startVal,
      endTime: endVal,
      kind: newPeriodKind,
    };
    const periodKey = getPeriodKey(nextPeriod, nextIdx);
    const chosenUnselectedDays = [...newPeriodUnselectedDays];
    const targetClassId = newPeriodClassSelection;

    stageDraft((prev) => {
      const updated = orderPeriodsByTime([...prev.config.periods, nextPeriod]);
      const currentDayMap = readDisabledDaysByPeriod(prev);
      const nextDayMap: Record<string, WorkingDay[]> = { ...currentDayMap };
      if (chosenUnselectedDays.length > 0) nextDayMap[periodKey] = chosenUnselectedDays;

      const currentClassMap = readDisabledClassesByPeriod(prev);
      const nextClassMap: Record<string, string[]> = { ...currentClassMap };
      if (targetClassId !== 'ALL' && prev.classes.length > 0) {
        const excludedIds = prev.classes.map((c) => c.id).filter((cid) => cid !== targetClassId);
        if (excludedIds.length > 0) {
          nextClassMap[periodKey] = excludedIds;
        }
      } else {
        delete nextClassMap[periodKey];
      }

      return writeDisabledClassesByPeriod(
        writeDisabledDaysByPeriod(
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
          nextDayMap,
        ),
        nextClassMap,
      );
    }, `Added period (${startVal} - ${endVal}) to draft — click Save.`);

    setPeriodGapMinutes(gapVal);
    setNewPeriodStart(endVal);
    setNewPeriodEnd(computeNextEndTime(endVal, gapVal));
    setNewPeriodUnselectedDays([]);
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
      onTriggerShake('At least one teaching period must remain when periods are present.');
      return;
    }
    const targetKey = getPeriodKey(target, indexToRemove);
    stageDraft((prev) => {
      const updated = orderPeriodsByTime(
        prev.config.periods.filter((_, idx) => idx !== indexToRemove),
      );
      const currentDayMap = readDisabledDaysByPeriod(prev);
      const nextDayMap: Record<string, WorkingDay[]> = { ...currentDayMap };
      delete nextDayMap[targetKey];

      const currentClassMap = readDisabledClassesByPeriod(prev);
      const nextClassMap: Record<string, string[]> = { ...currentClassMap };
      delete nextClassMap[targetKey];

      return writeDisabledClassesByPeriod(
        writeDisabledDaysByPeriod(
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
          nextDayMap,
        ),
        nextClassMap,
      );
    }, `Removed "${target.label}" from draft — click Save.`);
  };

  const handleToggleDay = (day: WorkingDay): void => {
    if (draft.config.workingDays.includes(day) && draft.config.workingDays.length <= 1) {
      onTriggerShake('At least one working day must remain active.');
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
      const nextMap: Record<string, WorkingDay[]> = { ...currentMap };
      if (nextDays.length === 0) delete nextMap[periodKey];
      else nextMap[periodKey] = nextDays;
      return writeDisabledDaysByPeriod(prev, nextMap);
    }, 'Period day exceptions updated in draft — click Save.');
  };

  const actionTabs: { id: ActionTab; label: string }[] = [
    { id: 'classes', label: `Classes (${draft.classes.length})` },
    { id: 'teachers', label: `Teachers (${draft.teachers.length})` },
    { id: 'subjects', label: `Subjects (${draft.subjects.length})` },
    { id: 'days', label: 'Days' },
    {
      id: 'periods',
      label: `Periods (${draft.config.periods.filter((p) => p.kind === 'teaching').length})`,
    },
  ];

  return (
    <section className="generator-section">
      <div className="section-header-bar">
        <h2 className="section-heading">Actions</h2>
        <div className="tab-row">
          {actionTabs.map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => onSelectTab(t.id)}
              className={`btn-tab ${actionTab === t.id ? 'active' : ''}`}
            >
              {t.label}
            </button>
          ))}
          <button type="button" onClick={onSaveDraft} className="btn-mode active-add">
            Save
          </button>
        </div>
      </div>

      {actionTab !== 'days' && (
        <div className="mode-bar">
          <button
            type="button"
            onClick={() => onSelectMode('add')}
            className={`btn-mode ${actionMode === 'add' ? 'active-add' : ''}`}
          >
            {actionTab === 'periods' ? 'Add Period' : 'Add / Upload'}
          </button>
          <button
            type="button"
            onClick={() => onSelectMode('edit')}
            className={`btn-mode ${actionMode === 'edit' ? 'active-edit' : ''}`}
          >
            Edit
          </button>
          <button
            type="button"
            onClick={() => onSelectMode('remove')}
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

      {actionTab === 'classes' &&
        actionMode === 'edit' &&
        (draft.classes.length === 0 ? (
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
        ))}

      {actionTab === 'classes' &&
        actionMode === 'remove' &&
        (draft.classes.length === 0 ? (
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
                    (prev) => ({
                      ...prev,
                      classes: prev.classes.filter((item) => item.id !== target.id),
                      allocations: prev.allocations.filter(
                        (a) => !a.target.classIds.includes(target.id),
                      ),
                    }),
                    `Removed "${target.name}" from draft — click Save.`,
                  );
                  setSelectedRemoveClassId('');
                }}
                className="btn-remove-item"
              >
                Remove
              </button>
            )}
          </div>
        ))}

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

      {actionTab === 'teachers' &&
        actionMode === 'edit' &&
        (draft.teachers.length === 0 ? (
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
        ))}

      {actionTab === 'teachers' &&
        actionMode === 'remove' &&
        (draft.teachers.length === 0 ? (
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
        ))}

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

      {actionTab === 'subjects' &&
        actionMode === 'edit' &&
        (draft.subjects.length === 0 ? (
          <EmptyActionNotice message="Nothing to edit — no subjects added yet." />
        ) : (
          <div className="action-form">
            <select
              value={selectedEditSubjectId}
              onChange={(e) => setSelectedEditSubjectId(e.target.value)}
              className="field-select"
            >
              <option value="">Select subject to edit</option>
              {draft.subjects.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name} ({s.code})
                </option>
              ))}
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
                        item.id === activeEditSubject.id ? { ...item, name: val } : item,
                      ),
                    }));
                  }}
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
                        item.id === activeEditSubject.id ? { ...item, code: val } : item,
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
                  value={getSubjectPeriodsPerWeek(draft, activeEditSubject.id)}
                  onChange={(e) => {
                    const pVal = clampPeriods(e.target.value, DEFAULT_SUBJECT_PERIODS);
                    stageDraft((prev) => ({
                      ...prev,
                      allocations: upsertSubjectAllocation(
                        prev.allocations,
                        activeEditSubject.id,
                        pVal,
                        prev.classes,
                        prev.teachers,
                        '',
                      ),
                    }));
                  }}
                  className="field-input"
                  style={{ width: 80 }}
                />
              </>
            )}
          </div>
        ))}

      {actionTab === 'subjects' &&
        actionMode === 'remove' &&
        (draft.subjects.length === 0 ? (
          <EmptyActionNotice message="Nothing to remove — no subjects added yet." />
        ) : (
          <div className="action-form">
            <select
              value={selectedRemoveSubjectId}
              onChange={(e) => setSelectedRemoveSubjectId(e.target.value)}
              className="field-select"
            >
              <option value="">Select subject to remove</option>
              {draft.subjects.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name} ({s.code})
                </option>
              ))}
            </select>
            {activeRemoveSubject && (
              <button
                type="button"
                onClick={() => {
                  const target = activeRemoveSubject;
                  stageDraft(
                    (prev) => ({
                      ...prev,
                      subjects: prev.subjects.filter((item) => item.id !== target.id),
                      allocations: prev.allocations.filter((a) => a.subjectId !== target.id),
                      teachers: prev.teachers.map((t) => ({
                        ...t,
                        subjectIds: t.subjectIds.filter((sid) => sid !== target.id),
                      })),
                    }),
                    `Removed "${target.name}" from draft — click Save.`,
                  );
                  setSelectedRemoveSubjectId('');
                }}
                className="btn-remove-item"
              >
                Remove
              </button>
            )}
          </div>
        ))}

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
            <select
              value={newPeriodClassSelection}
              onChange={(e) => setNewPeriodClassSelection(e.target.value)}
              aria-label="All Classes"
              className="field-select"
              style={{ minWidth: 180 }}
            >
              <option value="ALL">All Classes ▾</option>
              {draft.classes.map((cls) => (
                <option key={cls.id} value={cls.id}>
                  {cls.name}
                </option>
              ))}
            </select>
            <div className="time-control-group">
              <input
                type="time"
                value={newPeriodStart}
                onChange={(e) => {
                  const val = e.target.value;
                  setNewPeriodStart(val);
                  if (val) setNewPeriodEnd(computeNextEndTime(val, periodGapMinutes));
                }}
                className="field-input"
              />
              <button
                type="button"
                onClick={() => setNewPeriodStart('')}
                className="btn-clear-time"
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
              >
                Clear
              </button>
            </div>
            <button type="submit" className="btn-mode active-add">
              Add Period
            </button>
          </form>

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
        </div>
      )}

      {actionTab === 'periods' &&
        actionMode === 'edit' &&
        (draft.config.periods.length === 0 ? (
          <EmptyActionNotice message="Nothing to edit — no periods added yet." />
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            <div className="action-form">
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
              <select
                value={editPeriodClassSelection}
                onChange={(e) => setEditPeriodClassSelection(e.target.value)}
                aria-label="All Classes"
                className="field-select"
                style={{ minWidth: 180 }}
              >
                <option value="ALL">All Classes ▾</option>
                {draft.classes.map((cls) => (
                  <option key={cls.id} value={cls.id}>
                    {cls.name}
                  </option>
                ))}
              </select>
              {activeEditPeriodEntry && (
                <>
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
                  <input
                    type="time"
                    value={activeEditPeriodEntry.period.startTime}
                    onChange={(e) => {
                      const val = e.target.value;
                      const targetIdx = activeEditPeriodEntry.idx;
                      stageDraft((prev) => ({
                        ...prev,
                        config: {
                          ...prev.config,
                          periods: prev.config.periods.map((item, i) =>
                            i === targetIdx ? { ...item, startTime: val } : item,
                          ),
                        },
                      }));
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
                  {editPeriodClassSelection !== 'ALL' && (
                    <>
                      <button
                        type="button"
                        onClick={() => {
                          const pKey = getPeriodKey(
                            activeEditPeriodEntry.period,
                            activeEditPeriodEntry.idx,
                          );
                          setClassDisabledForPeriod(
                            pKey,
                            editPeriodClassSelection,
                            false,
                            'Added period for selected class in draft — click Save.',
                          );
                        }}
                        className="btn-mode active-add"
                      >
                        Add for Class
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          const pKey = getPeriodKey(
                            activeEditPeriodEntry.period,
                            activeEditPeriodEntry.idx,
                          );
                          setClassDisabledForPeriod(
                            pKey,
                            editPeriodClassSelection,
                            true,
                            'Removed period for selected class in draft — click Save.',
                          );
                        }}
                        className="btn-remove-item"
                      >
                        Remove for Class
                      </button>
                    </>
                  )}
                </>
              )}
            </div>

            {activeEditPeriodEntry && (
              <>
                {draft.classes.length > 0 && (
                  <div className="period-day-unselect-box">
                    <span className="period-day-unselect-title">
                      Add or remove period for classes (click a class to toggle; strikethrough = removed/blank for that class):
                    </span>
                    <div className="period-day-chips">
                      {draft.classes.map((cls) => {
                        const pKey = getPeriodKey(
                          activeEditPeriodEntry.period,
                          activeEditPeriodEntry.idx,
                        );
                        const isRemovedForClass = getDisabledClassesForPeriod(pKey).includes(
                          cls.id,
                        );
                        return (
                          <button
                            key={cls.id}
                            type="button"
                            onClick={() =>
                              setClassDisabledForPeriod(
                                pKey,
                                cls.id,
                                !isRemovedForClass,
                                'Class period availability updated in draft — click Save.',
                              )
                            }
                            className={`period-day-chip ${isRemovedForClass ? 'unselected' : ''}`}
                          >
                            {isRemovedForClass ? `✕ ${cls.name}` : `✓ ${cls.name}`}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}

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
                      const unselected = getDisabledDaysForPeriod(pKey).includes(d);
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
                </div>
              </>
            )}
          </div>
        ))}

      {actionTab === 'periods' &&
        actionMode === 'remove' &&
        (draft.config.periods.length === 0 ? (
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
            <select
              value={removePeriodClassSelection}
              onChange={(e) => setRemovePeriodClassSelection(e.target.value)}
              aria-label="All Classes"
              className="field-select"
              style={{ minWidth: 180 }}
            >
              <option value="ALL">All Classes ▾</option>
              {draft.classes.map((cls) => (
                <option key={cls.id} value={cls.id}>
                  {cls.name}
                </option>
              ))}
            </select>
            {activeRemovePeriodEntry && (
              <>
                {removePeriodClassSelection !== 'ALL' ? (
                  <>
                    <button
                      type="button"
                      onClick={() => {
                        const pKey = getPeriodKey(
                          activeRemovePeriodEntry.period,
                          activeRemovePeriodEntry.idx,
                        );
                        setClassDisabledForPeriod(
                          pKey,
                          removePeriodClassSelection,
                          true,
                          'Removed period for selected class in draft — click Save.',
                        );
                      }}
                      className="btn-remove-item"
                    >
                      Remove for Class
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        const pKey = getPeriodKey(
                          activeRemovePeriodEntry.period,
                          activeRemovePeriodEntry.idx,
                        );
                        setClassDisabledForPeriod(
                          pKey,
                          removePeriodClassSelection,
                          false,
                          'Added period back for selected class in draft — click Save.',
                        );
                      }}
                      className="btn-mode active-add"
                    >
                      Add for Class
                    </button>
                  </>
                ) : (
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
              </>
            )}
          </div>
        ))}
    </section>
  );
}