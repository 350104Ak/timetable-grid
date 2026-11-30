import React, { useMemo } from 'react';
import type { Institution, PeriodDefinition } from '../types/timetable';

type WorkingDay = Institution['config']['workingDays'][number];
export type ListTab = 'classes' | 'teachers' | 'subjects' | 'days' | 'periods';

const ALL_DAYS: WorkingDay[] = [
  'Monday',
  'Tuesday',
  'Wednesday',
  'Thursday',
  'Friday',
  'Saturday',
  'Sunday',
];

interface ListDetailsSectionProps {
  institution: Institution;
  activeTab: ListTab;
  onSelectTab: (tab: ListTab) => void;
  getPeriodKey: (period: PeriodDefinition, idx: number) => string;
  getDisabledDaysForPeriod: (periodKey: string) => WorkingDay[];
  getSubjectPeriodsPerWeek: (subjectId: string) => number;
  getSubjectClassNames: (subjectId: string) => string;
}

export default function ListDetailsSection({
  institution,
  activeTab,
  onSelectTab,
  getPeriodKey,
  getDisabledDaysForPeriod,
  getSubjectPeriodsPerWeek,
  getSubjectClassNames,
}: ListDetailsSectionProps): React.ReactElement {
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

  const tabs: { id: ListTab; label: string }[] = [
    { id: 'classes', label: `Classes (${institution.classes.length})` },
    { id: 'teachers', label: `Teachers (${institution.teachers.length})` },
    { id: 'subjects', label: `Subjects (${institution.subjects.length})` },
    { id: 'days', label: `Days (${institution.config.workingDays.length})` },
    { id: 'periods', label: `Periods (${teachingPeriodsCount})` },
  ];

  return (
    <section className="generator-section">
      <div className="section-header-bar">
        <h2 className="section-heading">List / Details</h2>
        <div className="tab-row">
          {tabs.map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => onSelectTab(t.id)}
              className={`btn-tab ${activeTab === t.id ? 'active' : ''}`}
            >
              {t.label}
            </button>
          ))}
        </div>
      </div>

      {activeTab === 'classes' && (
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

      {activeTab === 'teachers' && (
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

      {activeTab === 'subjects' && (
        <div className="card-grid">
          {institution.subjects.length === 0 ? (
            <div style={{ fontSize: 13, color: '#64748b' }}>No subjects added yet.</div>
          ) : (
            institution.subjects.map((s) => {
              const assignedClasses = getSubjectClassNames(s.id);
              return (
                <div key={s.id} className="item-card">
                  <div>
                    <strong>
                      {s.name} ({s.code})
                    </strong>
                    <div style={{ fontSize: 11, color: '#475569' }}>
                      {getSubjectPeriodsPerWeek(s.id)} periods/wk
                      {assignedClasses ? ` · ${assignedClasses}` : ''}
                    </div>
                  </div>
                </div>
              );
            })
          )}
        </div>
      )}

      {activeTab === 'days' && (
        <div className="days-grid">
          {ALL_DAYS.map((d) => {
            const active = institution.config.workingDays.includes(d);
            return (
              <div key={d} className={`day-toggle-btn ${active ? 'active-day' : 'leave-day'}`}>
                <span>{d}</span>
                <span>{active ? 'Class Day' : 'Leave / Off'}</span>
              </div>
            );
          })}
        </div>
      )}

      {activeTab === 'periods' && (
        <div className="period-list">
          {visibleListPeriods.length === 0 ? (
            <div style={{ fontSize: 13, color: '#64748b' }}>No periods added yet.</div>
          ) : (
            visibleListPeriods.map(({ period: p, idx }) => {
              const pKey = getPeriodKey(p, idx);
              const disabledDays = getDisabledDaysForPeriod(pKey);
              return (
                <div key={`${p.index}_${p.label}`} className="period-row">
                  <div className="period-row-top">
                    <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                      <strong>{p.label}</strong>
                      <span className="badge-teaching">Teaching</span>
                    </div>
                    <span style={{ fontSize: 13, color: '#334155' }}>
                      {p.startTime} - {p.endTime}
                    </span>
                  </div>
                  {disabledDays.length > 0 && (
                    <div style={{ fontSize: 11, color: '#b91c1c', fontWeight: 600 }}>
                      Unselected / Off on: {disabledDays.join(', ')}
                    </div>
                  )}
                </div>
              );
            })
          )}
        </div>
      )}
    </section>
  );
}