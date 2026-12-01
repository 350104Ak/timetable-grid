import React, { useMemo, useState } from 'react';

export type SubjectScopeMode = 'all' | 'classwise';

export interface SubjectPeriodSelection {
  selected: boolean;
  periods: string;
}

export interface TeacherPeriodAssignment {
  id: string;
  teacherId: string;
  scopeMode: SubjectScopeMode;
  classId?: string;
  subjects: Record<string, SubjectPeriodSelection>;
}

interface OptionItem {
  id?: string | number;
  name?: string;
  title?: string;
  label?: string;
  code?: string;
  classId?: string | number;
  classIds?: Array<string | number>;
  classes?: Array<
    | string
    | number
    | { id?: string | number; name?: string; title?: string; label?: string; code?: string }
  >;
  className?: string;
  class?:
    | string
    | number
    | { id?: string | number; name?: string; title?: string; label?: string; code?: string };
  periodsPerWeek?: number | string;
  periods?: number | string;
  weeklyPeriods?: number | string;
  hoursPerWeek?: number | string;
  periodCount?: number | string;
  count?: number | string;
}

interface Props {
  institution?: unknown;
  teachers: OptionItem[];
  classes: OptionItem[];
  subjects: OptionItem[];
  getSubjectPeriodsPerWeek?: (subjectId: string) => number | string | undefined;
  getSubjectClassNames?: (subjectId: string) => string | string[] | undefined;
  assignments: TeacherPeriodAssignment[];
  onChange: (next: TeacherPeriodAssignment[]) => void;
  onSave?: (next: TeacherPeriodAssignment[]) => void;
}

interface NormalizedClass {
  id: string;
  name: string;
  code: string;
  label: string;
  aliases: Set<string>;
}

const normalizeText = (val: unknown): string =>
  String(val ?? '')
    .trim()
    .toLowerCase();

const getId = (item: OptionItem, idx: number): string =>
  String(item?.id ?? item?.code ?? item?.name ?? idx);

const getLabel = (item: OptionItem, idx: number): string => {
  const base = item?.name ?? item?.title ?? item?.label ?? `Item ${idx + 1}`;
  const suffix = item?.code ? ` (${item.code})` : '';
  return `${base}${suffix}`;
};

const extractSubjectPeriods = (sub: OptionItem): string => {
  const candidates = [
    sub?.periodsPerWeek,
    sub?.periods,
    sub?.weeklyPeriods,
    sub?.hoursPerWeek,
    sub?.periodCount,
    sub?.count,
  ];

  for (const val of candidates) {
    if (val === undefined || val === null || val === '') continue;
    const digits = String(val).replace(/\D/g, '');
    if (digits !== '') {
      const parsed = parseInt(digits, 10);
      if (!Number.isNaN(parsed) && parsed >= 0) {
        return String(parsed);
      }
    }
  }

  return '';
};

const extractClassTokensFromItem = (entry: unknown): string[] => {
  if (entry === undefined || entry === null) return [];
  if (typeof entry === 'string' || typeof entry === 'number') {
    const raw = String(entry).trim();
    return raw ? [normalizeText(raw)] : [];
  }
  if (typeof entry === 'object') {
    const obj = entry as {
      id?: string | number;
      name?: string;
      title?: string;
      label?: string;
      code?: string;
    };
    return [obj.id, obj.code, obj.name, obj.title, obj.label]
      .map(normalizeText)
      .filter(Boolean);
  }
  return [];
};

const subjectBelongsToClass = (
  sub: OptionItem,
  targetClass: NormalizedClass | undefined
): boolean => {
  if (!targetClass) return true;

  const collectedTokens = new Set<string>();

  const singleFields = [sub.classId, sub.className];
  for (const f of singleFields) {
    const n = normalizeText(f);
    if (n) collectedTokens.add(n);
  }

  for (const t of extractClassTokensFromItem(sub.class)) {
    collectedTokens.add(t);
  }

  if (Array.isArray(sub.classIds)) {
    for (const cid of sub.classIds) {
      for (const t of extractClassTokensFromItem(cid)) {
        collectedTokens.add(t);
      }
    }
  }

  if (Array.isArray(sub.classes)) {
    for (const c of sub.classes) {
      for (const t of extractClassTokensFromItem(c)) {
        collectedTokens.add(t);
      }
    }
  }

  for (const alias of targetClass.aliases) {
    if (collectedTokens.has(alias)) {
      return true;
    }
  }

  return false;
};

