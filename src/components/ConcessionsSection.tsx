import React, { useMemo, useState } from 'react';
import { formatTimeRange12h } from '../periods/periodClassRules';
import type { Institution, Teacher } from '../types/timetable';

type WorkingDay = Institution['config']['workingDays'][number];

interface ConcessionsSectionProps {
  draft: Institution;
  onStageDraft: (updater: (prev: Institution) => Institution, msg?: string) => void;
  onTriggerShake: (msg: string) => void;
}

function clampLimit(val: unknown, min: number, max: number, fallback: number): number {
  const n = Number(val);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.round(n)));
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

function isTeacherDayDisabled(
  teacher: Teacher,
  dayIndex: number,
  periodsCount: number,
): boolean {
  if (periodsCount <= 0) return false;
  const row = teacher.availability?.[dayIndex];
  if (!Array.isArray(row) || row.length === 0) return false;
  return row.every((val) => val === false);
}

export default function ConcessionsSection({
  draft,
  onStageDraft,
  onTriggerShake,
}: ConcessionsSectionProps): React.ReactElement {
  const [editOpen, setEditOpen] = useState<boolean>(false);
  const [selectedTeacherId, setSelectedTeacherId] = useState<string>('');
  const [daySelect, setDaySelect] = useState<string>('');
  const [periodSelect, setPeriodSelect] = useState<string>('');

  const activeTeacher = useMemo(
    () => draft.teachers.find((t) => t.id === selectedTeacherId) ?? null,
    [draft.teachers, selectedTeacherId],
  );

  const disabledSlots = useMemo(() => {
    if (!activeTeacher) return [];
    const pCount = draft.config.periods.length;
    const dCount = draft.config.workingDays.length;
    const items: {
      day: WorkingDay;
      dayIndex: number;
      periodIndex: number;
      periodLabel: string;
    }[] = [];
    for (let dIdx = 0; dIdx < dCount; dIdx++) {
      const day = draft.config.workingDays[dIdx];
      for (let pIdx = 0; pIdx < pCount; pIdx++) {
        if (activeTeacher.availability?.[dIdx]?.[pIdx] === false) {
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
  }, [activeTeacher, draft.config.workingDays, draft.config.periods]);

  const setDayDisabledState = (
    teacherId: string,
    dayIndex: number,
    disabled: boolean,
  ): void => {
    onStageDraft((prev) => {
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
    }, disabled ? 'Full day disabled in draft — click Save.' : 'Day enabled in draft — click Save.');
  };

  const setPeriodOnDayState = (
    teacherId: string,
    dayIndex: number,
    periodIndex: number,
    available: boolean,
  ): void => {
    onStageDraft((prev) => {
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

  if (draft.teachers.length === 0) {
    return (
      <div className="empty-action-notice" role="status">
        <span className="empty-action-dot" aria-hidden="true" />
        <span>Nothing to configure — no teachers added yet.</span>
      </div>
    );
  }

  return (
    <div>
      <div className="mode-bar">
        <button
          type="button"
          onClick={() => {
            setEditOpen((prev) => {
              const next = !prev;
              if (next && !selectedTeacherId && draft.teachers[0]) {
                setSelectedTeacherId(draft.teachers[0].id);
              }
              return next;
            });
          }}
          className={`btn-mode ${editOpen ? 'active-edit' : ''}`}
        >
          Edit
        </button>
      </div>

      {editOpen && (
        <div className="concession-editor-panel">
          <div className="action-form">
            <select
              value={selectedTeacherId}
              onChange={(e) => setSelectedTeacherId(e.target.value)}
              aria-label="Select teacher for concession"
              className="field-select"
              style={{ minWidth: 220 }}
            >
              <option value="">Select teacher</option>
              {draft.teachers.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name} ({t.code})
                </option>
              ))}
            </select>
          </div>

          {activeTeacher ? (
            <>
              <div className="concession-limits-row">
                <label className="concession-field-box">
                  <span>Max / Day</span>
                  <input
                    type="number"
                    min={0}
                    max={20}
                    value={activeTeacher.maxPeriodsPerDay}
                    onChange={(e) => {
                      const val = clampLimit(e.target.value, 0, 20, 6);
                      onStageDraft((prev) => ({
                        ...prev,
                        teachers: prev.teachers.map((item) =>
                          item.id === activeTeacher.id
                            ? { ...item, maxPeriodsPerDay: val }
                            : item,
                        ),
                      }));
                    }}
                    className="field-input"
                  />
                </label>

                <label className="concession-field-box">
                  <span>Max / Week</span>
                  <input
                    type="number"
                    min={0}
                    max={80}
                    value={activeTeacher.maxPeriodsPerWeek}
                    onChange={(e) => {
                      const val = clampLimit(e.target.value, 0, 80, 30);
                      onStageDraft((prev) => ({
                        ...prev,
                        teachers: prev.teachers.map((item) =>
                          item.id === activeTeacher.id
                            ? { ...item, maxPeriodsPerWeek: val }
                            : item,
                        ),
                      }));
                    }}
                    className="field-input"
                  />
                </label>

                <label className="concession-field-box">
                  <span>Max Continuous (Consecutive Limit)</span>
                  <input
                    type="number"
                    min={1}
                    max={10}
                    value={activeTeacher.maxConsecutivePeriods}
                    onChange={(e) => {
                      const val = clampLimit(e.target.value, 1, 10, 3);
                      onStageDraft((prev) => ({
                        ...prev,
                        teachers: prev.teachers.map((item) =>
                          item.id === activeTeacher.id
                            ? { ...item, maxConsecutivePeriods: val }
                            : item,
                        ),
                      }));
                    }}
                    className="field-input"
                  />
                </label>
              </div>

              <div className="concession-sub-block">
                <span className="concession-sub-title">
                  Disable Specific Period on a Day or Disable Entire Day
                </span>

                <div className="action-form">
                  <select
                    value={daySelect}
                    onChange={(e) => setDaySelect(e.target.value)}
                    aria-label="Select day"
                    className="field-select"
                  >
                    <option value="">Select day</option>
                    {draft.config.workingDays.map((day) => (
                      <option key={day} value={day}>
                        {day}
                      </option>
                    ))}
                  </select>

                  <select
                    value={periodSelect}
                    onChange={(e) => setPeriodSelect(e.target.value)}
                    aria-label="Select period"
                    className="field-select"
                  >
                    <option value="">Select period</option>
                    {draft.config.periods.map((per, idx) => (
                      <option key={`${idx}_${per.label}`} value={String(idx)}>
                        {per.label} ({formatTimeRange12h(per.startTime, per.endTime)})
                      </option>
                    ))}
                  </select>

                  <button
                    type="button"
                    onClick={() => {
                      const dIdx = draft.config.workingDays.findIndex((d) => d === daySelect);
                      const pIdx = Number(periodSelect);
                      if (dIdx < 0) {
                        onTriggerShake('Please select a day first.');
                        return;
                      }
                      if (
                        !Number.isInteger(pIdx) ||
                        pIdx < 0 ||
                        pIdx >= draft.config.periods.length
                      ) {
                        onTriggerShake('Please select a period first.');
                        return;
                      }
                      setPeriodOnDayState(activeTeacher.id, dIdx, pIdx, false);
                    }}
                    className="btn-mode active-edit"
                  >
                    Disable Period on Day
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      const dIdx = draft.config.workingDays.findIndex((d) => d === daySelect);
                      if (dIdx < 0) {
                        onTriggerShake('Please select a day to disable.');
                        return;
                      }
                      setDayDisabledState(activeTeacher.id, dIdx, true);
                    }}
                    className="btn-mode active-remove"
                  >
                    Disable Entire Day
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      const dIdx = draft.config.workingDays.findIndex((d) => d === daySelect);
                      if (dIdx < 0) {
                        onTriggerShake('Please select a day to enable.');
                        return;
                      }
                      setDayDisabledState(activeTeacher.id, dIdx, false);
                    }}
                    className="btn-tab"
                  >
                    Enable Day
                  </button>
                </div>

                {disabledSlots.length > 0 && (
                  <div className="period-day-chips" style={{ marginTop: 4 }}>
                    {disabledSlots.map((item) => (
                      <span
                        key={`${item.day}_${item.periodIndex}`}
                        className="disabled-rule-pill"
                      >
                        {item.day} · {item.periodLabel} Off
                        <button
                          type="button"
                          onClick={() =>
                            setPeriodOnDayState(
                              activeTeacher.id,
                              item.dayIndex,
                              item.periodIndex,
                              true,
                            )
                          }
                          className="disabled-rule-remove"
                          title="Re-enable this period on this day"
                        >
                          ✕
                        </button>
                      </span>
                    ))}
                  </div>
                )}
              </div>
            </>
          ) : (
            <div className="empty-action-notice" role="status">
              <span className="empty-action-dot" aria-hidden="true" />
              <span>Select a teacher from the dropdown to edit concessions.</span>
            </div>
          )}
        </div>
      )}

      <div className="adv-grid">
        {draft.teachers.map((t) => {
          const pCount = draft.config.periods.length;
          const offDaysCount = draft.config.workingDays.filter((_, dIdx) =>
            isTeacherDayDisabled(t, dIdx, pCount),
          ).length;
          return (
            <div key={t.id} className="adv-card">
              <strong>
                {t.name} ({t.code})
              </strong>
              <div style={{ fontSize: 12, color: '#334155' }}>
                Max / Day: <strong>{t.maxPeriodsPerDay}</strong> · Max / Week:{' '}
                <strong>{t.maxPeriodsPerWeek}</strong>
              </div>
              <div style={{ fontSize: 12, color: '#334155' }}>
                Max Continuous (Consecutive Limit):{' '}
                <strong>{t.maxConsecutivePeriods}</strong>
                {offDaysCount > 0 ? ` · Off Days: ${offDaysCount}` : ''}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}