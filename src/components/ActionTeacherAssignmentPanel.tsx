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
  classes?: Array<string | number | { id?: string | number }>;
}

interface Props {
  teachers: OptionItem[];
  classes: OptionItem[];
  subjects: OptionItem[];
  assignments: TeacherPeriodAssignment[];
  onChange: (next: TeacherPeriodAssignment[]) => void;
}

const getId = (item: OptionItem, idx: number): string =>
  String(item?.id ?? item?.code ?? item?.name ?? idx);

const getLabel = (item: OptionItem, idx: number): string => {
  const base = item?.name ?? item?.title ?? item?.label ?? `Item ${idx + 1}`;
  const suffix = item?.code ? ` (${item.code})` : '';
  return `${base}${suffix}`;
};

const subjectBelongsToClass = (sub: OptionItem, targetClassId: string): boolean => {
  if (!targetClassId) return true;

  if (sub.classId !== undefined && sub.classId !== null && String(sub.classId) !== '') {
    return String(sub.classId) === targetClassId;
  }

  if (Array.isArray(sub.classIds) && sub.classIds.length > 0) {
    return sub.classIds.some((cid) => String(cid) === targetClassId);
  }

  if (Array.isArray(sub.classes) && sub.classes.length > 0) {
    return sub.classes.some((c) => {
      if (typeof c === 'string' || typeof c === 'number') {
        return String(c) === targetClassId;
      }
      return c?.id !== undefined && String(c.id) === targetClassId;
    });
  }

  return false;
};