const findClassBadgeLabel = (
  sub: OptionItem,
  normalizedClasses: NormalizedClass[]
): string => {
  for (const cls of normalizedClasses) {
    if (subjectBelongsToClass(sub, cls)) {
      return cls.name || cls.label;
    }
  }
  if (typeof sub.className === 'string' && sub.className.trim()) {
    return sub.className.trim();
  }
  return '';
};

export const ActionTeacherAssignmentPanel: React.FC<Props> = ({
  teachers,
  classes,
  subjects,
  getSubjectPeriodsPerWeek,
  getSubjectClassNames,
  assignments,
  onChange,
  onSave,
}) => {
  const teacherList = useMemo(
    () => (teachers || []).map((t, i) => ({ id: getId(t, i), label: getLabel(t, i) })),
    [teachers]
  );

  const normalizedClasses: NormalizedClass[] = useMemo(
    () =>
      (classes || []).map((c, i) => {
        const id = getId(c, i);
        const name = String(c?.name ?? c?.title ?? c?.label ?? `Class ${i + 1}`).trim();
        const code = String(c?.code ?? '').trim();
        const label = getLabel(c, i);
        const aliases = new Set<string>(
          [id, c?.id, code, name, c?.title, c?.label]
            .map(normalizeText)
            .filter(Boolean)
        );
        return { id, name, code, label, aliases };
      }),
    [classes]
  );

  const [selectedTeacherId, setSelectedTeacherId] = useState<string>(
    () => teacherList[0]?.id ?? ''
  );
  const [scopeMode, setScopeMode] = useState<SubjectScopeMode>('all');
  const [selectedClassId, setSelectedClassId] = useState<string>(
    () => normalizedClasses[0]?.id ?? ''
  );
  const [classFilterInAllMode, setClassFilterInAllMode] = useState<string>('ALL');
  const [searchQuery, setSearchQuery] = useState<string>('');

  // Subjects staged to be added when clicking "Assign"
  const [stagedToAdd, setStagedToAdd] = useState<Record<string, boolean>>({});
  const [statusMessage, setStatusMessage] = useState<string>('');

  const activeTeacherId = selectedTeacherId || teacherList[0]?.id || '';
  const activeClassId = selectedClassId || normalizedClasses[0]?.id || '';

  const activeClassObj = useMemo(
    () => normalizedClasses.find((c) => c.id === activeClassId),
    [normalizedClasses, activeClassId]
  );

  const assignmentKey = useMemo(
    () =>
      `${activeTeacherId}::${scopeMode}::${
        scopeMode === 'classwise' ? activeClassId : 'ALL'
      }`,
    [activeTeacherId, scopeMode, activeClassId]
  );

  const currentAssignment = useMemo(
    () =>
      assignments.find(
        (a) =>
          a.teacherId === activeTeacherId &&
          a.scopeMode === scopeMode &&
          (scopeMode === 'all' || a.classId === activeClassId)
      ),
    [assignments, activeTeacherId, scopeMode, activeClassId]
  );

  const allMappedSubjects = useMemo(() => {
    return (subjects || []).map((s, i) => {
      const id = getId(s, i);
      const rawId = s?.id !== undefined && s?.id !== null ? String(s.id) : id;

      const helperPeriods = getSubjectPeriodsPerWeek
        ? getSubjectPeriodsPerWeek(rawId) ?? getSubjectPeriodsPerWeek(id)
        : undefined;

      const extractedFromHelper =
        helperPeriods !== undefined &&
        helperPeriods !== null &&
        String(helperPeriods).trim() !== ''
          ? String(helperPeriods).replace(/\D/g, '')
          : '';

      const actualPeriods = extractedFromHelper || extractSubjectPeriods(s);

      const helperClassRaw = getSubjectClassNames
        ? getSubjectClassNames(rawId) ?? getSubjectClassNames(id)
        : undefined;

      const helperClassTokens: string[] = Array.isArray(helperClassRaw)
        ? helperClassRaw.map((item) => normalizeText(item)).filter(Boolean)
        : typeof helperClassRaw === 'string' && helperClassRaw.trim() !== ''
        ? helperClassRaw
            .split(/[,·/|]+/)
            .map((part) => normalizeText(part))
            .filter(Boolean)
        : [];

      const classBadgeFromHelper =
        typeof helperClassRaw === 'string' && helperClassRaw.trim() !== ''
          ? helperClassRaw.trim()
          : Array.isArray(helperClassRaw)
          ? helperClassRaw
              .map((x) => String(x).trim())
              .filter(Boolean)
              .join(', ')
          : '';

      const classBadge = classBadgeFromHelper || findClassBadgeLabel(s, normalizedClasses);

      return {
        id,
        label: getLabel(s, i),
        actualPeriods,
        classBadge,
        helperClassTokens,
        rawSubject: s,
      };
    });
  }, [subjects, getSubjectPeriodsPerWeek, getSubjectClassNames, normalizedClasses]);

  const matchesClassItem = (
    item: {
      rawSubject: OptionItem;
      helperClassTokens: string[];
    },
    targetClass: NormalizedClass | undefined
  ): boolean => {
    if (!targetClass) return true;
    if (subjectBelongsToClass(item.rawSubject, targetClass)) return true;

    for (const token of item.helperClassTokens) {
      if (targetClass.aliases.has(token)) return true;
      for (const alias of targetClass.aliases) {
        if (
          alias &&
          (token === alias ||
            token.includes(` ${alias}`) ||
            token.startsWith(`${alias} `) ||
            token.endsWith(` ${alias}`))
        ) {
          return true;
        }
      }
    }
    return false;
  };

  const scopedSubjects = useMemo(() => {
    if (scopeMode === 'classwise') {
      return allMappedSubjects.filter((item) => matchesClassItem(item, activeClassObj));
    }
    if (classFilterInAllMode === 'ALL') {
      return allMappedSubjects;
    }
    const target = normalizedClasses.find((c) => c.id === classFilterInAllMode);
    return allMappedSubjects.filter((item) => matchesClassItem(item, target));
  }, [allMappedSubjects, scopeMode, activeClassObj, classFilterInAllMode, normalizedClasses]);

  const filteredSubjects = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return scopedSubjects;
    return scopedSubjects.filter(
      (s) =>
        s.label.toLowerCase().includes(q) || s.classBadge.toLowerCase().includes(q)
    );
  }, [scopedSubjects, searchQuery]);

  const isSubjectAssigned = (subId: string): boolean =>
    Boolean(currentAssignment?.subjects?.[subId]?.selected);

  const handleRemoveAssignedSubject = (subId: string) => {
    if (!activeTeacherId || !currentAssignment) return;

    const nextSubjectsMap: Record<string, SubjectPeriodSelection> = {
      ...(currentAssignment.subjects ?? {}),
    };
    delete nextSubjectsMap[subId];

    const otherAssignments = assignments.filter(
      (a) =>
        `${a.teacherId}::${a.scopeMode}::${
          a.scopeMode === 'classwise' ? a.classId || '' : 'ALL'
        }` !== assignmentKey
    );

    const hasAnyAssignedLeft = Object.values(nextSubjectsMap).some((v) => v?.selected);

    const nextAllAssignments = hasAnyAssignedLeft
      ? [
          ...otherAssignments,
          {
            ...currentAssignment,
            subjects: nextSubjectsMap,
          },
        ]
      : otherAssignments;

    onChange(nextAllAssignments);
    if (onSave) {
      onSave(nextAllAssignments);
    }

    setStagedToAdd((prev) => {
      const copy = { ...prev };
      delete copy[subId];
      return copy;
    });
    setStatusMessage('Removed assigned subject.');
  };

  const handleRowActionClick = (subId: string) => {
    setStatusMessage('');
    if (isSubjectAssigned(subId)) {
      handleRemoveAssignedSubject(subId);
      return;
    }
    setStagedToAdd((prev) => ({
      ...prev,
      [subId]: !Boolean(prev[subId]),
    }));
  };

  const unassignedVisibleSubjects = useMemo(
    () => filteredSubjects.filter((s) => !isSubjectAssigned(s.id)),
    [filteredSubjects, currentAssignment]
  );

  const allUnassignedVisibleStaged = useMemo(
    () =>
      unassignedVisibleSubjects.length > 0 &&
      unassignedVisibleSubjects.every((s) => Boolean(stagedToAdd[s.id])),
    [unassignedVisibleSubjects, stagedToAdd]
  );

  const handleToggleSelectAllUnassigned = () => {
    if (unassignedVisibleSubjects.length === 0) return;
    const shouldSelect = !allUnassignedVisibleStaged;
    setStatusMessage('');
    setStagedToAdd((prev) => {
      const next = { ...prev };
      for (const sub of unassignedVisibleSubjects) {
        next[sub.id] = shouldSelect;
      }
      return next;
    });
  };

  const stagedSubjectsList = useMemo(
    () =>
      scopedSubjects.filter(
        (s) => !isSubjectAssigned(s.id) && Boolean(stagedToAdd[s.id])
      ),
    [scopedSubjects, stagedToAdd, currentAssignment]
  );

  const stagedPeriodsSum = useMemo(
    () =>
      stagedSubjectsList.reduce((sum, s) => {
        const n = parseInt(s.actualPeriods || '0', 10);
        return sum + (Number.isNaN(n) ? 0 : n);
      }, 0),
    [stagedSubjectsList]
  );

  const handleClearArea = () => {
    setStagedToAdd({});
    setSearchQuery('');
    setStatusMessage('');
  };

  const handleAssign = () => {
    if (!activeTeacherId) return;

    const chosen = allMappedSubjects.filter(
      (s) => !isSubjectAssigned(s.id) && Boolean(stagedToAdd[s.id])
    );

    if (chosen.length === 0) {
      setStatusMessage('Please add at least one subject before clicking Assign.');
      return;
    }

    const prevSubjectsMap = currentAssignment?.subjects ?? {};
    const nextSubjectsMap: Record<string, SubjectPeriodSelection> = {
      ...prevSubjectsMap,
    };

    for (const sub of chosen) {
      nextSubjectsMap[sub.id] = {
        selected: true,
        periods: sub.actualPeriods || '0',
      };
    }

    const otherAssignments = assignments.filter(
      (a) =>
        `${a.teacherId}::${a.scopeMode}::${
          a.scopeMode === 'classwise' ? a.classId || '' : 'ALL'
        }` !== assignmentKey
    );

    const updatedAssignment: TeacherPeriodAssignment = {
      id: assignmentKey,
      teacherId: activeTeacherId,
      scopeMode,
      classId: scopeMode === 'classwise' ? activeClassId : undefined,
      subjects: nextSubjectsMap,
    };

    const nextAllAssignments = [...otherAssignments, updatedAssignment];
    onChange(nextAllAssignments);
    if (onSave) {
      onSave(nextAllAssignments);
    }

    // Clear area after assigning
    setStagedToAdd({});
    setSearchQuery('');
    setStatusMessage(`Assigned ${chosen.length} subject(s).`);
  };

  const assignedCountInScope = useMemo(
    () => scopedSubjects.filter((s) => isSubjectAssigned(s.id)).length,
    [scopedSubjects, currentAssignment]
  );

  return (
    <div
      style={{
        marginTop: 14,
        border: '1px solid #e2e8f0',
        borderRadius: 12,
        backgroundColor: '#ffffff',
        boxShadow: '0 1px 3px rgba(15, 23, 42, 0.06)',
        overflow: 'hidden',
      }}
    >
      {/* Header Toolbar */}
      <div
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 12,
          padding: '14px 18px',
          borderBottom: '1px solid #e2e8f0',
          backgroundColor: '#f8fafc',
        }}
      >
        <div>
          <div style={{ fontSize: 15, fontWeight: 600, color: '#0f172a' }}>
            Assign Periods
          </div>
          <div style={{ fontSize: 12, color: '#64748b', marginTop: 2 }}>
            To add: {stagedSubjectsList.length} subject
            {stagedSubjectsList.length === 1 ? '' : 's'} · {stagedPeriodsSum} period
            {stagedPeriodsSum === 1 ? '' : 's'}
            {assignedCountInScope > 0 ? ` · Assigned: ${assignedCountInScope}` : ''}
          </div>
        </div>

        <div
          style={{
            display: 'flex',
            flexWrap: 'wrap',
            alignItems: 'center',
            gap: 10,
          }}
        >
          <select
            aria-label="Select Teacher"
            value={activeTeacherId}
            onChange={(e) => {
              setSelectedTeacherId(e.target.value);
              setStagedToAdd({});
              setStatusMessage('');
            }}
            style={{
              height: 36,
              minWidth: 180,
              padding: '0 10px',
              borderRadius: 8,
              border: '1px solid #cbd5e1',
              backgroundColor: '#ffffff',
              color: '#0f172a',
              fontSize: 13,
              fontWeight: 500,
              cursor: 'pointer',
            }}
          >
            {teacherList.length === 0 ? (
              <option value="">No teachers available</option>
            ) : (
              teacherList.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.label}
                </option>
              ))
            )}
          </select>

          <select
            aria-label="Subject Scope Mode"
            value={scopeMode}
            onChange={(e) => {
              setScopeMode(e.target.value as SubjectScopeMode);
              setStagedToAdd({});
              setStatusMessage('');
            }}
            style={{
              height: 36,
              padding: '0 10px',
              borderRadius: 8,
              border: '1px solid #cbd5e1',
              backgroundColor: '#ffffff',
              color: '#0f172a',
              fontSize: 13,
              fontWeight: 500,
              cursor: 'pointer',
            }}
          >
            <option value="all">All Subjects / Classes</option>
            <option value="classwise">Class-wise</option>
          </select>

          {scopeMode === 'all' && (
            <select
              aria-label="Filter by Class"
              value={classFilterInAllMode}
              onChange={(e) => {
                setClassFilterInAllMode(e.target.value);
                setStatusMessage('');
              }}
              style={{
                height: 36,
                minWidth: 150,
                padding: '0 10px',
                borderRadius: 8,
                border: '1px solid #cbd5e1',
                backgroundColor: '#ffffff',
                color: '#0f172a',
                fontSize: 13,
                fontWeight: 500,
                cursor: 'pointer',
              }}
            >
              <option value="ALL">All Classes</option>
              {normalizedClasses.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.label}
                </option>
              ))}
            </select>
          )}

          {scopeMode === 'classwise' && (
            <select
              aria-label="Select Class"
              value={activeClassId}
              onChange={(e) => {
                setSelectedClassId(e.target.value);
                setStagedToAdd({});
                setStatusMessage('');
              }}
              style={{
                height: 36,
                minWidth: 140,
                padding: '0 10px',
                borderRadius: 8,
                border: '1px solid #cbd5e1',
                backgroundColor: '#ffffff',
                color: '#0f172a',
                fontSize: 13,
                fontWeight: 500,
                cursor: 'pointer',
              }}
            >
              {normalizedClasses.length === 0 ? (
                <option value="">No classes available</option>
              ) : (
                normalizedClasses.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.label}
                  </option>
                ))
              )}
            </select>
          )}

          <button
            type="button"
            onClick={handleAssign}
            style={{
              height: 36,
              padding: '0 16px',
              borderRadius: 8,
              border: 'none',
              backgroundColor: '#0f172a',
              color: '#ffffff',
              fontSize: 13,
              fontWeight: 600,
              cursor: 'pointer',
            }}
          >
            Assign
          </button>
        </div>
      </div>

      {/* Search & Bulk Bar */}
      <div
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 10,
          padding: '10px 18px',
          borderBottom: '1px solid #f1f5f9',
          backgroundColor: '#ffffff',
        }}
      >
        <input
          type="text"
          value={searchQuery}
          onChange={(e) => setSearchQuery(e.target.value)}
          placeholder="Search subjects..."
          aria-label="Search subjects"
          style={{
            height: 32,
            minWidth: 220,
            padding: '0 10px',
            borderRadius: 7,
            border: '1px solid #e2e8f0',
            backgroundColor: '#f8fafc',
            color: '#0f172a',
            fontSize: 13,
            outline: 'none',
          }}
        />

        <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}>
          {unassignedVisibleSubjects.length > 0 && (
            <button
              type="button"
              onClick={handleToggleSelectAllUnassigned}
              style={{
                height: 32,
                padding: '0 12px',
                borderRadius: 7,
                border: '1px solid #cbd5e1',
                backgroundColor: allUnassignedVisibleStaged ? '#1d4ed8' : '#f8fafc',
                color: allUnassignedVisibleStaged ? '#ffffff' : '#0f172a',
                fontSize: 12,
                fontWeight: 500,
                cursor: 'pointer',
              }}
            >
              {allUnassignedVisibleStaged
                ? `Unstage All (${unassignedVisibleSubjects.length})`
                : `Add All (${unassignedVisibleSubjects.length})`}
            </button>
          )}

          {(stagedSubjectsList.length > 0 || searchQuery.trim() !== '') && (
            <button
              type="button"
              onClick={handleClearArea}
              style={{
                height: 32,
                padding: '0 12px',
                borderRadius: 7,
                border: '1px solid #e2e8f0',
                backgroundColor: '#ffffff',
                color: '#475569',
                fontSize: 12,
                fontWeight: 500,
                cursor: 'pointer',
              }}
            >
              Clear
            </button>
          )}
        </div>
      </div>

      {statusMessage && (
        <div
          style={{
            padding: '8px 18px',
            fontSize: 12,
            fontWeight: 500,
            color: '#0f172a',
            backgroundColor: '#f1f5f9',
            borderBottom: '1px solid #e2e8f0',
          }}
        >
          {statusMessage}
        </div>
      )}

      {/* Subjects List Grid */}
      <div
        style={{
          maxHeight: 380,
          overflowY: 'auto',
          padding: '14px 18px',
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fill, minmax(290px, 1fr))',
          gap: 10,
        }}
      >
        {filteredSubjects.length === 0 ? (
          <div
            style={{
              gridColumn: '1 / -1',
              padding: '24px 12px',
              textAlign: 'center',
              fontSize: 13,
              color: '#64748b',
            }}
          >
            {scopeMode === 'classwise'
              ? 'No subjects found for the selected class.'
              : 'No matching subjects found.'}
          </div>
        ) : (
          filteredSubjects.map((sub) => {
            const assigned = isSubjectAssigned(sub.id);
            const isStaged = !assigned && Boolean(stagedToAdd[sub.id]);
            const periodsText = sub.actualPeriods || '0';

            // Button color & text:
            // Assigned subject -> "Remove" (Red tone)
            // Unassigned subject -> "Add" (Blue tone; deeper blue when staged before Assign)
            const actionLabel = assigned ? 'Remove' : isStaged ? 'Added' : 'Add';

            const buttonStyle: React.CSSProperties = assigned
              ? {
                  height: 28,
                  padding: '0 10px',
                  borderRadius: 6,
                  border: '1px solid #fca5a5',
                  backgroundColor: '#dc2626',
                  color: '#ffffff',
                  fontSize: 12,
                  fontWeight: 600,
                  cursor: 'pointer',
                  flexShrink: 0,
                }
              : isStaged
              ? {
                  height: 28,
                  padding: '0 10px',
                  borderRadius: 6,
                  border: '1px solid #1d4ed8',
                  backgroundColor: '#1d4ed8',
                  color: '#ffffff',
                  fontSize: 12,
                  fontWeight: 600,
                  cursor: 'pointer',
                  flexShrink: 0,
                }
              : {
                  height: 28,
                  padding: '0 10px',
                  borderRadius: 6,
                  border: '1px solid #93c5fd',
                  backgroundColor: '#eff6ff',
                  color: '#1d4ed8',
                  fontSize: 12,
                  fontWeight: 600,
                  cursor: 'pointer',
                  flexShrink: 0,
                };

            return (
              <div
                key={sub.id}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 8,
                  padding: '9px 12px',
                  borderRadius: 9,
                  border: assigned
                    ? '1px solid #fecaca'
                    : isStaged
                    ? '1px solid #93c5fd'
                    : '1px solid #e2e8f0',
                  backgroundColor: assigned
                    ? '#fff5f5'
                    : isStaged
                    ? '#f8fafc'
                    : '#ffffff',
                }}
              >
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 8,
                    minWidth: 0,
                    flex: 1,
                  }}
                >
                  <button
                    type="button"
                    onClick={() => handleRowActionClick(sub.id)}
                    style={buttonStyle}
                  >
                    {actionLabel}
                  </button>

                  <span
                    title={sub.label}
                    style={{
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      whiteSpace: 'nowrap',
                      fontSize: 13,
                      fontWeight: assigned || isStaged ? 600 : 400,
                      color: '#0f172a',
                    }}
                  >
                    {sub.label}
                    {sub.classBadge && (
                      <span
                        style={{
                          marginLeft: 6,
                          fontSize: 11,
                          color: '#64748b',
                          fontWeight: 500,
                        }}
                      >
                        · {sub.classBadge}
                      </span>
                    )}
                  </span>
                </div>

                {/* Read-only / non-editable periods/wk */}
                <div
                  aria-label={`${sub.label} periods per week`}
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    minWidth: 66,
                    height: 28,
                    padding: '0 8px',
                    borderRadius: 6,
                    border: '1px solid #e2e8f0',
                    backgroundColor: '#f8fafc',
                    color: '#334155',
                    fontSize: 12,
                    fontWeight: 600,
                    userSelect: 'none',
                    flexShrink: 0,
                  }}
                >
                  {periodsText} periods
                </div>
              </div>
            );
          })
        )}
      </div>
    </div>
  );
};

export default ActionTeacherAssignmentPanel;