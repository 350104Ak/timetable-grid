import React, { useState } from 'react';
import type { ClassGroup, Subject, Teacher } from '../types/timetable';

export type SubjectScopeMode = 'all' | 'class';

export interface SubjectPeriodSelection {
  checked: boolean;
  periods: number;
}

export interface TeacherPeriodAssignment {
  id: string;
  teacherId: string;
  scope: SubjectScopeMode;
  classId: string;
  subjects: Record<string, SubjectPeriodSelection>;
}

interface Props {
  teachers: Teacher[];
  classes: ClassGroup[];
  subjects: Subject[];
  assignments: TeacherPeriodAssignment[];
  onChange: React.Dispatch<React.SetStateAction<TeacherPeriodAssignment[]>>;
}

export const ActionTeacherAssignmentPanel: React.FC<Props> = ({ teachers, classes, subjects, assignments, onChange }) => {
  const [teacherId, setTeacherId] = useState<string>(teachers[0]?.id ?? '');
  const [scope, setScope] = useState<SubjectScopeMode>('all');
  const [classId, setClassId] = useState<string>(classes[0]?.id ?? '');
  const [rows, setRows] = useState<Record<string, SubjectPeriodSelection>>(() => {
    const init: Record<string, SubjectPeriodSelection> = {};
    subjects.forEach((sub, idx) => {
      init[sub.id] = { checked: idx === 0, periods: 3 };
    });
    return init;
  });

  const toggleSubject = (subId: string) => {
    setRows((prev) => {
      const cur = prev[subId] ?? { checked: false, periods: 3 };
      return { ...prev, [subId]: { ...cur, checked: !cur.checked } };
    });
  };

  const changePeriods = (subId: string, val: number) => {
    const safe = Number.isFinite(val) && val >= 1 ? Math.floor(val) : 1;
    setRows((prev) => {
      const cur = prev[subId] ?? { checked: true, periods: 3 };
      return { ...prev, [subId]: { ...cur, periods: safe } };
    });
  };

  const handleSaveAssignment = () => {
    const activeTeacher = teacherId || teachers[0]?.id || '';
    const activeClass = scope === 'class' ? (classId || classes[0]?.id || '') : '';
    const chosen: Record<string, SubjectPeriodSelection> = {};
    Object.entries(rows).forEach(([k, v]) => {
      if (v.checked) chosen[k] = { checked: true, periods: v.periods || 1 };
    });
    if (!activeTeacher || Object.keys(chosen).length === 0) return;
    onChange((prev) => [
      ...prev,
      {
        id: String(Date.now()),
        teacherId: activeTeacher,
        scope,
        classId: activeClass,
        subjects: chosen,
      },
    ]);
  };

  return (
    <div className="action-form" style={{ flexDirection: 'column', alignItems: 'stretch', gap: 12, marginTop: 12 }}>
      <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
        <select aria-label="Select teacher" className="field-select" value={teacherId || teachers[0]?.id || ''} onChange={(e) => setTeacherId(e.target.value)}>
          <option value="">Select teacher</option>
          {teachers.map((t) => (
            <option key={t.id} value={t.id}>{t.name} ({t.code})</option>
          ))}
        </select>
        <select aria-label="Subject scope" className="field-select" value={scope} onChange={(e) => setScope(e.target.value as SubjectScopeMode)}>
          <option value="all">All Subjects / Classes</option>
          <option value="class">Class-wise</option>
        </select>
        {scope === 'class' && (
          <select aria-label="Select class" className="field-select" value={classId || classes[0]?.id || ''} onChange={(e) => setClassId(e.target.value)}>
            <option value="">Select class</option>
            {classes.map((c) => (
              <option key={c.id} value={c.id}>{c.name}</option>
            ))}
          </select>
        )}
      </div>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
        {subjects.map((sub) => {
          const item = rows[sub.id] ?? { checked: false, periods: 3 };
          return (
            <label key={sub.id} style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
              <input type="checkbox" checked={item.checked} onChange={() => toggleSubject(sub.id)} />
              <span>{sub.name} ({sub.code})</span>
              <input type="number" min={1} max={40} className="field-input" style={{ width: 80 }} value={item.periods} onChange={(e) => changePeriods(sub.id, Number(e.target.value))} />
              <span>periods</span>
            </label>
          );
        })}
      </div>
      <div>
        <button type="button" className="btn-mode active-add" onClick={handleSaveAssignment}>Assign Periods</button>
      </div>
      {assignments.length > 0 && (
        <div style={{ fontSize: 13 }}>
          {assignments.map((a) => {
            const tName = teachers.find((x) => x.id === a.teacherId)?.name ?? a.teacherId;
            const cName = a.scope === 'class' ? (classes.find((x) => x.id === a.classId)?.name ?? a.classId) : 'All';
            const summary = Object.entries(a.subjects).map(([sid, sp]) => {
              const sName = subjects.find((x) => x.id === sid)?.name ?? sid;
              return sName + ' (' + sp.periods + ')';
            }).join(', ');
            return <div key={a.id}>{tName} [{cName}]: {summary}</div>;
          })}
        </div>
      )}
    </div>
  );
};
