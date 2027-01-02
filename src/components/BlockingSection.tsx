import React, { useMemo, useState } from 'react';
import { formatTimeRange12h } from '../periods/periodClassRules';
import type { Institution, LessonAllocation } from '../types/timetable';

type WorkingDay = Institution['config']['workingDays'][number];
type BlockSizeValue = LessonAllocation['blockSize'];
export type BlockingScope = 'teacher' | 'subject';

export interface PeriodAssignmentRule {
  id: string;
  scope: BlockingScope;
  targetId: string;
  day: WorkingDay | 'ALL';
  periodIndex: number;
}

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

interface BlockingSectionProps {
  draft: Institution;
  onStageDraft: (updater: (prev: Institution) => Institution, msg?: string) => void;
  onTriggerShake: (msg: string) => void;
}

function toBlockSize(val: unknown): BlockSizeValue {
  const n = Number(val);
  if (!Number.isFinite(n)) return 1 as BlockSizeValue;
  return Math.min(3, Math.max(1, Math.round(n))) as BlockSizeValue;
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

export function readPeriodAssignmentRules(inst: Institution): PeriodAssignmentRule[] {
  const rec = inst.config as unknown as Record<string, unknown>;
  const raw = rec.periodAssignmentRules;
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
    .map((item, idx) => {
      const scope: BlockingScope = item.scope === 'subject' ? 'subject' : 'teacher';
      const rawDay = String(item.day ?? 'ALL');
      const day: WorkingDay | 'ALL' =
        rawDay === 'ALL' || !ALL_DAYS.includes(rawDay as WorkingDay)
          ? 'ALL'
          : (rawDay as WorkingDay);
      const periodIndex =
        typeof item.periodIndex === 'number' && Number.isInteger(item.periodIndex)
          ? item.periodIndex
          : 0;
      return {
        id: typeof item.id === 'string' && item.id ? item.id : `rule_${idx}`,
        scope,
        targetId: String(item.targetId ?? ''),
        day,
        periodIndex,
      };
    })
    .filter((r) => Boolean(r.targetId));
}

export function writePeriodAssignmentRules(
  inst: Institution,
  rules: PeriodAssignmentRule[],
): Institution {
  return {
    ...inst,
    config: {
      ...inst.config,
      periodAssignmentRules: rules,
    } as Institution['config'],
  };
}

export default function BlockingSection({
  draft,
  onStageDraft,
  onTriggerShake,
}: BlockingSectionProps): React.ReactElement {
  const [scope, setScope] = useState<BlockingScope>('teacher');
  const [daySelect, setDaySelect] = useState<string>('ALL');
  const [periodSelect, setPeriodSelect] = useState<string>('');
  const [targetId, setTargetId] = useState<string>('');

  const rules = useMemo(() => readPeriodAssignmentRules(draft), [draft]);

  const applyRule = (prev: Institution, rule: Omit<PeriodAssignmentRule, 'id'>): Institution => {
    const pCount = prev.config.periods.length;
    const dCount = prev.config.workingDays.length;
    const targetDayIndices: number[] =
      rule.day === 'ALL'
        ? Array.from({ length: dCount }, (_, idx) => idx)
        : [prev.config.workingDays.findIndex((d) => d === rule.day)].filter((idx) => idx >= 0);

    let nextTeachers = prev.teachers;
    let nextAllocations = prev.allocations;

    if (rule.scope === 'teacher') {
      nextTeachers = prev.teachers.map((t) => {
        if (t.id !== rule.targetId) return t;
        const avail = resizeAvailability(t.availability, dCount, pCount);
        for (const dIdx of targetDayIndices) {
          avail[dIdx] = Array.from({ length: pCount }, (_, pIdx) => pIdx === rule.periodIndex);
        }
        return { ...t, availability: avail };
      });
    } else {
      const targetSubject = prev.subjects.find((s) => s.id === rule.targetId);
      const existingAllocsForSub = prev.allocations.filter((a) => a.subjectId === rule.targetId);
      if (existingAllocsForSub.length === 0 && targetSubject && prev.classes.length > 0) {
        const fallbackTeacherId = prev.teachers[0]?.id ?? 'tch_default';
        nextAllocations = [
          ...prev.allocations,
          {
            id: `alloc_pin_${rule.targetId}_${Date.now()}`,
            subjectId: rule.targetId,
            teacherIds: [fallbackTeacherId],
            target: { classIds: prev.classes.map((c) => c.id), subBatchIds: [] },
            periodsPerWeek: DEFAULT_SUBJECT_PERIODS,
            blockSize: toBlockSize(1),
          },
        ];
      }
    }

    const existingRules = readPeriodAssignmentRules(prev);
    const filteredRules = existingRules.filter(
      (r) =>
        !(
          r.scope === rule.scope &&
          r.day === rule.day &&
          r.periodIndex === rule.periodIndex
        ),
    );
    const nextRules: PeriodAssignmentRule[] = [
      ...filteredRules,
      { ...rule, id: `rule_${Date.now()}_${Math.random().toString(36).slice(2, 6)}` },
    ];

    return writePeriodAssignmentRules(
      {
        ...prev,
        teachers: nextTeachers,
        allocations: nextAllocations,
      },
      nextRules,
    );
  };

  const removeRule = (ruleId: string): void => {
    onStageDraft((prev) => {
      const existingRules = readPeriodAssignmentRules(prev);
      const targetRule = existingRules.find((r) => r.id === ruleId);
      const remaining = existingRules.filter((r) => r.id !== ruleId);

      let nextTeachers = prev.teachers;
      if (targetRule && targetRule.scope === 'teacher') {
        const pCount = prev.config.periods.length;
        const dCount = prev.config.workingDays.length;
        const targetDayIndices: number[] =
          targetRule.day === 'ALL'
            ? Array.from({ length: dCount }, (_, idx) => idx)
            : [prev.config.workingDays.findIndex((d) => d === targetRule.day)].filter(
                (idx) => idx >= 0,
              );

        nextTeachers = prev.teachers.map((t) => {
          if (t.id !== targetRule.targetId) return t;
          const avail = resizeAvailability(t.availability, dCount, pCount);
          for (const dIdx of targetDayIndices) {
            avail[dIdx] = Array.from({ length: pCount }, () => true);
          }
          return { ...t, availability: avail };
        });
      }

      return writePeriodAssignmentRules(
        { ...prev, teachers: nextTeachers },
        remaining,
      );
    }, 'Period assignment removed from draft — click Save.');
  };

  if (draft.config.periods.length === 0) {
    return (
      <div className="empty-action-notice" role="status">
        <span className="empty-action-dot" aria-hidden="true" />
        <span>Add periods first in Actions -&gt; Periods to assign periods by Teacher or Subject.</span>
      </div>
    );
  }

  return (
    <div className="concession-editor-panel" style={{ marginBottom: 0 }}>
      <div className="mode-bar" style={{ marginBottom: 0 }}>
        <button
          type="button"
          onClick={() => {
            setScope('teacher');
            setTargetId(draft.teachers[0]?.id ?? '');
          }}
          className={`btn-mode ${scope === 'teacher' ? 'active-edit' : ''}`}
        >
          Teacher Wise
        </button>
        <button
          type="button"
          onClick={() => {
            setScope('subject');
            setTargetId(draft.subjects[0]?.id ?? '');
          }}
          className={`btn-mode ${scope === 'subject' ? 'active-edit' : ''}`}
        >
          Subject Wise
        </button>
      </div>

      <div className="action-form">
        <select
          value={daySelect}
          onChange={(e) => setDaySelect(e.target.value)}
          aria-label="Select day for period assignment"
          className="field-select"
        >
          <option value="ALL">All Days</option>
          {draft.config.workingDays.map((day) => (
            <option key={day} value={day}>
              {day}
            </option>
          ))}
        </select>

        <select
          value={periodSelect}
          onChange={(e) => setPeriodSelect(e.target.value)}
          aria-label="Select period to assign"
          className="field-select"
        >
          <option value="">Select period</option>
          {draft.config.periods.map((per, idx) => (
            <option key={`${idx}_${per.label}`} value={String(idx)}>
              {per.label} ({per.kind === 'break' ? 'Break' : 'Teaching'} · {formatTimeRange12h(per.startTime, per.endTime)})
            </option>
          ))}
        </select>

        {scope === 'teacher' ? (
          <select
            value={targetId}
            onChange={(e) => setTargetId(e.target.value)}
            aria-label="Select teacher for period assignment"
            className="field-select"
            style={{ minWidth: 200 }}
          >
            <option value="">Select teacher</option>
            {draft.teachers.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name} ({t.code})
              </option>
            ))}
          </select>
        ) : (
          <select
            value={targetId}
            onChange={(e) => setTargetId(e.target.value)}
            aria-label="Select subject for period assignment"
            className="field-select"
            style={{ minWidth: 200 }}
          >
            <option value="">Select subject</option>
            {draft.subjects.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name} ({s.code})
              </option>
            ))}
          </select>
        )}

        <button
          type="button"
          onClick={() => {
            const pIdx = Number(periodSelect);
            if (!Number.isInteger(pIdx) || pIdx < 0 || pIdx >= draft.config.periods.length) {
              onTriggerShake('Please select a period first.');
              return;
            }
            if (!targetId) {
              onTriggerShake(
                scope === 'teacher'
                  ? 'Please select a teacher to assign this period.'
                  : 'Please select a subject to assign this period.',
              );
              return;
            }
            const chosenDay: WorkingDay | 'ALL' =
              daySelect === 'ALL' ? 'ALL' : (daySelect as WorkingDay);
            const targetLabel =
              scope === 'teacher'
                ? draft.teachers.find((t) => t.id === targetId)?.name ?? 'Teacher'
                : draft.subjects.find((s) => s.id === targetId)?.name ?? 'Subject';
            const perLabel = draft.config.periods[pIdx]?.label ?? `P${pIdx + 1}`;
            const dayLabel = chosenDay === 'ALL' ? 'All Days' : chosenDay;

            onStageDraft(
              (prev) =>
                applyRule(prev, {
                  scope,
                  targetId,
                  day: chosenDay,
                  periodIndex: pIdx,
                }),
              `Assigned ${perLabel} (${dayLabel}) to ${targetLabel} in draft — click Save.`,
            );
          }}
          className="btn-mode active-add"
        >
          Assign Period
        </button>
      </div>

      {rules.length > 0 && (
        <div className="concession-sub-block">
          <span className="concession-sub-title">Assigned Periods</span>
          <div className="period-day-chips">
            {rules.map((rule) => {
              const perLabel =
                draft.config.periods[rule.periodIndex]?.label ?? `P${rule.periodIndex + 1}`;
              const dayLabel = rule.day === 'ALL' ? 'All Days' : rule.day;
              const entityLabel =
                rule.scope === 'teacher'
                  ? `Teacher: ${
                      draft.teachers.find((t) => t.id === rule.targetId)?.name ?? rule.targetId
                    }`
                  : `Subject: ${
                      draft.subjects.find((s) => s.id === rule.targetId)?.name ?? rule.targetId
                    }`;
              return (
                <span key={rule.id} className="assigned-rule-pill">
                  {dayLabel} · {perLabel} → {entityLabel}
                  <button
                    type="button"
                    onClick={() => removeRule(rule.id)}
                    className="disabled-rule-remove"
                    title="Remove assignment"
                  >
                    ✕
                  </button>
                </span>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}