export const ActionTeacherAssignmentPanel: React.FC<Props> = ({
  teachers,
  classes,
  subjects,
  assignments,
  onChange,
}) => {
  const teacherList = useMemo(
    () => (teachers || []).map((t, i) => ({ id: getId(t, i), label: getLabel(t, i) })),
    [teachers]
  );

  const classList = useMemo(
    () => (classes || []).map((c, i) => ({ id: getId(c, i), label: getLabel(c, i) })),
    [classes]
  );

  const [selectedTeacherId, setSelectedTeacherId] = useState<string>(
    () => teacherList[0]?.id ?? ''
  );
  const [scopeMode, setScopeMode] = useState<SubjectScopeMode>('all');
  const [selectedClassId, setSelectedClassId] = useState<string>(
    () => classList[0]?.id ?? ''
  );
  const [searchQuery, setSearchQuery] = useState<string>('');

  const activeTeacherId = selectedTeacherId || teacherList[0]?.id || '';
  const activeClassId = selectedClassId || classList[0]?.id || '';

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

  const scopedSubjects = useMemo(() => {
    const rawList = subjects || [];
    const baseList =
      scopeMode === 'classwise'
        ? rawList.filter((s) => subjectBelongsToClass(s, activeClassId))
        : rawList;

    return baseList.map((s, i) => ({
      id: getId(s, i),
      label: getLabel(s, i),
    }));
  }, [subjects, scopeMode, activeClassId]);

  const filteredSubjects = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return scopedSubjects;
    return scopedSubjects.filter((s) => s.label.toLowerCase().includes(q));
  }, [scopedSubjects, searchQuery]);

  const upsertSubjects = (
    updater: (
      prev: Record<string, SubjectPeriodSelection>
    ) => Record<string, SubjectPeriodSelection>
  ) => {
    if (!activeTeacherId) return;
    const baseSubjects = currentAssignment?.subjects ?? {};
    const nextSubjects = updater(baseSubjects);

    const filtered = assignments.filter(
      (a) =>
        `${a.teacherId}::${a.scopeMode}::${
          a.scopeMode === 'classwise' ? a.classId || '' : 'ALL'
        }` !== assignmentKey
    );

    onChange([
      ...filtered,
      {
        id: assignmentKey,
        teacherId: activeTeacherId,
        scopeMode,
        classId: scopeMode === 'classwise' ? activeClassId : undefined,
        subjects: nextSubjects,
      },
    ]);
  };

  const toggleSubject = (subId: string) => {
    upsertSubjects((prev) => {
      const cur = prev[subId] ?? { selected: false, periods: '' };
      return {
        ...prev,
        [subId]: {
          ...cur,
          selected: !cur.selected,
        },
      };
    });
  };

  const changePeriods = (subId: string, rawValue: string) => {
    const digitsOnly = rawValue.replace(/\D/g, '');
    upsertSubjects((prev) => {
      const cur = prev[subId] ?? { selected: true, periods: '' };
      return {
        ...prev,
        [subId]: {
          selected: digitsOnly !== '' ? true : cur.selected,
          periods: digitsOnly,
        },
      };
    });
  };

  const selectedCount = useMemo(
    () =>
      scopedSubjects.filter((s) => Boolean(currentAssignment?.subjects?.[s.id]?.selected))
        .length,
    [scopedSubjects, currentAssignment]
  );

  const totalAssignedPeriods = useMemo(
    () =>
      scopedSubjects.reduce((sum, s) => {
        const entry = currentAssignment?.subjects?.[s.id];
        if (!entry?.selected) return sum;
        const n = parseInt(entry.periods, 10);
        return sum + (Number.isNaN(n) ? 0 : n);
      }, 0),
    [scopedSubjects, currentAssignment]
  );

  const handleClearSelections = () => {
    upsertSubjects((prev) => {
      const next: Record<string, SubjectPeriodSelection> = {};
      for (const [k, v] of Object.entries(prev)) {
        next[k] = { ...v, selected: false };
      }
      return next;
    });
  };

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
            {selectedCount} subject{selectedCount === 1 ? '' : 's'} selected ·{' '}
            {totalAssignedPeriods} period{totalAssignedPeriods === 1 ? '' : 's'}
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
            onChange={(e) => setSelectedTeacherId(e.target.value)}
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
            onChange={(e) => setScopeMode(e.target.value as SubjectScopeMode)}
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

          {scopeMode === 'classwise' && (
            <select
              aria-label="Select Class"
              value={activeClassId}
              onChange={(e) => setSelectedClassId(e.target.value)}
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
              {classList.length === 0 ? (
                <option value="">No classes available</option>
              ) : (
                classList.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.label}
                  </option>
                ))
              )}
            </select>
          )}
        </div>
      </div>

      {/* Search & Clear Bar */}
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

        {selectedCount > 0 && (
          <button
            type="button"
            onClick={handleClearSelections}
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
            Clear selection ({selectedCount})
          </button>
        )}
      </div>

      {/* Subjects List Grid */}
      <div
        style={{
          maxHeight: 380,
          overflowY: 'auto',
          padding: '14px 18px',
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fill, minmax(265px, 1fr))',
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
            const entry = currentAssignment?.subjects?.[sub.id] ?? {
              selected: false,
              periods: '',
            };
            const isChecked = Boolean(entry.selected);

            return (
              <div
                key={sub.id}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 10,
                  padding: '9px 12px',
                  borderRadius: 9,
                  border: isChecked ? '1px solid #0f172a' : '1px solid #e2e8f0',
                  backgroundColor: isChecked ? '#f8fafc' : '#ffffff',
                }}
              >
                <label
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 9,
                    cursor: 'pointer',
                    fontSize: 13,
                    fontWeight: isChecked ? 600 : 400,
                    color: '#0f172a',
                    margin: 0,
                    flex: 1,
                    minWidth: 0,
                  }}
                >
                  <input
                    type="checkbox"
                    checked={isChecked}
                    onChange={() => toggleSubject(sub.id)}
                    style={{
                      width: 15,
                      height: 15,
                      cursor: 'pointer',
                      accentColor: '#0f172a',
                    }}
                  />
                  <span
                    style={{
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      whiteSpace: 'nowrap',
                    }}
                    title={sub.label}
                  >
                    {sub.label}
                  </span>
                </label>

                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 6,
                    flexShrink: 0,
                  }}
                >
                  <input
                    type="text"
                    inputMode="numeric"
                    aria-label={`${sub.label} periods`}
                    placeholder="0"
                    value={entry.periods}
                    onChange={(e) => changePeriods(sub.id, e.target.value)}
                    style={{
                      width: 54,
                      height: 30,
                      padding: '0 6px',
                      borderRadius: 6,
                      border: '1px solid #cbd5e1',
                      backgroundColor: '#ffffff',
                      color: '#0f172a',
                      fontSize: 13,
                      fontWeight: 500,
                      textAlign: 'center',
                    }}
                  />
                  <span style={{ fontSize: 12, color: '#64748b' }}>periods</span>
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