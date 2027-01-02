import React from 'react';
import { formatTimeRange12h } from '../periods/periodClassRules';
import type { Institution, PeriodDefinition, TimetableSlot } from '../types/timetable';

type WorkingDay = Institution['config']['workingDays'][number];

interface TimetableResultSectionProps {
  institution: Institution;
  status: string;
  slotsCount: number;
  slotsByDayPeriod: Map<string, TimetableSlot[]>;
  getPeriodKey: (period: PeriodDefinition, idx: number) => string;
  getDisabledDaysForPeriod: (periodKey: string) => WorkingDay[];
}

export default function TimetableResultSection({
  institution,
  status,
  slotsCount,
  slotsByDayPeriod,
  getPeriodKey,
  getDisabledDaysForPeriod,
}: TimetableResultSectionProps): React.ReactElement {
  return (
    <section className="generator-section">
      <div className="section-header-bar">
        <h2 className="section-heading">Generated Timetable</h2>
        <span style={{ fontSize: 12, color: '#475569' }}>
          Status: {status} · Placed: {slotsCount}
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
              {institution.config.periods.map((period, pIdx) => {
                const pKey = getPeriodKey(period, pIdx);
                const disabledDays = getDisabledDaysForPeriod(pKey);
                return (
                  <tr key={`${pIdx}_${period.label}`}>
                    <td>
                      <strong>{period.label}</strong>
                      <div style={{ fontSize: 11, color: '#64748b' }}>
                        {formatTimeRange12h(period.startTime, period.endTime)}
                      </div>
                    </td>
                    {institution.config.workingDays.map((day) => {
                      if (disabledDays.includes(day)) {
                        return (
                          <td
                            key={day}
                            style={{
                              background: '#fef2f2',
                              color: '#991b1b',
                              fontWeight: 600,
                            }}
                          >
                            —
                          </td>
                        );
                      }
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
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}