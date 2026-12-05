import { ActionTeacherAssignmentPanel, type TeacherPeriodAssignment } from './components/ActionTeacherAssignmentPanel';
import PeriodClassSelect from './periods/PeriodClassSelect';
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
import {
  downloadColorCodedTimetableExcel,
  exportTimetableToPdfView,
  type ExportClassTimetable,
  type ExportSlot,
  type ExportTimetablePayload,
} from './professionalTimetableExport';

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
const DEFAULT_MAX_CONSECUTIVE = 3;

const STORAGE_INSTITUTION_KEY = 'timetable_grid_institution_v1';
const STORAGE_LOCKED_SLOTS_KEY = 'timetable_grid_locked_slots_v1';

type ListTab = 'classes' | 'teachers' | 'subjects' | 'days' | 'periods';
type ActionTab = 'classes' | 'teachers' | 'subjects' | 'days' | 'periods' | 'assign';
type ActionMode = 'add' | 'remove' | 'edit';
type AdvancedTab = 'concessions' | 'blocking';
type BlockingScope = 'teacher' | 'subject';

type PeriodDisabledMap = Record<string, WorkingDay[]>;

interface PeriodAssignmentRule {
  id: string;
  scope: BlockingScope;
  targetId: string;
  day: WorkingDay | 'ALL';
  periodIndex: number;
}

function getPeriodKey(p: PeriodDefinition, idx: number): string {
  const rec = p as unknown as Record<string, unknown>;
  if (typeof rec.id === 'string' && rec.id.trim()) return rec.id;
  return `period_${idx}_${p.label}`;
}

function readDisabledDaysByPeriod(inst: Institution): PeriodDisabledMap {
  const rec = inst.config as unknown as Record<string, unknown>;
  const raw = rec.disabledDaysByPeriod;
  if (!raw || typeof raw !== 'object') return {};
  const result: PeriodDisabledMap = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (Array.isArray(v)) {
      result[k] = v.filter((d): d is WorkingDay =>
        ALL_DAYS.includes(d as WorkingDay),
      );
    }
  }
  return result;
}

function writeDisabledDaysByPeriod(
  inst: Institution,
  map: PeriodDisabledMap,
): Institution {
  return {
    ...inst,
    config: {
      ...inst.config,
      disabledDaysByPeriod: map,
    } as Institution['config'],
  };
}

function readPeriodAssignmentRules(inst: Institution): PeriodAssignmentRule[] {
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

function writePeriodAssignmentRules(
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

function parseTimeToMinutes(timeStr: string): number | null {
  const match = /^(\d{1,2}):(\d{2})$/.exec(timeStr.trim());
  if (!match) return null;
  const h = Number(match[1]);
  const m = Number(match[2]);
  if (h < 0 || h > 23 || m < 0 || m > 59) return null;
  return h * 60 + m;
}

function formatMinutesToTime(totalMinutes: number): string {
  const wrapped = ((totalMinutes % 1440) + 1440) % 1440;
  const h = Math.floor(wrapped / 60);
  const m = wrapped % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

function getDurationMinutes(startStr: string, endStr: string, fallback = 45): number {
  const startMin = parseTimeToMinutes(startStr);
  const endMin = parseTimeToMinutes(endStr);
  if (startMin === null || endMin === null) return fallback;
  const diff = endMin - startMin;
  if (diff > 0 && diff <= 360) return diff;
  return fallback;
}

function computeNextEndTime(startStr: string, gapMinutes: number): string {
  const startMin = parseTimeToMinutes(startStr);
  if (startMin === null) return '09:45';
  const safeGap = gapMinutes > 0 && gapMinutes <= 360 ? gapMinutes : 45;
  return formatMinutesToTime(startMin + safeGap);
}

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
  .empty-action-notice {
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 11px 14px;
    border-radius: 8px;
    border: 1px dashed #cbd5e1;
    background: #f8fafc;
    color: #475569;
    font-size: 13px;
    font-weight: 500;
  }
  .empty-action-dot {
    width: 7px;
    height: 7px;
    border-radius: 999px;
    background: #94a3b8;
    flex-shrink: 0;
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
  .btn-clear-time {
    padding: 6px 10px;
    min-height: 36px;
    border-radius: 6px;
    border: 1px solid #cbd5e1;
    background: #f1f5f9;
    color: #334155;
    font-size: 12px;
    font-weight: 600;
    cursor: pointer;
    transition: background-color 0.15s ease, color 0.15s ease;
  }
  .btn-clear-time:hover {
    background: #e2e8f0;
    color: #0f172a;
  }
  .time-control-group {
    display: flex;
    align-items: center;
    gap: 6px;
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
    flex-direction: column;
    gap: 8px;
    padding: 10px 12px;
    border: 1px solid #e2e8f0;
    border-radius: 8px;
    background: #f8fafc;
  }
  .period-row-top {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
  }
  .period-day-unselect-box {
    border-top: 1px dashed #cbd5e1;
    padding-top: 8px;
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  .period-day-unselect-title {
    font-size: 11px;
    font-weight: 700;
    color: #475569;
  }
  .period-day-chips {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
  }
  .period-day-chip {
    padding: 4px 9px;
    border-radius: 999px;
    border: 1px solid #cbd5e1;
    background: #ffffff;
    color: #0f172a;
    font-size: 11px;
    font-weight: 600;
    cursor: pointer;
    transition: background-color 0.15s ease, color 0.15s ease, border-color 0.15s ease;
  }
  .period-day-chip.unselected {
    background: #fef2f2;
    border-color: #fca5a5;
    color: #b91c1c;
    text-decoration: line-through;
  }
  .badge-teaching {
    background: #dbeafe;
    color: #1e40af;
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
    gap: 12px;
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
  .concession-editor-panel {
    border: 1px solid #cbd5e1;
    background: #f8fafc;
    border-radius: 10px;
    padding: 14px 16px;
    margin-bottom: 16px;
    display: flex;
    flex-direction: column;
    gap: 14px;
  }
  .concession-limits-row {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(185px, 1fr));
    gap: 10px;
  }
  .concession-field-box {
    display: flex;
    flex-direction: column;
    gap: 4px;
    font-size: 12px;
    font-weight: 600;
    color: #334155;
  }
  .concession-sub-block {
    border-top: 1px solid #e2e8f0;
    padding-top: 12px;
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  .concession-sub-title {
    font-size: 12px;
    font-weight: 700;
    color: #0f172a;
  }
  .disabled-rule-pill {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    padding: 4px 10px;
    border-radius: 999px;
    background: #fef2f2;
    border: 1px solid #fecaca;
    color: #991b1b;
    font-size: 11px;
    font-weight: 600;
  }
  .assigned-rule-pill {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    padding: 5px 11px;
    border-radius: 999px;
    background: #eff6ff;
    border: 1px solid #bfdbfe;
    color: #1e3a8a;
    font-size: 11px;
    font-weight: 600;
  }
  .disabled-rule-remove {
    border: none;
    background: transparent;
    color: inherit;
    font-weight: 700;
    cursor: pointer;
    padding: 0 2px;
    font-size: 12px;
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
    .time-control-group {
      width: 100%;
    }
    .time-control-group .field-input {
      flex: 1;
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
  const pCount = raw.config?.periods?.length ?? 0;
  const workingDays = Array.isArray(raw.config?.workingDays) && raw.config.workingDays.length > 0
    ? raw.config.workingDays
    : (['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday'] as WorkingDay[]);
  const dCount = workingDays.length;
  const cloned = structuredClone(raw);
  return {
    ...cloned,
    config: {
      ...cloned.config,
      workingDays,
      periods: reindexPeriods(Array.isArray(cloned.config?.periods) ? cloned.config.periods : []),
      halfDayStartPeriod: Math.min(cloned.config?.halfDayStartPeriod ?? 0, pCount),
    },
    classes: Array.isArray(cloned.classes) ? cloned.classes : [],
    subBatches: Array.isArray(cloned.subBatches) ? cloned.subBatches : [],
    subjects: Array.isArray(cloned.subjects) ? cloned.subjects : [],
    teachers: (Array.isArray(cloned.teachers) ? cloned.teachers : []).map((t) => ({
      ...t,
      maxConsecutivePeriods: clampLimit(
        t.maxConsecutivePeriods,
        1,
        10,
        DEFAULT_MAX_CONSECUTIVE,
      ),
      availability: resizeAvailability(t.availability, dCount, pCount),
    })),
    rooms: Array.isArray(cloned.rooms) ? cloned.rooms : [],
    allocations: Array.isArray(cloned.allocations) ? cloned.allocations : [],
    parallelBlocks: Array.isArray(cloned.parallelBlocks) ? cloned.parallelBlocks : [],
  };
}

function loadSavedInstitution(): Institution {
  try {
    const raw = window.localStorage.getItem(STORAGE_INSTITUTION_KEY);
    if (!raw) return createBlankInstitution();
    const parsed = JSON.parse(raw) as Institution;
    if (!parsed || typeof parsed !== 'object' || !parsed.config) {
      return createBlankInstitution();
    }
    return normalizeInstitution(parsed);
  } catch {
    return createBlankInstitution();
  }
}

function saveInstitutionToStorage(inst: Institution): void {
  try {
    window.localStorage.setItem(STORAGE_INSTITUTION_KEY, JSON.stringify(inst));
  } catch {
    // Ignore storage quota or private-mode errors
  }
}

function loadSavedLockedSlots(): TimetableSlot[] {
  try {
    const raw = window.localStorage.getItem(STORAGE_LOCKED_SLOTS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as TimetableSlot[];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function saveLockedSlotsToStorage(slots: TimetableSlot[]): void {
  try {
    window.localStorage.setItem(STORAGE_LOCKED_SLOTS_KEY, JSON.stringify(slots));
  } catch {
    // Ignore storage quota or private-mode errors
  }
}

function clearSavedWorkspaceStorage(): void {
  try {
    window.localStorage.removeItem(STORAGE_INSTITUTION_KEY);
    window.localStorage.removeItem(STORAGE_LOCKED_SLOTS_KEY);
  } catch {
    // Ignore storage errors
  }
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
      disabledDaysByPeriod: {},
      periodAssignmentRules: [],
    } as Institution['config'],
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

function EmptyActionNotice({ message }: { message: string }): React.ReactElement {
  return (
    <div className="empty-action-notice" role="status">
      <span className="empty-action-dot" aria-hidden="true" />
      <span>{message}</span>
    </div>
  );
}

export default function App(): React.ReactElement {
  const [teacherPeriodAssignments, setTeacherPeriodAssignments] = useState<
    TeacherPeriodAssignment[]
  >(() => {
    try {
      const raw = window.localStorage.getItem('timetable_grid_teacher_assignments_v1');
      if (!raw) return [];
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  });

  const handleTeacherAssignmentsChange = useCallback(
    (
      nextOrUpdater:
        | TeacherPeriodAssignment[]
        | ((prev: TeacherPeriodAssignment[]) => TeacherPeriodAssignment[]),
    ) => {
      setTeacherPeriodAssignments((prev) => {
        const resolved =
          typeof nextOrUpdater === 'function' ? nextOrUpdater(prev) : nextOrUpdater;
        try {
          window.localStorage.setItem(
            'timetable_grid_teacher_assignments_v1',
            JSON.stringify(resolved),
          );
        } catch {
          // Ignore storage errors
        }
        return resolved;
      });
    },
    [],
  );
  const [institution, setInstitution] = useState<Institution>(() => loadSavedInstitution());
  const [lockedSlots, setLockedSlots] = useState<TimetableSlot[]>(() => loadSavedLockedSlots());
  const [statusMessage, setStatusMessage] = useState<string>('');
  const [validationError, setValidationError] = useState<string>('');
  const [shakeValidation, setShakeValidation] = useState<boolean>(false);
  const [showErrorDetails, setShowErrorDetails] = useState<boolean>(false);
  const [solverSolutions, setSolverSolutions] = useState<string[]>([]);
  const [confirmResetOpen, setConfirmResetOpen] = useState<boolean>(false);

  const [draft, setDraft] = useState<Institution>(() => cloneInstitution(institution));
  const [hasDraftChanges, setHasDraftChanges] = useState<boolean>(false);
  const [listTab, setListTab] = useState<'classes' | 'teachers' | 'subjects' | 'days' | 'periods' | 'assigned'>('classes');
  const [listAssignedTeacherId, setListAssignedTeacherId] = useState<string>('');
  const [actionTab, setActionTab] = useState<ActionTab>('classes');
  const [actionMode, setActionMode] = useState<ActionMode>('add');
  const [advancedTab, setAdvancedTab] = useState<AdvancedTab>('concessions');
  const [selectedConcessionTeacherIds, setSelectedConcessionTeacherIds] = useState<string[]>(
    () => (draft.teachers[0] ? [draft.teachers[0].id] : []),
  );

  const [concessionEditOpen, setConcessionEditOpen] = useState<boolean>(false);
  const [concessionTeacherId, setConcessionTeacherId] = useState<string>('');
  const [concessionDaySelect, setConcessionDaySelect] = useState<string>('');
  const [concessionPeriodSelect, setConcessionPeriodSelect] = useState<string>('');

  const [blockingScope, setBlockingScope] = useState<BlockingScope>('teacher');
  const [blockingDaySelect, setBlockingDaySelect] = useState<string>('ALL');
  const [blockingPeriodSelect, setBlockingPeriodSelect] = useState<string>('');
  const [blockingTargetId, setBlockingTargetId] = useState<string>('');

  const [selectedTeacherId, setSelectedTeacherId] = useState<string>('');
  const [selectedEditClassId, setSelectedEditClassId] = useState<string>('');
  const [selectedRemoveClassId, setSelectedRemoveClassId] = useState<string>('');
  const [selectedRemoveTeacherId, setSelectedRemoveTeacherId] = useState<string>('');
  const [selectedEditSubjectId, setSelectedEditSubjectId] = useState<string>('');
  const [selectedRemoveSubjectId, setSelectedRemoveSubjectId] = useState<string>('');
  const [selectedEditPeriodIdx, setSelectedEditPeriodIdx] = useState<string>('');
  const [selectedRemovePeriodIdx, setSelectedRemovePeriodIdx] = useState<string>('');
  const [assignClassFilter, setAssignClassFilter] = useState<string>('ALL');
  const [subjectFilterClassId, setSubjectFilterClassId] = useState<string>('ALL');

  const [classNameInput, setClassNameInput] = useState<string>('');
  const [teacherNameInput, setTeacherNameInput] = useState<string>('');
  const [teacherCodeInput, setTeacherCodeInput] = useState<string>('');
  const [subjectNameInput, setSubjectNameInput] = useState<string>('');
  const [subjectCodeInput, setSubjectCodeInput] = useState<string>('');
  const [subjectPeriodsInput, setSubjectPeriodsInput] = useState<string>('');
  const [subjectClassIdInput, setSubjectClassIdInput] = useState<string>('');

  const [newPeriodLabel, setNewPeriodLabel] = useState<string>('');
  const [newPeriodStart, setNewPeriodStart] = useState<string>('09:00');
  const [newPeriodEnd, setNewPeriodEnd] = useState<string>('09:45');
  const [periodGapMinutes, setPeriodGapMinutes] = useState<number>(45);
  const [newPeriodKind, setNewPeriodKind] = useState<PeriodKind>('teaching');
  const [addPeriodClassSelection, setAddPeriodClassSelection] = useState<string>("ALL");
  const [editPeriodClassSelection, setEditPeriodClassSelection] = useState<string>("ALL");
  const [removePeriodClassSelection, setRemovePeriodClassSelection] = useState<string>("ALL");
  const [newPeriodUnselectedDays, setNewPeriodUnselectedDays] = useState<WorkingDay[]>([]);

  const solver = useTimetableSolver();
  const shakeTimerRef = useRef<number | null>(null);

    const buildExactDiagnostic = (
    rawReason: string,
    inst: Institution,
    locks: TimetableSlot[],
  ): { exactError: string; exactSolutions: string[] } => {
    const exactSolutions: string[] = [];
    const issues: string[] = [];

    const anyInst = (inst || institution) as any;
    const classesList = Array.isArray(anyInst?.classes) ? anyInst.classes : [];
    const teachersList = Array.isArray(anyInst?.teachers) ? anyInst.teachers : [];
    const subjectsList = Array.isArray(anyInst?.subjects) ? anyInst.subjects : [];
    const allocationsList = Array.isArray(anyInst?.allocations) ? anyInst.allocations : [];
    const disabledMap = readDisabledDaysByPeriod(anyInst as Institution);
    const disabledSlotCount = Object.values(disabledMap).reduce(
      (acc, daysArr) => acc + (Array.isArray(daysArr) ? daysArr.length : 0),
      0,
    );
    const workingDaysList = Array.isArray(anyInst?.config?.workingDays)
      ? anyInst.config.workingDays
      : Array.isArray(anyInst?.days)
        ? anyInst.days
        : [];
    const allPeriodsList = Array.isArray(anyInst?.config?.periods)
      ? anyInst.config.periods
      : Array.isArray(anyInst?.periods)
        ? anyInst.periods
        : [];

    const teachingPeriodsList = allPeriodsList.filter(
      (p: any) => p?.kind !== 'break',
    );
    const totalDays = workingDaysList.length || 6;
    const teachingPeriodsCount =
      teachingPeriodsList.length || allPeriodsList.length || 0;
    const totalWeeklyTeachingSlots = totalDays * teachingPeriodsCount;
    const totalAvailableTeachingSlots = Math.max(
      0,
      totalWeeklyTeachingSlots - disabledSlotCount,
    );

    const getDayLabel = (dayVal: any): string => {
      if (dayVal === undefined || dayVal === null) return 'Unknown Day';
      if (typeof dayVal === 'number' && workingDaysList[dayVal] !== undefined) {
        const d = workingDaysList[dayVal];
        return typeof d === 'string'
          ? d
          : d?.name || d?.label || d?.code || `Day ${dayVal + 1}`;
      }
      const found = workingDaysList.find(
        (d: any) =>
          d === dayVal ||
          d?.id === dayVal ||
          d?.name === dayVal ||
          d?.code === dayVal,
      );
      if (found) {
        return typeof found === 'string'
          ? found
          : found?.name || found?.label || found?.code || String(found);
      }
      return String(dayVal);
    };

    const getPeriodLabel = (periodVal: any): string => {
      if (periodVal === undefined || periodVal === null) return 'Unknown Period';
      if (typeof periodVal === 'number' && allPeriodsList[periodVal] !== undefined) {
        const p = allPeriodsList[periodVal];
        return p?.label || p?.name || `Period ${periodVal + 1}`;
      }
      const found = allPeriodsList.find(
        (p: any) =>
          p === periodVal ||
          p?.id === periodVal ||
          p?.name === periodVal ||
          p?.label === periodVal,
      );
      if (found) {
        return found?.label || found?.name || String(found);
      }
      return `Period ${periodVal}`;
    };

    const globalBlockedSlots: any[] = [
      ...(Array.isArray(anyInst?.disabledSlots) ? anyInst.disabledSlots : []),
      ...(Array.isArray(anyInst?.blockedSlots) ? anyInst.blockedSlots : []),
      ...(Array.isArray(anyInst?.config?.disabledSlots)
        ? anyInst.config.disabledSlots
        : []),
    ];

    for (const cls of classesList) {
      const clsId = cls?.id;
      const clsName = cls?.name || cls?.code || String(clsId || 'Class');
      const clsSubjects = subjectsList.filter(
        (s: any) =>
          s?.classId === clsId ||
          (Array.isArray(s?.classIds) && s.classIds.includes(clsId)),
      );
      const assignedPeriods = clsSubjects.reduce(
        (sum: number, s: any) =>
          sum +
          (Number(s?.periodsPerWeek ?? s?.weeklyPeriods ?? s?.periods ?? 0) ||
            0),
        0,
      );
      const lockedForClass = Array.isArray(locks)
        ? locks.filter((l: any) => l?.classId === clsId).length
        : 0;

      const clsBlocked = globalBlockedSlots.filter(
        (slot: any) =>
          !slot?.teacherId && (!slot?.classId || slot?.classId === clsId),
      );
      const availableClassSlots = Math.max(
        0,
        totalWeeklyTeachingSlots - clsBlocked.length,
      );

      if (totalWeeklyTeachingSlots > 0 && assignedPeriods > availableClassSlots) {
        const diff = assignedPeriods - availableClassSlots;
        issues.push(
          `Class "${clsName}" needs ${assignedPeriods} periods/week, but only ${availableClassSlots} teaching slots are open (${totalDays} days × ${teachingPeriodsCount} teaching periods minus ${clsBlocked.length} blocked slots) — short by ${diff}.`,
        );
        exactSolutions.push(
          `Reduce "${clsName}" subject periods by at least ${diff}, unblock ${diff} slot(s), or add teaching periods/working days.`,
        );
      } else if (
        totalWeeklyTeachingSlots > 0 &&
        assignedPeriods + lockedForClass > availableClassSlots
      ) {
        issues.push(
          `Class "${clsName}" has ${assignedPeriods} assigned periods + ${lockedForClass} locked slots, which exceeds ${availableClassSlots} open teaching slots.`,
        );
        exactSolutions.push(
          `Remove conflicting locked slots or free up slots for "${clsName}".`,
        );
      }
    }

    for (const tch of teachersList) {
      const tchId = tch?.id;
      const tchName = tch?.name || tch?.code || String(tchId || 'Teacher');
      const maxWeek = Number(
        tch?.maxPeriodsPerWeek ?? tch?.maxPerWeek ?? tch?.concessions?.maxPerWeek ?? 0,
      );
      const maxDay = Number(
        tch?.maxPeriodsPerDay ??
          tch?.maxPerDay ??
          tch?.concessions?.maxPerDay ??
          teachingPeriodsCount,
      );
      const maxConsec = Number(
        tch?.maxConsecutivePeriods ??
          tch?.maxContinuous ??
          tch?.concessions?.maxContinuous ??
          teachingPeriodsCount,
      );

      const tchSubjects = subjectsList.filter(
        (s: any) =>
          s?.teacherId === tchId ||
          (Array.isArray(s?.teacherIds) && s.teacherIds.includes(tchId)),
      );
      const tchPeriods = tchSubjects.reduce(
        (sum: number, s: any) =>
          sum +
          (Number(s?.periodsPerWeek ?? s?.weeklyPeriods ?? s?.periods ?? 0) ||
            0),
        0,
      );

      const disabledDayIndices: any[] = Array.isArray(tch?.disabledDays)
        ? tch.disabledDays
        : Array.isArray(tch?.concessions?.disabledDays)
          ? tch.concessions.disabledDays
          : [];

      const teacherSpecificBlocks: any[] = [
        ...globalBlockedSlots.filter((slot: any) => slot?.teacherId === tchId),
        ...(Array.isArray(tch?.disabledSlots) ? tch.disabledSlots : []),
        ...(Array.isArray(tch?.blockedSlots) ? tch.blockedSlots : []),
        ...(Array.isArray(tch?.unavailableSlots) ? tch.unavailableSlots : []),
        ...(Array.isArray(tch?.concessions?.disabledSlots)
          ? tch.concessions.disabledSlots
          : []),
      ];

      const offLabels: string[] = [];
      for (const d of disabledDayIndices) {
        offLabels.push(`${getDayLabel(d)} (Day Off)`);
      }
      for (const sl of teacherSpecificBlocks) {
        const dLabel =
          sl?.dayIndex !== undefined || sl?.day !== undefined || sl?.dayId !== undefined
            ? getDayLabel(sl?.dayIndex ?? sl?.day ?? sl?.dayId)
            : 'All Days';
        const pLabel =
          sl?.periodIndex !== undefined ||
          sl?.period !== undefined ||
          sl?.periodId !== undefined
            ? getPeriodLabel(sl?.periodIndex ?? sl?.period ?? sl?.periodId)
            : 'All Periods';
        offLabels.push(`${dLabel} · ${pLabel} Off`);
      }

      const activeDays = Math.max(0, totalDays - disabledDayIndices.length);
      const rawOpenSlots = Math.max(
        0,
        activeDays * teachingPeriodsCount - teacherSpecificBlocks.length,
      );
      const maxPossibleByDay =
        maxDay > 0 ? Math.min(rawOpenSlots, activeDays * maxDay) : rawOpenSlots;
      const maxPossibleSlots =
        maxWeek > 0 ? Math.min(maxPossibleByDay, maxWeek) : maxPossibleByDay;

      if (tchPeriods > maxPossibleSlots) {
        const shortfall = tchPeriods - maxPossibleSlots;
        const offText =
          offLabels.length > 0
            ? `Disabled slots: ${offLabels.slice(0, 5).join(', ')}${offLabels.length > 5 ? ` (+${offLabels.length - 5} more)` : ''}.`
            : `Limits: Max/Week=${maxWeek || 'None'}, Max/Day=${maxDay || 'None'}.`;

        issues.push(
          `Teacher "${tchName}" requires ${tchPeriods} periods/week, but can take at most ${maxPossibleSlots} (${offText} Short by ${shortfall}).`,
        );

        if (offLabels.length > 0) {
          exactSolutions.push(
            `In Concessions for "${tchName}", re-enable at least ${shortfall} off slot(s) (${offLabels.slice(0, 3).join(', ')}) or raise Max/Week to at least ${tchPeriods}.`,
          );
        } else if (maxWeek > 0 && tchPeriods > maxWeek) {
          exactSolutions.push(
            `Increase "${tchName}" Max/Week from ${maxWeek} to at least ${tchPeriods} in Concessions, or reassign ${shortfall} period(s) to another teacher.`,
          );
        } else {
          exactSolutions.push(
            `Increase "${tchName}" Max/Day (currently ${maxDay}) or Max/Week (currently ${maxWeek || 'unset'}), or move ${shortfall} period(s) to another teacher.`,
          );
        }
      }

      if (
        maxConsec === 1 &&
        activeDays > 0 &&
        tchPeriods > Math.ceil(teachingPeriodsCount / 2) * activeDays
      ) {
        issues.push(
          `Teacher "${tchName}" has Max Continuous = 1 with ${tchPeriods} weekly periods across ${activeDays} active day(s), leaving too few non-adjacent slots.`,
        );
        exactSolutions.push(
          `Raise "${tchName}" Max Continuous from 1 to 2 or 3 in Concessions.`,
        );
      }
    }

    for (const sub of subjectsList) {
      const periodsCount = Number(
        sub?.periodsPerWeek ?? sub?.weeklyPeriods ?? sub?.periods ?? 0,
      );
      const hasTeacher =
        Boolean(sub?.teacherId) ||
        (Array.isArray(sub?.teacherIds) && sub.teacherIds.length > 0);

      if (periodsCount > 0 && !hasTeacher) {
        const subName = sub?.name || sub?.code || sub?.id || 'Subject';
        issues.push(
          `Subject "${subName}" has ${periodsCount} period(s)/week assigned, but no teacher is mapped.`,
        );
        exactSolutions.push(
          `Map a teacher to "${subName}" in Assign Periods / Subjects (or set its periods to 0).`,
        );
      }
    }

    if (Array.isArray(locks) && locks.length > 0) {
      const seenTeacherSlot = new Set<string>();
      const seenClassSlot = new Set<string>();

      for (const lk of locks as any[]) {
        const slotKey = `${lk?.dayIndex ?? lk?.dayId ?? lk?.day ?? ''}_${lk?.periodIndex ?? lk?.periodId ?? lk?.period ?? ''}`;
        const dLabel = getDayLabel(lk?.dayIndex ?? lk?.dayId ?? lk?.day);
        const pLabel = getPeriodLabel(
          lk?.periodIndex ?? lk?.periodId ?? lk?.period,
        );

        if (lk?.teacherId) {
          const tKey = `${lk.teacherId}__${slotKey}`;
          if (seenTeacherSlot.has(tKey)) {
            const tObj = teachersList.find((t: any) => t?.id === lk.teacherId);
            const tName = tObj?.name || tObj?.code || lk.teacherId;
            issues.push(
              `Locked slot conflict: Teacher "${tName}" is locked in multiple entries at ${dLabel} · ${pLabel}.`,
            );
            exactSolutions.push(
              `Remove duplicate locked slot for "${tName}" at ${dLabel} · ${pLabel}.`,
            );
          } else {
            seenTeacherSlot.add(tKey);
          }
        }

        if (lk?.classId) {
          const cKey = `${lk.classId}__${slotKey}`;
          if (seenClassSlot.has(cKey)) {
            const cObj = classesList.find((c: any) => c?.id === lk.classId);
            const cName = cObj?.name || cObj?.code || lk.classId;
            issues.push(
              `Locked slot conflict: Class "${cName}" has multiple locked entries at ${dLabel} · ${pLabel}.`,
            );
            exactSolutions.push(
              `Remove duplicate locked slot for class "${cName}" at ${dLabel} · ${pLabel}.`,
            );
          } else {
            seenClassSlot.add(cKey);
          }
        }
      }
    }

    if (issues.length === 0) {
      const constrainedTeachers = teachersList
        .filter((t: any) => {
          const mc = Number(
            t?.maxConsecutivePeriods ??
              t?.maxContinuous ??
              t?.concessions?.maxContinuous ??
              99,
          );
          const md = Number(
            t?.maxPeriodsPerDay ??
              t?.maxPerDay ??
              t?.concessions?.maxPerDay ??
              99,
          );
          const hasDisabled =
            (Array.isArray(t?.disabledDays) && t.disabledDays.length > 0) ||
            (Array.isArray(t?.disabledSlots) && t.disabledSlots.length > 0) ||
            (Array.isArray(t?.concessions?.disabledSlots) &&
              t.concessions.disabledSlots.length > 0);
          return mc <= 2 || md <= 4 || hasDisabled;
        })
        .map((t: any) => t?.name || t?.code || t?.id)
        .filter(Boolean);

      const teacherHint =
        constrainedTeachers.length > 0
          ? ` Teachers with tight limits or off-slots include: ${constrainedTeachers.slice(0, 6).join(', ')}.`
          : '';

      issues.push(
        `${rawReason} — Weekly period totals fit, so a combined daily/consecutive limit, disabled period/day, or locked-slot clash is blocking placement.${teacherHint}`,
      );
      exactSolutions.push(
        constrainedTeachers.length > 0
          ? `Review Concessions & Off-slots for ${constrainedTeachers.slice(0, 4).join(', ')} — raise Max Continuous (e.g., to 3) or Max/Day, or re-enable a blocked period.`
          : 'Raise Max Continuous (e.g., to 3) or Max/Day in Concessions, and check for any disabled periods/days or locked slots.',
      );
      exactSolutions.push(
        'Click Save and then click Generate again to verify the updated constraints.',
      );
    }

    return {
      exactError: issues.join(' | '),
      exactSolutions: Array.from(new Set(exactSolutions)),
    };
  };

  useEffect(() => {
    saveInstitutionToStorage(institution);
  }, [institution]);


  useEffect(() => {
    saveLockedSlotsToStorage(lockedSlots);
  }, [lockedSlots]);


  useEffect(() => {
    return () => {
      if (shakeTimerRef.current !== null) {
        window.clearTimeout(shakeTimerRef.current);
      }
    };
  }, []);
const triggerShake = (msg: string): void => {
    setValidationError(msg);
    setShakeValidation(false);
    window.requestAnimationFrame(() => {
      setShakeValidation(true);
      if (shakeTimerRef.current !== null) {
        window.clearTimeout(shakeTimerRef.current);
      }
      shakeTimerRef.current = window.setTimeout(() => {
        setShakeValidation(false);
      }, 420);
    });
  };
  
  const prevSolverRunningRef = useRef<boolean>(false);


  useEffect(() => {
    const wasRunning = prevSolverRunningRef.current;
    prevSolverRunningRef.current = Boolean(solver.isRunning);

    if (wasRunning && !solver.isRunning) {
      const solverErr =
        (solver as { error?: unknown }).error ??
        (solver as { result?: { error?: unknown } }).result?.error;

      if (solverErr) {
        const errMsg =
          typeof solverErr === 'string'
            ? solverErr
            : solverErr instanceof Error
              ? solverErr.message
              : 'Unable to solve timetable constraints.';
        setStatusMessage('');
        triggerShake(`Generation Error (Solver Engine): ${errMsg}`);
        return;
      }

      const hasTimetable = Boolean(
        (solver as { result?: unknown }).result ||
          (solver as { timetable?: unknown }).timetable ||
          (solver as { schedule?: unknown }).schedule
      );

      if (!hasTimetable) {
        setStatusMessage('');
        triggerShake(
          'Generation Error (Timetable Solver): No valid timetable could be generated. Check Periods, Assign Periods, Teachers, Subjects, and Concessions / Blocking rules.'
        );
        return;
      }

      setStatusMessage('Timetable generated successfully.');
    }
  }, [solver.isRunning, solver, triggerShake]);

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

  const visibleListPeriods = useMemo(
    () =>
      institution.config.periods
        .map((period, idx) => ({ period, idx }))
        .filter(({ period }) => period.kind !== 'break'),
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

  const isTeacherDayDisabled = (
    teacher: Teacher,
    dayIndex: number,
    periodsCount: number,
  ): boolean => {
    if (periodsCount <= 0) return false;
    const row = teacher.availability?.[dayIndex];
    if (!Array.isArray(row) || row.length === 0) return false;
    return row.every((val) => val === false);
  };

  const setTeacherDayDisabledState = (
    teacherId: string,
    dayIndex: number,
    disabled: boolean,
  ): void => {
    stageDraft((prev) => {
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
    }, disabled ? 'Full day disabled for teacher in draft — click Save.' : 'Day enabled for teacher in draft — click Save.');
  };

  const setTeacherPeriodOnDayState = (
    teacherId: string,
    dayIndex: number,
    periodIndex: number,
    available: boolean,
  ): void => {
    stageDraft((prev) => {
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

  const applyPeriodAssignmentRule = (
    prev: Institution,
    rule: Omit<PeriodAssignmentRule, 'id'>,
  ): Institution => {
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

  const removePeriodAssignmentRule = (ruleId: string): void => {
    stageDraft((prev) => {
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
      const nextMap: PeriodDisabledMap = { ...currentMap };
      if (nextDays.length === 0) {
        delete nextMap[periodKey];
      } else {
        nextMap[periodKey] = nextDays;
      }
      return writeDisabledDaysByPeriod(prev, nextMap);
    }, 'Period day exceptions updated in draft — click Save.');
  };

  const handleGenerate = (): void => {
  try {
    setValidationError('');
    setStatusMessage('');

    if (solver.isRunning) {
      setStatusMessage('');
      triggerShake('Generation Status (Solver Engine): Timetable generation is already in progress.');
      return;
    }

    const targetInstitution = institution;

    if (hasDraftChanges) {
      setStatusMessage('');
      triggerShake('Unsaved Changes (Actions / Advanced): Please click Save before generating the timetable.');
      return;
    }

    if (targetInstitution.config.periods.length === 0 || teachingPeriodsCount === 0) {
      setStatusMessage('');
      triggerShake('Configuration Error (Actions -> Periods): Add at least one teaching period and click Save.');
      return;
    }
    if (targetInstitution.classes.length === 0) {
      setStatusMessage('');
      triggerShake('Validation Error (Actions -> Classes): Add at least one class and click Save.');
      return;
    }
    if (targetInstitution.teachers.length === 0) {
      setStatusMessage('');
      triggerShake('Validation Error (Actions -> Teachers): Add at least one teacher and click Save.');
      return;
    }
    if (targetInstitution.subjects.length === 0) {
      setStatusMessage('');
      triggerShake('Validation Error (Actions -> Subjects): Add at least one subject and click Save.');
      return;
    }

    setConfirmResetOpen(false);
    setStatusMessage('');


    try {
      setSolverSolutions([]);
      solver.start({ institution: targetInstitution, lockedSlots });
    } catch (err) {
      setStatusMessage('');
      const reason =
        err instanceof Error && err.message
          ? err.message
          : 'Unexpected failure while running the solver.';
      const diag = buildExactDiagnostic(reason, targetInstitution, lockedSlots);
      setSolverSolutions(diag.exactSolutions);
      triggerShake(`Generation Error (Solver Engine): ${diag.exactError}`);
    }
  } catch (err) {
    setStatusMessage('');
    const reason =
      err instanceof Error && err.message
        ? err.message
        : 'Unable to start timetable generation.';
    setSolverSolutions([
      'Check draft data and constraints, click Save, and click Generate again.',
    ]);
    triggerShake(`Generation Error (Timetable Generator): ${reason}`);
  }
};

useEffect(() => {
    const res = solver.result as any;
    if (!res) return;
    const statusText = String(res?.status ?? '').toLowerCase();
    if (
      statusText.includes('fail') ||
      statusText.includes('infeasible') ||
      statusText.includes('error') ||
      (Array.isArray(res?.slots) && res.slots.length === 0)
    ) {
      const reason =
        res?.message ||
        res?.reason ||
        `Solver finished with status "${res?.status ?? 'unknown'}".`;
      const diag = buildExactDiagnostic(reason, institution, lockedSlots);
      setSolverSolutions(diag.exactSolutions);
      triggerShake(`Generation Error (Solver Engine): ${diag.exactError}`);
    }
  }, [solver.result, institution, lockedSlots]);
  const buildExportPayloadFromSolver = (): ExportTimetablePayload | null => {
    const rawSlots = solver.result?.slots ?? [];
    if (!rawSlots.length) {
      triggerShake('Please click Generate first to create a timetable before exporting.');
      return null;
    }

    const classMap = new Map(institution.classes.map((c) => [c.id, c]));
    const subjectMap = new Map(institution.subjects.map((s) => [s.id, s]));
    const teacherMap = new Map(institution.teachers.map((t) => [t.id, t]));

    const periods = institution.config.periods.map((p, idx) => ({
      id: String(idx),
      label: p.kind === 'break' ? 'Break' : p.label,
      timeRange:
        p.startTime && p.endTime ? `${p.startTime} - ${p.endTime}` : undefined,
    }));

    const classes: ExportClassTimetable[] = institution.classes.map((cls) => {
      const grid: Record<string, Record<string, ExportSlot | null>> = {};
      for (const day of institution.config.workingDays) {
        grid[day] = {};
        for (let pIdx = 0; pIdx < institution.config.periods.length; pIdx++) {
          const periodDef = institution.config.periods[pIdx];
          if (periodDef?.kind === 'break') {
            grid[day][String(pIdx)] = { subject: 'Break', teacher: '' };
          } else {
            grid[day][String(pIdx)] = null;
          }
        }
      }
      return {
        classId: cls.id,
        className: cls.name,
        academicYear: '2025-26',
        grid,
      };
    });

    const classLookup = new Map(classes.map((c) => [c.classId, c]));

    for (const slot of rawSlots) {
      const { day, periodIndex } = getSlotDayAndPeriod(
        slot,
        institution.config.workingDays,
        institution.config.periods,
      );
      if (!day || periodIndex < 0) continue;

      const sRecord = slot as unknown as {
        classId?: string;
        subjectId?: string;
        teacherId?: string;
      };

      const targetClass = sRecord.classId ? classLookup.get(sRecord.classId) : undefined;
      if (!targetClass) continue;

      const subjName =
        (sRecord.subjectId && subjectMap.get(sRecord.subjectId)?.name) ||
        (sRecord.subjectId && subjectMap.get(sRecord.subjectId)?.code) ||
        'Subject';

      const tchrName =
        (sRecord.teacherId && teacherMap.get(sRecord.teacherId)?.name) ||
        '';

      targetClass.grid[day][String(periodIndex)] = {
        subject: subjName,
        teacher: tchrName,
      };
    }

    return {
      institutionTitle: institution.name || 'Timetable',
      academicYear: '2025-26',
      generatedDate: new Date().toLocaleDateString(),
      days: institution.config.workingDays,
      periods,
      classes,
    };
  };

  const handleExportColorExcel = async (): Promise<void> => {
    const payload = buildExportPayloadFromSolver();
    if (!payload) return;
    await downloadColorCodedTimetableExcel(payload, 'Timetable_Color_Coded.xlsx');
  };

  const handleExportColorPdf = (): void => {
    const payload = buildExportPayloadFromSolver();
    if (!payload) return;
    exportTimetableToPdfView(payload);
  };
  const handleSaveDraft = (): void => {
    if (!hasDraftChanges) {
      setValidationError('');
      setStatusMessage('Nothing to save — no unsaved changes to apply.');
      return;
    }
    const normalized = normalizeInstitution(draft);
    const maxPeriodIdx = Math.max(0, normalized.config.periods.length - 1);

    setInstitution(normalized);
    saveInstitutionToStorage(normalized);
    setDraft(cloneInstitution(normalized));
    setHasDraftChanges(false);
    setValidationError('');
    setSolverSolutions([]);
    setShowErrorDetails(false);

    if (selectedEditPeriodIdx !== '') {
      const idx = Number(selectedEditPeriodIdx);
      if (!Number.isInteger(idx) || idx < 0 || idx > maxPeriodIdx) {
        setSelectedEditPeriodIdx('');
      }
    }
    if (selectedRemovePeriodIdx !== '') {
      const idx = Number(selectedRemovePeriodIdx);
      if (!Number.isInteger(idx) || idx < 0 || idx > maxPeriodIdx) {
        setSelectedRemovePeriodIdx('');
      }
    }
    if (blockingPeriodSelect !== '') {
      const idx = Number(blockingPeriodSelect);
      if (!Number.isInteger(idx) || idx < 0 || idx > maxPeriodIdx) {
        setBlockingPeriodSelect('');
      }
    }

    setStatusMessage('Changes saved.');
  };

  const handleConfirmReset = (): void => {
    clearSavedWorkspaceStorage();
    const fresh = createBlankInstitution();
    setInstitution(fresh);
    setLockedSlots([]);
    setDraft(cloneInstitution(fresh));
    setHasDraftChanges(false);
    setConcessionEditOpen(false);
    setConcessionTeacherId('');
    setConcessionDaySelect('');
    setConcessionPeriodSelect('');
    setBlockingScope('teacher');
    setBlockingDaySelect('ALL');
    setBlockingPeriodSelect('');
    setBlockingTargetId('');
    setSelectedTeacherId('');
    setSelectedEditClassId('');
    setSelectedRemoveClassId('');
    setSelectedRemoveTeacherId('');
    setSelectedEditSubjectId('');
    setSelectedRemoveSubjectId('');
    setSelectedEditPeriodIdx('');
    setSelectedRemovePeriodIdx('');
    setClassNameInput('');
    setTeacherNameInput('');
    setTeacherCodeInput('');
    setSubjectNameInput('');
    setSubjectCodeInput('');
    setSubjectPeriodsInput('');
    setSubjectClassIdInput('');
    setAssignClassFilter('');
    setSubjectFilterClassId('');
    setListAssignedTeacherId('');
    setNewPeriodLabel('');
    setNewPeriodStart('09:00');
    setNewPeriodEnd('09:45');
    setPeriodGapMinutes(45);
    setNewPeriodUnselectedDays([]);
    setValidationError('');
    setSolverSolutions([]);
    setShowErrorDetails(false);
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
      const alreadyAllocatedToThisClass = existingAllocations.some(
        (a) => a.subjectId === sub.id && a.target.classIds.includes(classId),
      );
      if (alreadyAllocatedToThisClass) return [];

      const matchedTeacher =
        teachers.find((t) => t.subjectIds.includes(sub.id)) ??
        teachers[(idx + classIndex) % teachers.length];
      if (!matchedTeacher) return [];

      const existingPeriods =
        existingAllocations.find(
          (a) => a.subjectId === sub.id && a.target.classIds.includes(classId),
        )?.periodsPerWeek ??
        existingAllocations.find((a) => a.subjectId === sub.id)?.periodsPerWeek;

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
    selectedClassId: string,
    subjectIndex = 0,
  ): LessonAllocation[] => {
    const clamped = clampPeriods(periodsPerWeek, DEFAULT_SUBJECT_PERIODS);
    const targetClasses = classes.filter((c) => c.id === selectedClassId);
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
    selectedClassId: string,
    subjectIndex = 0,
  ): LessonAllocation[] => {
    const clamped = clampPeriods(periodsPerWeek, DEFAULT_SUBJECT_PERIODS);
    const existingForSub = allocations.filter((a) => a.subjectId === subjectId);
    if (existingForSub.length > 0) {
      const updatedExisting = allocations.map((a) =>
        a.subjectId === subjectId ? { ...a, periodsPerWeek: clamped } : a,
      );
      if (!selectedClassId) return updatedExisting;

      const presentClassIds = new Set(
        existingForSub.flatMap((a) => a.target.classIds),
      );
      if (presentClassIds.has(selectedClassId)) return updatedExisting;

      const fallbackTeacherId =
        existingForSub[0].teacherIds[0] ??
        teachers[subjectIndex % Math.max(1, teachers.length)]?.id ??
        'tch_default';

      return [
        ...updatedExisting,
        {
          id: `alloc_sub_${subjectId}_${selectedClassId}_${Date.now()}`,
          subjectId,
          teacherIds: [fallbackTeacherId],
          target: { classIds: [selectedClassId], subBatchIds: [] },
          periodsPerWeek: clamped,
          blockSize: toBlockSize(1),
        },
      ];
    }

    const created = buildAllocationsForSubject(
      subjectId,
      clamped,
      classes,
      teachers,
      selectedClassId,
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
      .map((r) => r.classes || r.name || r.class || r.classname || r['class name'] || '')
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
        maxConsecutivePeriods: DEFAULT_MAX_CONSECUTIVE,
        availability: makeAvailability(prev.config.workingDays.length, prev.config.periods.length, true),
      };
      return { ...prev, teachers: [...prev.teachers, teacher] };
    }, `Added "${trimmed}" to draft — click Save.`);
    setSelectedTeacherId(id);
    setConcessionTeacherId((prev) => prev || id);
    if (blockingScope === 'teacher') {
      setBlockingTargetId((prev) => prev || id);
    }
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
      triggerShake('No valid teacher names found in file.');
      return;
    }
    stageDraft(
      (prev) => ({ ...prev, teachers: [...prev.teachers, ...added] }),
      `Added ${added.length} teachers to draft — click Save.`,
    );
    setSelectedTeacherId((prev) => prev || added[0].id);
    setConcessionTeacherId((prev) => prev || added[0].id);
    if (blockingScope === 'teacher') {
      setBlockingTargetId((prev) => prev || added[0].id);
    }
  };

  const handleAddSubject = (e: React.FormEvent): void => {
    e.preventDefault();
    const trimmed = subjectNameInput.trim();
    if (!trimmed) {
      triggerShake('Please enter a subject name.');
      return;
    }
    if (!subjectClassIdInput) {
      triggerShake('Please select a class for this subject (class selection is mandatory).');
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
    if (blockingScope === 'subject') {
      setBlockingTargetId((prev) => prev || subId);
    }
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
      triggerShake('Select a class or include a valid "class" column in the file before importing subjects.');
      return;
    }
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
    if (blockingScope === 'subject') {
      setBlockingTargetId((prev) => prev || added[0].id);
    }
  };

  const handleAddPeriod = (e: React.FormEvent): void => {
    e.preventDefault();
    const teachingCount = draft.config.periods.filter((p) => p.kind === 'teaching').length;
    const breakCount = draft.config.periods.filter((p) => p.kind === 'break').length;
    const baseLabel =
      newPeriodLabel.trim() ||
      (newPeriodKind === 'break'
        ? breakCount === 0
          ? 'Break'
          : `Break ${breakCount + 1}`
        : `P${teachingCount + 1}`);

    const existingLabels = new Set(
      draft.config.periods.map((p) => p.label.trim().toLowerCase()),
    );
    let label = baseLabel;
    let suffix = 2;
    while (existingLabels.has(label.trim().toLowerCase())) {
      label = `${baseLabel} (${suffix})`;
      suffix += 1;
    }

    const startVal = newPeriodStart || '09:00';
    const gapVal = getDurationMinutes(startVal, newPeriodEnd, periodGapMinutes);
    const endVal = newPeriodEnd || computeNextEndTime(startVal, gapVal);

    const hasExactDuplicateSlot = draft.config.periods.some(
      (p) =>
        p.kind === newPeriodKind &&
        p.startTime === startVal &&
        p.endTime === endVal &&
        p.label.trim().toLowerCase() === label.trim().toLowerCase(),
    );
    if (hasExactDuplicateSlot) {
      setValidationError(`Period "${label}" (${startVal} - ${endVal}) already exists.`);
      return;
    }

    const nextIdx = draft.config.periods.length;
    const nextPeriod: PeriodDefinition = {
      index: nextIdx,
      label,
      startTime: startVal,
      endTime: endVal,
      kind: newPeriodKind,
    };
    const chosenUnselectedDays = [...newPeriodUnselectedDays];

    stageDraft((prev) => {
      const updated = reindexPeriods([...prev.config.periods, nextPeriod]);
      const insertedIdx = updated.findIndex(
        (p) =>
          p.label === label &&
          p.startTime === startVal &&
          p.endTime === endVal &&
          p.kind === newPeriodKind,
      );
      const effectiveIdx = insertedIdx >= 0 ? insertedIdx : updated.length - 1;
      const effectivePeriod = updated[effectiveIdx] ?? nextPeriod;
      const periodKey = getPeriodKey(effectivePeriod, effectiveIdx);

      const currentMap = readDisabledDaysByPeriod(prev);
      const nextMap: PeriodDisabledMap = { ...currentMap };
      if (chosenUnselectedDays.length > 0) {
        nextMap[periodKey] = chosenUnselectedDays;
      }
      return writeDisabledDaysByPeriod(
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
        nextMap,
      );
    }, `Added "${label}" to draft — click Save.`);

    setValidationError('');
    setBlockingPeriodSelect((prev) => prev || String(nextIdx));
    setPeriodGapMinutes(gapVal);
    setNewPeriodLabel('');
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
      triggerShake('At least one teaching period must remain when periods are present.');
      return;
    }
    const targetKey = getPeriodKey(target, indexToRemove);
    stageDraft((prev) => {
      const updated = reindexPeriods(prev.config.periods.filter((_, idx) => idx !== indexToRemove));
      const currentMap = readDisabledDaysByPeriod(prev);
      const nextMap: PeriodDisabledMap = { ...currentMap };
      delete nextMap[targetKey];
      const existingRules = readPeriodAssignmentRules(prev)
        .filter((r) => r.periodIndex !== indexToRemove)
        .map((r) => ({
          ...r,
          periodIndex: r.periodIndex > indexToRemove ? r.periodIndex - 1 : r.periodIndex,
        }));
      return writePeriodAssignmentRules(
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
          nextMap,
        ),
        existingRules,
      );
    }, `Removed "${target.label}" from draft — click Save.`);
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

  const activeConcessionTeacher = useMemo(
    () => draft.teachers.find((t) => t.id === concessionTeacherId) ?? null,
    [draft.teachers, concessionTeacherId],
  );

  const activeConcessionDisabledSlots = useMemo(() => {
    if (!activeConcessionTeacher) return [];
    const pCount = draft.config.periods.length;
    const dCount = draft.config.workingDays.length;
    const items: { day: WorkingDay; dayIndex: number; periodIndex: number; periodLabel: string }[] = [];
    for (let dIdx = 0; dIdx < dCount; dIdx++) {
      const day = draft.config.workingDays[dIdx];
      for (let pIdx = 0; pIdx < pCount; pIdx++) {
        if (activeConcessionTeacher.availability?.[dIdx]?.[pIdx] === false) {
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
  }, [activeConcessionTeacher, draft.config.workingDays, draft.config.periods]);

  const draftAssignmentRules = useMemo(
    () => readPeriodAssignmentRules(draft),
    [draft],
  );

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

  const savedDisabledDaysByPeriod = useMemo(
    () => readDisabledDaysByPeriod(institution),
    [institution],
  );

  const draftDisabledDaysByPeriod = useMemo(
    () => readDisabledDaysByPeriod(draft),
    [draft],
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
      const periodDef = institution.config.periods[periodIndex];
      const pKey = periodDef ? getPeriodKey(periodDef, periodIndex) : '';
      const disabledDays = pKey ? savedDisabledDaysByPeriod[pKey] ?? [] : [];
      if (disabledDays.includes(day)) continue;
      const key = `${day}:${periodIndex}`;
      const arr = map.get(key) ?? [];
      arr.push(slot);
      map.set(key, arr);
    }
    return map;
  }, [solver.result, institution.config.workingDays, institution.config.periods, savedDisabledDaysByPeriod]);

  const listTabs: { id: ListTab; label: string }[] = [
    { id: 'classes', label: `Classes (${institution.classes.length})` },
    { id: 'teachers', label: `Teachers (${institution.teachers.length})` },
    { id: 'subjects', label: `Subjects (${institution.subjects.length})` },
    { id: 'days', label: `Days (${institution.config.workingDays.length})` },
    { id: 'periods', label: `Periods (${teachingPeriodsCount})` },
  ];

  const actionTabs: { id: ActionTab; label: string }[] = [
    { id: 'classes', label: `Classes (${draft.classes.length})` },
    { id: 'teachers', label: `Teachers (${draft.teachers.length})` },
    { id: 'subjects', label: `Subjects (${draft.subjects.length})` },
    { id: 'days', label: 'Days' },
    { id: 'periods', label: `Periods (${draft.config.periods.filter((p) => p.kind === 'teaching').length})` },
    { id: 'assign', label: 'Assign Periods' },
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
                onClick={handleExportColorExcel}
                className="btn-tab"
              >
                Export Excel
              </button>
              <button
                type="button"
                onClick={handleExportColorPdf}
                className="btn-tab"
              >
                Export PDF
              </button>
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
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: '12px',
                flexWrap: 'wrap',
              }}
            >
              <span>{validationError}</span>
              <button
                type="button"
                onClick={() => setShowErrorDetails((prev) => !prev)}
                style={{
                  padding: '4px 10px',
                  fontSize: '12px',
                  fontWeight: 600,
                  borderRadius: '6px',
                  border: '1px solid currentColor',
                  background: 'transparent',
                  cursor: 'pointer',
                }}
              >
                {showErrorDetails ? 'Hide Details' : 'View Details'}
              </button>
            </div>

            {showErrorDetails && (
              <div
                style={{
                  marginTop: '10px',
                  paddingTop: '10px',
                  borderTop: '1px solid rgba(0, 0, 0, 0.14)',
                  fontSize: '13px',
                  lineHeight: 1.55,
                }}
              >
                <div>
                  <strong>Exact Cause:</strong>
                </div>
                <div style={{ margin: '4px 0 10px 0' }}>{validationError}</div>
                <div>
                  <strong>Exact Solution:</strong>
                </div>
                <ol style={{ margin: '6px 0 0 18px', padding: 0 }}>
                  {(solverSolutions.length > 0
                    ? solverSolutions
                    : [
                        'Check the reported class, teacher, subject, period, or constraint conflict above.',
                        'Click Save and then click Generate again.',
                      ]
                  ).map((sol, idx) => (
                    <li key={idx}>{sol}</li>
                  ))}
                </ol>
              </div>
            )}
          </div>
        )}
        {solver.isRunning && !validationError && (
          <div className="alert-info" role="status">
            Generating timetable...
          </div>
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

          {listTab === 'periods' && (() => {
            const to12Hour = (timeStr?: string): string => {
              if (!timeStr) return '';
              const match = String(timeStr).trim().match(/^(\d{1,2}):(\d{2})/);
              if (!match) return String(timeStr);
              let hour = parseInt(match[1], 10);
              const minute = match[2];
              const suffix = hour >= 12 ? 'PM' : 'AM';
              hour = hour % 12;
              if (hour === 0) hour = 12;
              return `${hour}:${minute} ${suffix}`;
            };

            const timeToMinutes = (timeStr?: string): number => {
              if (!timeStr) return 99999;
              const match = String(timeStr).trim().match(/^(\d{1,2}):(\d{2})/);
              if (!match) return 99999;
              return parseInt(match[1], 10) * 60 + parseInt(match[2], 10);
            };

            const sourcePeriods =
              Array.isArray(draft?.config?.periods) && draft.config.periods.length > 0
                ? draft.config.periods.map((period, idx) => ({ period, idx }))
                : visibleListPeriods || [];

            const rawItems = sourcePeriods.map(({ period: p, idx }) => {
              const labelText = String(p?.label ?? '').trim();
              const isBreak =
                (p as { kind?: string } | undefined)?.kind === 'break' ||
                /^break\b/i.test(labelText);
              const startMins = timeToMinutes(p?.startTime);
              const endMins = timeToMinutes(p?.endTime);
              const start12 = to12Hour(p?.startTime);
              const end12 = to12Hour(p?.endTime);
              const timeRange =
                start12 && end12 ? `${start12} – ${end12}` : start12 || end12 || '—';

              return {
                key: `${p?.index ?? idx}_${labelText || idx}_${idx}`,
                isBreak,
                startMins,
                endMins,
                timeRange,
                rawLabel: labelText,
              };
            });

            const uniqueItems: typeof rawItems = [];
            const seenKeys = new Set<string>();
            for (const item of rawItems) {
              const normalizedLabel = item.rawLabel.toLowerCase();
              const dedupKey = normalizedLabel
                ? `${item.isBreak ? 'BREAK' : 'TEACH'}__${normalizedLabel}__${item.startMins}__${item.endMins}`
                : `${item.isBreak ? 'BREAK' : 'TEACH'}__${item.startMins}__${item.endMins}`;
              if (!seenKeys.has(dedupKey)) {
                seenKeys.add(dedupKey);
                uniqueItems.push(item);
              }
            }

            uniqueItems.sort((a, b) =>
              a.startMins !== b.startMins ? a.startMins - b.startMins : a.endMins - b.endMins,
            );

            let teachingCounter = 1;
            const rows = uniqueItems.map((item) => {
              if (item.isBreak) {
                return {
                  key: item.key,
                  periodTitle: item.rawLabel || 'Break',
                  badgeText: 'Break',
                  isBreak: true,
                  timeRange: item.timeRange,
                };
              }

              const periodTitle = item.rawLabel || `P${teachingCounter}`;
              teachingCounter += 1;

              return {
                key: item.key,
                periodTitle,
                badgeText: 'Teaching',
                isBreak: false,
                timeRange: item.timeRange,
              };
            });

            if (rows.length === 0) {
              return (
                <div style={{ fontSize: 13, color: '#64748b', padding: '12px 0' }}>
                  No periods added yet.
                </div>
              );
            }

            return (
              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: 'repeat(auto-fill, minmax(240px, 1fr))',
                  gap: 10,
                }}
              >
                {rows.map((row) => (
                  <div
                    key={row.key}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      padding: '10px 14px',
                      borderRadius: 8,
                      border: row.isBreak ? '1px solid #fed7aa' : '1px solid #e2e8f0',
                      backgroundColor: row.isBreak ? '#fff7ed' : '#ffffff',
                      boxShadow: '0 1px 2px rgba(15, 23, 42, 0.04)',
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                      <span
                        style={{
                          fontSize: 14,
                          fontWeight: 700,
                          color: row.isBreak ? '#c2410c' : '#0f172a',
                        }}
                      >
                        {row.periodTitle}
                      </span>
                      <span
                        style={{
                          padding: '2px 8px',
                          borderRadius: 999,
                          fontSize: 11,
                          fontWeight: 600,
                          backgroundColor: row.isBreak ? '#ffedd5' : '#eff6ff',
                          color: row.isBreak ? '#9a3412' : '#1d4ed8',
                        }}
                      >
                        {row.badgeText}
                      </span>
                    </div>
                    <span
                      style={{
                        fontSize: 12,
                        fontWeight: 500,
                        color: '#475569',
                      }}
                    >
                      {row.timeRange}
                    </span>
                  </div>
                ))}
              </div>
            );
          })()}

          {listTab === 'assigned' && (() => {
            const rows: Array<{
              className: string;
              subjectName: string;
              periods: number;
            }> = [];

            if (listAssignedTeacherId) {
              const matchingAssignments = teacherPeriodAssignments.filter(
                (a) => String(a.teacherId) === String(listAssignedTeacherId)
              );

              for (const a of matchingAssignments) {
                const scopeClass =
                  a.scopeMode === 'classwise'
                    ? draft.classes.find((c) => String(c.id) === String(a.classId))
                    : undefined;

                for (const [subId, sel] of Object.entries(a.subjects || {})) {
                  if (!sel?.selected) continue;
                  const subObj = draft.subjects.find(
                    (s) => String(s.id ?? s.code ?? s.name) === String(subId)
                  );
                  const subName = subObj
                    ? `${subObj.name}${subObj.code ? ` (${subObj.code})` : ''}`
                    : String(subId);
                  const className =
                    scopeClass?.name ||
                    (subObj as { className?: string } | undefined)?.className ||
                    'All Classes';
                  const periodsVal = parseInt(String(sel.periods || '0'), 10);
                  rows.push({
                    className,
                    subjectName: subName,
                    periods: Number.isNaN(periodsVal) ? 0 : periodsVal,
                  });
                }
              }

              rows.sort((r1, r2) => {
                const cCmp = r1.className.localeCompare(r2.className);
                return cCmp !== 0 ? cCmp : r1.subjectName.localeCompare(r2.subjectName);
              });
            }

            const totalPeriods = rows.reduce((sum, r) => sum + r.periods, 0);

            return (
              <div>
                <div
                  style={{
                    maxHeight: 150,
                    overflowY: 'auto',
                    border: '1px solid #cbd5e1',
                    borderRadius: 8,
                    marginBottom: 12,
                    backgroundColor: '#f8fafc',
                    padding: 6,
                  }}
                >
                  {draft.teachers.map((t, idx) => {
                    const tid = String(t.id ?? t.code ?? t.name ?? idx);
                    const label = `${t.name}${t.code ? ` (${t.code})` : ''}`;
                    const active = String(listAssignedTeacherId) === tid;
                    return (
                      <button
                        key={tid}
                        type="button"
                        onClick={() => setListAssignedTeacherId(tid)}
                        style={{
                          display: 'block',
                          width: '100%',
                          textAlign: 'left',
                          padding: '6px 10px',
                          borderRadius: 6,
                          border: 'none',
                          backgroundColor: active ? '#1d4ed8' : 'transparent',
                          color: active ? '#ffffff' : '#0f172a',
                          fontSize: 12,
                          fontWeight: active ? 600 : 500,
                          cursor: 'pointer',
                        }}
                      >
                        {label}
                      </button>
                    );
                  })}
                </div>

                {!listAssignedTeacherId ? (
                  <div style={{ fontSize: 12, color: '#64748b' }}>
                    Select a teacher from the list above to view class-wise assigned periods.
                  </div>
                ) : rows.length === 0 ? (
                  <div style={{ fontSize: 12, color: '#64748b' }}>
                    No assigned subjects found for the selected teacher.
                  </div>
                ) : (
                  <table
                    style={{
                      width: '100%',
                      borderCollapse: 'collapse',
                      fontSize: 12,
                      border: '1px solid #cbd5e1',
                    }}
                  >
                    <thead>
                      <tr style={{ backgroundColor: '#f8fafc' }}>
                        <th
                          style={{
                            textAlign: 'left',
                            padding: '8px 12px',
                            borderBottom: '1px solid #cbd5e1',
                            borderRight: '1px solid #e2e8f0',
                          }}
                        >
                          Class
                        </th>
                        <th
                          style={{
                            textAlign: 'left',
                            padding: '8px 12px',
                            borderBottom: '1px solid #cbd5e1',
                            borderRight: '1px solid #e2e8f0',
                          }}
                        >
                          Subject
                        </th>
                        <th
                          style={{
                            textAlign: 'center',
                            padding: '8px 12px',
                            borderBottom: '1px solid #cbd5e1',
                            width: 130,
                          }}
                        >
                          Assigned Periods
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {rows.map((r, i) => (
                        <tr key={`${r.className}-${r.subjectName}-${i}`}>
                          <td
                            style={{
                              padding: '7px 12px',
                              borderBottom: '1px solid #e2e8f0',
                              borderRight: '1px solid #e2e8f0',
                              fontWeight: 600,
                            }}
                          >
                            {r.className}
                          </td>
                          <td
                            style={{
                              padding: '7px 12px',
                              borderBottom: '1px solid #e2e8f0',
                              borderRight: '1px solid #e2e8f0',
                            }}
                          >
                            {r.subjectName}
                          </td>
                          <td
                            style={{
                              padding: '7px 12px',
                              borderBottom: '1px solid #e2e8f0',
                              textAlign: 'center',
                              fontWeight: 600,
                            }}
                          >
                            {r.periods}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                    <tfoot>
                      <tr style={{ backgroundColor: '#f1f5f9' }}>
                        <td
                          colSpan={2}
                          style={{
                            padding: '8px 12px',
                            textAlign: 'right',
                            fontWeight: 700,
                            borderRight: '1px solid #e2e8f0',
                          }}
                        >
                          Total Periods
                        </td>
                        <td
                          style={{
                            padding: '8px 12px',
                            textAlign: 'center',
                            fontWeight: 700,
                          }}
                        >
                          {totalPeriods}
                        </td>
                      </tr>
                    </tfoot>
                  </table>
                )}
              </div>
            );
          })()}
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

          {actionTab === 'assign' && (
            (() => {
              const isClassFiltered =
                assignClassFilter !== 'ALL' && Boolean(assignClassFilter);
              const selectedAssignClass = isClassFiltered
                ? draft.classes.find((c) => String(c.id) === String(assignClassFilter))
                : undefined;

              const filteredSubjects = isClassFiltered
                ? draft.subjects.filter((s) => {
                    const hasClassInAlloc = draft.allocations.some(
                      (a) =>
                        a.subjectId === s.id &&
                        a.target.classIds.map(String).includes(String(assignClassFilter)),
                    );
                    const hasDirectClassId =
                      String((s as { classId?: string }).classId ?? '') ===
                      String(assignClassFilter);
                    return hasClassInAlloc || hasDirectClassId;
                  })
                : draft.subjects;

              const totalSubjectPeriods = filteredSubjects.reduce(
                (sum, sub) => sum + getSubjectPeriodsPerWeek(draft, sub.id),
                0,
              );

              const assignedFromArray = Array.isArray(teacherPeriodAssignments)
                ? teacherPeriodAssignments.reduce((sum, a) => {
                    if (!a || !a.subjects || typeof a.subjects !== 'object') {
                      return sum;
                    }
                    if (isClassFiltered && a.classId) {
                      if (String(a.classId) !== String(assignClassFilter)) {
                        return sum;
                      }
                    }

                    const subTotal = Object.entries(a.subjects).reduce(
                      (inner, [subId, sel]: [string, any]) => {
                        if (!sel?.selected) return inner;
                        if (isClassFiltered) {
                          const subObj = draft.subjects.find(
                            (s) =>
                              String(s.id ?? s.code ?? s.name) === String(subId),
                          );
                          const belongsToClass =
                            (subObj &&
                              filteredSubjects.some((fs) => fs.id === subObj.id)) ||
                            (a.classId &&
                              String(a.classId) === String(assignClassFilter));
                          if (!belongsToClass) return inner;
                        }
                        const pVal = parseInt(String(sel?.periods ?? '0'), 10);
                        return inner + (Number.isNaN(pVal) ? 0 : pVal);
                      },
                      0,
                    );
                    return sum + subTotal;
                  }, 0)
                : 0;

              const totalAssignedPeriods =
                assignedFromArray > 0 ? assignedFromArray : totalSubjectPeriods;

              const teachingPeriodsCount = draft.config.periods.filter(
                (p) => p.kind !== 'break',
              ).length;
              const workingDaysCount = draft.config.workingDays.length;
              const classesCountForCapacity = isClassFiltered
                ? 1
                : draft.classes.length;
              const draftDisabledSlotCount = Object.values(
                draftDisabledDaysByPeriod,
              ).reduce(
                (acc, daysArr) =>
                  acc + (Array.isArray(daysArr) ? daysArr.length : 0),
                0,
              );
              const totalAvailableSlots = Math.max(
                0,
                classesCountForCapacity * workingDaysCount * teachingPeriodsCount -
                  classesCountForCapacity * draftDisabledSlotCount,
              );

              const isOverCapacity =
                totalAvailableSlots > 0 &&
                totalAssignedPeriods > totalAvailableSlots;
              const diff = totalAssignedPeriods - totalAvailableSlots;

              const scopeLabel = isClassFiltered
                ? `${selectedAssignClass?.name ?? 'Selected Class'}`
                : 'All Classes';

              return (
                <div>
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      flexWrap: 'wrap',
                      gap: '10px',
                      padding: '10px 12px',
                      marginBottom: '12px',
                      borderRadius: '8px',
                      background: isOverCapacity ? '#fef2f2' : '#f8fafc',
                      border: `1px solid ${isOverCapacity ? '#fca5a5' : '#e2e8f0'}`,
                      color: isOverCapacity ? '#991b1b' : '#0f172a',
                      fontSize: '13px',
                    }}
                  >
                    <div
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        flexWrap: 'wrap',
                        gap: '8px',
                      }}
                    >
                      <label
                        htmlFor="assign-class-filter"
                        style={{ fontWeight: 600, fontSize: '12px' }}
                      >
                        Class Filter:
                      </label>
                      <select
                        id="assign-class-filter"
                        value={assignClassFilter}
                        onChange={(e) => setAssignClassFilter(e.target.value)}
                        className="field-select"
                      >
                        <option value="ALL">All Classes</option>
                        {draft.classes.map((c) => (
                          <option key={c.id} value={c.id}>
                            {c.name}
                          </option>
                        ))}
                      </select>

                      <span>
                        <strong>{scopeLabel} Assigned Periods:</strong>{' '}
                        <strong>{totalAssignedPeriods}</strong>
                        {totalAvailableSlots > 0 && (
                          <>
                            {' '}
                            <span>/</span>{' '}
                            <span>
                              Capacity: <strong>{totalAvailableSlots}</strong>{' '}
                              ({classesCountForCapacity}{' '}
                              {classesCountForCapacity === 1 ? 'class' : 'classes'} ×{' '}
                              {workingDaysCount} days × {teachingPeriodsCount}{' '}
                              teaching periods)
                            </span>
                          </>
                        )}
                      </span>
                    </div>

                    <div>
                      {isOverCapacity ? (
                        <strong style={{ color: '#dc2626' }}>
                          Clash in {scopeLabel}: +{diff} period(s) over capacity (
                          {totalAssignedPeriods} assigned vs {totalAvailableSlots}{' '}
                          available)
                        </strong>
                      ) : (
                        <span style={{ color: '#15803d', fontWeight: 600 }}>
                          {totalAvailableSlots > 0
                            ? `${scopeLabel}: Within capacity (${Math.max(0, -diff)} slot(s) spare)`
                            : 'Period count ready'}
                        </span>
                      )}
                    </div>
                  </div>

                  <ActionTeacherAssignmentPanel
                    institution={draft}
                    teachers={draft.teachers}
                    classes={
                      isClassFiltered && selectedAssignClass
                        ? [selectedAssignClass]
                        : draft.classes
                    }
                    subjects={filteredSubjects}
                    getSubjectPeriodsPerWeek={(subId) =>
                      getSubjectPeriodsPerWeek(draft, subId)
                    }
                    getSubjectClassNames={(subId) =>
                      getSubjectClassNames(draft, subId)
                    }
                    assignments={teacherPeriodAssignments}
                    onChange={handleTeacherAssignmentsChange}
                    onSave={handleTeacherAssignmentsChange}
                  />
                </div>
              );
            })()
          )}

                  {actionTab !== 'days' && actionTab !== 'assign' && (
            <div className="mode-bar">
              <button
                type="button"
                onClick={() => setActionMode('add')}
                className={`btn-mode ${actionMode === 'add' ? 'active-add' : ''}`}
              >
                {actionTab === 'periods' ? 'Add Period' : 'Add / Upload'}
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
            draft.classes.length === 0 ? (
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
            )
          )}

          {actionTab === 'classes' && actionMode === 'remove' && (
            draft.classes.length === 0 ? (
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
                        (prev) => {
                          const nextAllocations = prev.allocations.flatMap((a) => {
                            if (!a.target.classIds.includes(target.id)) return [a];
                            const remainingClassIds = a.target.classIds.filter(
                              (cid) => cid !== target.id,
                            );
                            if (remainingClassIds.length === 0) return [];
                            return [
                              {
                                ...a,
                                target: {
                                  ...a.target,
                                  classIds: remainingClassIds,
                                },
                              },
                            ];
                          });

                          return {
                            ...prev,
                            classes: prev.classes.filter((item) => item.id !== target.id),
                            allocations: nextAllocations,
                          };
                        },
                        `Removed "${target.name}" from draft — click Save.`,
                      );

                      handleTeacherAssignmentsChange((prev) =>
                        prev.filter(
                          (assignment) =>
                            !(
                              assignment.scopeMode === 'classwise' &&
                              String(assignment.classId) === String(target.id)
                            ),
                        ),
                      );

                      if (selectedEditClassId === target.id) {
                        setSelectedEditClassId('');
                      }
                      if (assignClassFilter === target.id) {
                        setAssignClassFilter('ALL');
                      }
                      if (subjectFilterClassId === target.id) {
                        setSubjectFilterClassId('ALL');
                      }
                      setSelectedRemoveClassId('');
                    }}
                    className="btn-remove-item"
                  >
                    Remove
                  </button>
                )}
              </div>
            )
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
            draft.teachers.length === 0 ? (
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
            )
          )}

          {actionTab === 'teachers' && actionMode === 'remove' && (
            draft.teachers.length === 0 ? (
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
            )
          )}

          {actionTab === 'subjects' && (
            (() => {
              const filteredSubjects =
                subjectFilterClassId === 'ALL'
                  ? draft.subjects
                  : draft.subjects.filter((s) => {
                      const clsMatch = draft.allocations.some(
                        (a) =>
                          a.subjectId === s.id &&
                          a.target.classIds.includes(subjectFilterClassId),
                      );
                      return (
                        clsMatch ||
                        (s as { classId?: string }).classId === subjectFilterClassId
                      );
                    });

              const totalPeriodsForScope = filteredSubjects.reduce(
                (sum, s) =>
                  sum + getSubjectPeriodsPerWeek(draft, s.id),
                0,
              );

              const selectedClassObj = draft.classes.find(
                (c) => c.id === subjectFilterClassId,
              );

              return (
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    flexWrap: 'wrap',
                    gap: '10px',
                    padding: '10px 12px',
                    marginBottom: '12px',
                    borderRadius: '8px',
                    background: '#f8fafc',
                    border: '1px solid #e2e8f0',
                    fontSize: '13px',
                  }}
                >
                  <div>
                    <strong>
                      {subjectFilterClassId === 'ALL'
                        ? 'All Classes Summary:'
                        : `${selectedClassObj?.name ?? 'Selected Class'} Summary:`}
                    </strong>{' '}
                    <span>
                      Total Subjects: <strong>{filteredSubjects.length}</strong>
                    </span>{' '}
                    <span>·</span>{' '}
                    <span>
                      Total Periods / Week:{' '}
                      <strong>{totalPeriodsForScope}</strong>
                    </span>
                  </div>

                  <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                    <label
                      htmlFor="subject-scope-filter"
                      style={{ fontWeight: 600, fontSize: '12px' }}
                    >
                      Scope:
                    </label>
                    <select
                      id="subject-scope-filter"
                      value={subjectFilterClassId}
                      onChange={(e) => {
                        setSubjectFilterClassId(e.target.value);
                        setSelectedEditSubjectId('');
                        setSelectedRemoveSubjectId('');
                      }}
                      className="field-select"
                    >
                      <option value="ALL">All Classes</option>
                      {draft.classes.map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.name}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>
              );
            })()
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

          {actionTab === 'subjects' && actionMode === 'edit' && (
            (() => {
              const editSubjectsList =
                subjectFilterClassId === 'ALL'
                  ? draft.subjects
                  : draft.subjects.filter((s) => {
                      const clsMatch = draft.allocations.some(
                        (a) =>
                          a.subjectId === s.id &&
                          a.target.classIds.includes(subjectFilterClassId),
                      );
                      return (
                        clsMatch ||
                        (s as { classId?: string }).classId === subjectFilterClassId
                      );
                    });

              return editSubjectsList.length === 0 ? (
                <EmptyActionNotice message="Nothing to edit — no subjects found for this selection." />
              ) : (
                <div className="action-form" style={{ flexWrap: 'wrap', gap: '8px' }}>
                  <select
                    value={selectedEditSubjectId}
                    onChange={(e) => setSelectedEditSubjectId(e.target.value)}
                    className="field-select"
                    style={{ minWidth: 260 }}
                  >
                    <option value="">Select subject to edit</option>
                    {editSubjectsList.map((s) => {
                      const pCount = getSubjectPeriodsPerWeek(draft, s.id);
                      const matchingAllocs = draft.allocations.filter(
                        (a) => a.subjectId === s.id,
                      );
                      const classNames = Array.from(
                        new Set(
                          matchingAllocs.flatMap((a) =>
                            a.target.classIds.map(
                              (cid) =>
                                draft.classes.find((c) => c.id === cid)?.name ??
                                cid,
                            ),
                          ),
                        ),
                      );
                      const clsPrefix =
                        classNames.length > 0 ? `${classNames.join(', ')} · ` : '';
                      return (
                        <option key={s.id} value={s.id}>
                          {clsPrefix}
                          {s.name} ({s.code}) · {pCount} p/wk
                        </option>
                      );
                    })}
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
                              item.id === activeEditSubject.id
                                ? { ...item, name: val }
                                : item,
                            ),
                          }));
                        }}
                        placeholder="Subject name"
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
                              item.id === activeEditSubject.id
                                ? { ...item, code: val }
                                : item,
                            ),
                          }));
                        }}
                        placeholder="Code"
                        className="field-input"
                        style={{ width: 80 }}
                      />
                      <input
                        type="number"
                        min={1}
                        max={40}
                        value={getSubjectPeriodsPerWeek(draft, activeEditSubject.id)}
                        onChange={(e) => {
                          const pVal = clampPeriods(
                            e.target.value,
                            DEFAULT_SUBJECT_PERIODS,
                          );
                          const targetClsId =
                            subjectFilterClassId !== 'ALL'
                              ? subjectFilterClassId
                              : '';
                          stageDraft((prev) => ({
                            ...prev,
                            allocations: upsertSubjectAllocation(
                              prev.allocations,
                              activeEditSubject.id,
                              pVal,
                              prev.classes,
                              prev.teachers,
                              targetClsId,
                            ),
                          }));
                        }}
                        title="Periods per week"
                        className="field-input"
                        style={{ width: 90 }}
                      />
                    </>
                  )}
                </div>
              );
            })()
          )}

          {actionTab === 'subjects' && actionMode === 'remove' && (
            (() => {
              const removeSubjectsList =
                subjectFilterClassId === 'ALL'
                  ? draft.subjects
                  : draft.subjects.filter((s) => {
                      const clsMatch = draft.allocations.some(
                        (a) =>
                          a.subjectId === s.id &&
                          a.target.classIds.includes(subjectFilterClassId),
                      );
                      return (
                        clsMatch ||
                        (s as { classId?: string }).classId === subjectFilterClassId
                      );
                    });

              return removeSubjectsList.length === 0 ? (
                <EmptyActionNotice message="Nothing to remove — no subjects found for this selection." />
              ) : (
                <div className="action-form" style={{ flexWrap: 'wrap', gap: '8px' }}>
                  <select
                    value={selectedRemoveSubjectId}
                    onChange={(e) => setSelectedRemoveSubjectId(e.target.value)}
                    className="field-select"
                    style={{ minWidth: 260 }}
                  >
                    <option value="">Select subject to remove</option>
                    {removeSubjectsList.map((s) => {
                      const pCount = getSubjectPeriodsPerWeek(draft, s.id);
                      const matchingAllocs = draft.allocations.filter(
                        (a) => a.subjectId === s.id,
                      );
                      const classNames = Array.from(
                        new Set(
                          matchingAllocs.flatMap((a) =>
                            a.target.classIds.map(
                              (cid) =>
                                draft.classes.find((c) => c.id === cid)?.name ??
                                cid,
                            ),
                          ),
                        ),
                      );
                      const clsPrefix =
                        classNames.length > 0 ? `${classNames.join(', ')} · ` : '';
                      return (
                        <option key={s.id} value={s.id}>
                          {clsPrefix}
                          {s.name} ({s.code}) · {pCount} p/wk
                        </option>
                      );
                    })}
                  </select>
                  {activeRemoveSubject && (
                    <button
                      type="button"
                      onClick={() => {
                        const target = activeRemoveSubject;
                        stageDraft(
                          (prev) => ({
                            ...prev,
                            subjects: prev.subjects.filter(
                              (item) => item.id !== target.id,
                            ),
                            allocations: prev.allocations.filter(
                              (a) => a.subjectId !== target.id,
                            ),
                            teachers: prev.teachers.map((t) => ({
                              ...t,
                              subjectIds: t.subjectIds.filter(
                                (sid) => sid !== target.id,
                              ),
                            })),
                          }),
                          `Removed "${target.name}" from draft — click Save.`,
                        );
                        handleTeacherAssignmentsChange((prev) =>
                          prev.map((assignment) => {
                            if (!assignment.subjects || !(target.id in assignment.subjects)) {
                              return assignment;
                            }
                            const nextSubjects = { ...assignment.subjects };
                            delete nextSubjects[target.id];
                            return {
                              ...assignment,
                              subjects: nextSubjects,
                            };
                          }),
                        );
                        setSelectedRemoveSubjectId('');
                      }}
                      className="btn-remove-item"
                    >
                      Remove
                    </button>
                  )}
                </div>
              );
            })()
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
                <PeriodClassSelect value={addPeriodClassSelection} classes={draft.classes} onChange={setAddPeriodClassSelection} ariaLabel="All Classes" />
                <div className="time-control-group">
                  <input
                    type="time"
                    value={newPeriodStart}
                    onChange={(e) => {
                      const val = e.target.value;
                      setNewPeriodStart(val);
                      if (val) {
                        setNewPeriodEnd(computeNextEndTime(val, periodGapMinutes));
                      }
                    }}
                    className="field-input"
                  />
                  <button
                    type="button"
                    onClick={() => setNewPeriodStart('')}
                    className="btn-clear-time"
                    title="Clear start time"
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
                    title="Clear end time"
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

          {actionTab === 'periods' && actionMode === 'edit' && (
            draft.config.periods.length === 0 ? (
              <EmptyActionNotice message="Nothing to edit — no periods added yet." />
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                <div className="action-form" style={{ flexWrap: 'wrap', gap: 8 }}>
                  <select
                    value={selectedEditPeriodIdx}
                    onChange={(e) => setSelectedEditPeriodIdx(e.target.value)}
                    className="field-select"
                  >
                    <option value="">Select period to edit</option>
                    {draft.config.periods.map((p, idx) => (
                      <option key={`${idx}_${p.label}`} value={String(idx)}>
                        {p.label} ({p.kind === 'break' ? 'Break' : 'Teaching'} · {p.startTime} - {p.endTime})
                      </option>
                    ))}
                  </select>
                  {activeEditPeriodEntry && (
                    <>
                      <input
                        type="text"
                        value={activeEditPeriodEntry.period.label}
                        onChange={(e) => {
                          const nextLabel = e.target.value;
                          const targetIdx = activeEditPeriodEntry.idx;
                          stageDraft((prev) => {
                            const oldPeriod = prev.config.periods[targetIdx];
                            if (!oldPeriod) return prev;
                            const updatedPeriod = { ...oldPeriod, label: nextLabel };
                            const nextPeriods = prev.config.periods.map((item, i) =>
                              i === targetIdx ? updatedPeriod : item,
                            );
                            const oldKey = getPeriodKey(oldPeriod, targetIdx);
                            const newKey = getPeriodKey(updatedPeriod, targetIdx);
                            const currentMap = readDisabledDaysByPeriod(prev);
                            const nextMap: PeriodDisabledMap = { ...currentMap };
                            if (oldKey !== newKey && oldKey in nextMap) {
                              nextMap[newKey] = nextMap[oldKey];
                              delete nextMap[oldKey];
                            }
                            return writeDisabledDaysByPeriod(
                              {
                                ...prev,
                                config: { ...prev.config, periods: nextPeriods },
                              },
                              nextMap,
                            );
                          });
                        }}
                        placeholder="Period label (e.g. P1, Break)"
                        className="field-input"
                        style={{ width: 140 }}
                      />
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
                      <PeriodClassSelect value={editPeriodClassSelection} classes={draft.classes} onChange={setEditPeriodClassSelection} ariaLabel="All Classes" />
                      <input
                        type="time"
                        value={activeEditPeriodEntry.period.startTime}
                        onChange={(e) => {
                          const val = e.target.value;
                          const targetIdx = activeEditPeriodEntry.idx;
                          stageDraft((prev) => {
                            const current = prev.config.periods[targetIdx];
                            if (!current) return prev;
                            const dur = getDurationMinutes(
                              current.startTime,
                              current.endTime,
                              periodGapMinutes,
                            );
                            const nextEnd = val
                              ? computeNextEndTime(val, dur)
                              : current.endTime;
                            return {
                              ...prev,
                              config: {
                                ...prev.config,
                                periods: prev.config.periods.map((item, i) =>
                                  i === targetIdx
                                    ? { ...item, startTime: val, endTime: nextEnd }
                                    : item,
                                ),
                              },
                            };
                          });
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
                    </>
                  )}
                </div>

                {activeEditPeriodEntry && (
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
                        const unselected = (draftDisabledDaysByPeriod[pKey] ?? []).includes(d);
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
                )}
              </div>
            )
          )}

          {actionTab === 'periods' && actionMode === 'remove' && (
            draft.config.periods.length === 0 ? (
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
                      {p.label} ({p.kind === 'break' ? 'Break' : 'Teaching'} · {p.startTime} - {p.endTime})
                    </option>
                  ))}
                </select>
                {activeRemovePeriodEntry && (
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
              </div>
            )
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
            draft.teachers.length === 0 ? (
              <EmptyActionNotice message="Nothing to configure — no teachers added yet." />
            ) : (
              <div>
                <div className="mode-bar">
                  <button
                    type="button"
                    onClick={() => {
                      setConcessionEditOpen((prev) => {
                        const next = !prev;
                        if (next && !concessionTeacherId && draft.teachers[0]) {
                          setConcessionTeacherId(draft.teachers[0].id);
                        }
                        return next;
                      });
                    }}
                    className={`btn-mode ${concessionEditOpen ? 'active-edit' : ''}`}
                  >
                    Edit
                  </button>
                </div>

                {concessionEditOpen && (
                  <div className="concession-editor-panel">
                    <div className="action-form">
                      <select
                        value={
                          selectedConcessionTeacherIds.length === draft.teachers.length &&
                          draft.teachers.length > 0
                            ? '__ALL__'
                            : concessionTeacherId
                        }
                        onChange={(e) => {
                          const val = e.target.value;
                          if (val === '__ALL__') {
                            const allIds = draft.teachers.map((t) => t.id);
                            setSelectedConcessionTeacherIds(allIds);
                          } else {
                            setConcessionTeacherId(val);
                            setSelectedConcessionTeacherIds(val ? [val] : []);
                          }
                        }}
                        aria-label="Select teacher for concession"
                        className="field-select"
                        style={{ minWidth: 220 }}
                      >
                        <option value="">Select teacher</option>
                        <option value="__ALL__">Select All Teachers ({draft.teachers.length})</option>
                        {draft.teachers.map((t) => (
                          <option key={t.id} value={t.id}>
                            {t.name} ({t.code})
                          </option>
                        ))}
                      </select>

                      <button
                        type="button"
                        onClick={() => {
                          const allIds = draft.teachers.map((t) => t.id);
                          const allSelected =
                            allIds.length > 0 &&
                            allIds.every((id) => selectedConcessionTeacherIds.includes(id));
                          if (allSelected) {
                            const fallbackId = concessionTeacherId || draft.teachers[0]?.id || '';
                            setSelectedConcessionTeacherIds(fallbackId ? [fallbackId] : []);
                            if (fallbackId && !concessionTeacherId) {
                              setConcessionTeacherId(fallbackId);
                            }
                          } else {
                            setSelectedConcessionTeacherIds(allIds);
                            if (!concessionTeacherId && draft.teachers[0]) {
                              setConcessionTeacherId(draft.teachers[0].id);
                            }
                          }
                        }}
                        className="btn-tab"
                      >
                        {draft.teachers.length > 0 &&
                        draft.teachers.every((t) => selectedConcessionTeacherIds.includes(t.id))
                          ? 'Unselect All'
                          : 'Select All'}
                      </button>
                    </div>

                    {activeConcessionTeacher ? (
                      <>
                        <div className="concession-limits-row">
                          <label className="concession-field-box">
                            <span>Max / Day</span>
                            <input
                              type="number"
                              min={0}
                              max={20}
                              value={activeConcessionTeacher.maxPeriodsPerDay}
                              onChange={(e) => {
                                const val = clampLimit(e.target.value, 0, 20, 6);
                                const targetIds =
                                  selectedConcessionTeacherIds.length > 0
                                    ? selectedConcessionTeacherIds
                                    : concessionTeacherId
                                      ? [concessionTeacherId]
                                      : [];
                                stageDraft((prev) => ({
                                  ...prev,
                                  teachers: prev.teachers.map((item) =>
                                    targetIds.includes(item.id)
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
                              value={activeConcessionTeacher.maxPeriodsPerWeek}
                              onChange={(e) => {
                                const val = clampLimit(e.target.value, 0, 80, 30);
                                const targetIds =
                                  selectedConcessionTeacherIds.length > 0
                                    ? selectedConcessionTeacherIds
                                    : activeConcessionTeacher
                                      ? [activeConcessionTeacher.id]
                                      : [];
                                stageDraft((prev) => ({
                                  ...prev,
                                  teachers: prev.teachers.map((item) =>
                                    targetIds.includes(item.id)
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
                              value={activeConcessionTeacher.maxConsecutivePeriods}
                              onChange={(e) => {
                                const val = clampLimit(
                                  e.target.value,
                                  1,
                                  10,
                                  DEFAULT_MAX_CONSECUTIVE,
                                );
                                const targetIds =
                                  selectedConcessionTeacherIds.length > 0
                                    ? selectedConcessionTeacherIds
                                    : activeConcessionTeacher
                                      ? [activeConcessionTeacher.id]
                                      : [];
                                stageDraft((prev) => ({
                                  ...prev,
                                  teachers: prev.teachers.map((item) =>
                                    targetIds.includes(item.id)
                                      ? { ...item, maxConsecutivePeriods: val }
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
                              value={activeConcessionTeacher.maxConsecutivePeriods}
                              onChange={(e) => {
                                const val = clampLimit(
                                  e.target.value,
                                  1,
                                  10,
                                  DEFAULT_MAX_CONSECUTIVE,
                                );
                                stageDraft((prev) => ({
                                  ...prev,
                                  teachers: prev.teachers.map((item) =>
                                    item.id === activeConcessionTeacher.id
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
                              value={concessionDaySelect}
                              onChange={(e) => setConcessionDaySelect(e.target.value)}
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
                              value={concessionPeriodSelect}
                              onChange={(e) => setConcessionPeriodSelect(e.target.value)}
                              aria-label="Select period"
                              className="field-select"
                            >
                              <option value="">Select period</option>
                              {draft.config.periods.map((per, idx) => (
                                <option key={`${idx}_${per.label}`} value={String(idx)}>
                                  {per.label} ({per.startTime} - {per.endTime})
                                </option>
                              ))}
                            </select>

                            <button
                              type="button"
                              onClick={() => {
                                const dIdx = draft.config.workingDays.findIndex(
                                  (d) => d === concessionDaySelect,
                                );
                                const pIdx = Number(concessionPeriodSelect);
                                if (dIdx < 0) {
                                  triggerShake('Please select a day first.');
                                  return;
                                }
                                if (
                                  !Number.isInteger(pIdx) ||
                                  pIdx < 0 ||
                                  pIdx >= draft.config.periods.length
                                ) {
                                  triggerShake('Please select a period first.');
                                  return;
                                }
                                setTeacherPeriodOnDayState(
                                  activeConcessionTeacher.id,
                                  dIdx,
                                  pIdx,
                                  false,
                                );
                              }}
                              className="btn-mode active-edit"
                            >
                              Disable Period on Day
                            </button>

                            <button
                              type="button"
                              onClick={() => {
                                const dIdx = draft.config.workingDays.findIndex(
                                  (d) => d === concessionDaySelect,
                                );
                                if (dIdx < 0) {
                                  triggerShake('Please select a day to disable.');
                                  return;
                                }
                                setTeacherDayDisabledState(
                                  activeConcessionTeacher.id,
                                  dIdx,
                                  true,
                                );
                              }}
                              className="btn-mode active-remove"
                            >
                              Disable Entire Day
                            </button>

                            <button
                              type="button"
                              onClick={() => {
                                const dIdx = draft.config.workingDays.findIndex(
                                  (d) => d === concessionDaySelect,
                                );
                                if (dIdx < 0) {
                                  triggerShake('Please select a day to enable.');
                                  return;
                                }
                                setTeacherDayDisabledState(
                                  activeConcessionTeacher.id,
                                  dIdx,
                                  false,
                                );
                              }}
                              className="btn-tab"
                            >
                              Enable Day
                            </button>
                          </div>

                          {activeConcessionDisabledSlots.length > 0 && (
                            <div className="period-day-chips" style={{ marginTop: 4 }}>
                              {activeConcessionDisabledSlots.map((item) => (
                                <span
                                  key={`${item.day}_${item.periodIndex}`}
                                  className="disabled-rule-pill"
                                >
                                  {item.day} · {item.periodLabel} Off
                                  <button
                                    type="button"
                                    onClick={() =>
                                      setTeacherPeriodOnDayState(
                                        activeConcessionTeacher.id,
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
                      <EmptyActionNotice message="Select a teacher from the dropdown to edit concessions." />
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
            )
          )}

          {advancedTab === 'blocking' && (
            draft.config.periods.length === 0 ? (
              <EmptyActionNotice message="Add periods first in Actions -> Periods to assign periods by Teacher or Subject." />
            ) : (
              <div className="concession-editor-panel" style={{ marginBottom: 0 }}>
                <div className="mode-bar" style={{ marginBottom: 0 }}>
                  <button
                    type="button"
                    onClick={() => {
                      setBlockingScope('teacher');
                      setBlockingTargetId(draft.teachers[0]?.id ?? '');
                    }}
                    className={`btn-mode ${blockingScope === 'teacher' ? 'active-edit' : ''}`}
                  >
                    Teacher Wise
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setBlockingScope('subject');
                      setBlockingTargetId(draft.subjects[0]?.id ?? '');
                    }}
                    className={`btn-mode ${blockingScope === 'subject' ? 'active-edit' : ''}`}
                  >
                    Subject Wise
                  </button>
                </div>

                <div className="action-form">
                  <select
                    value={blockingDaySelect}
                    onChange={(e) => setBlockingDaySelect(e.target.value)}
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
                    value={
                      Number.isInteger(Number(blockingPeriodSelect)) &&
                      Number(blockingPeriodSelect) >= 0 &&
                      Number(blockingPeriodSelect) < draft.config.periods.length
                        ? blockingPeriodSelect
                        : ''
                    }
                    onChange={(e) => setBlockingPeriodSelect(e.target.value)}
                    aria-label="Select period to assign"
                    className="field-select"
                  >
                    <option value="">Select period</option>
                    {draft.config.periods.map((per, idx) => (
                      <option key={`${idx}_${per.label}_${idx}`} value={String(idx)}>
                        {per.label} ({per.kind === 'break' ? 'Break' : 'Teaching'} · {per.startTime} - {per.endTime})
                      </option>
                    ))}
                  </select>

                  {blockingScope === 'teacher' ? (
                    <select
                      value={blockingTargetId}
                      onChange={(e) => setBlockingTargetId(e.target.value)}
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
                      value={blockingTargetId}
                      onChange={(e) => setBlockingTargetId(e.target.value)}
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
                      const pIdx = Number(blockingPeriodSelect);
                      if (
                        !Number.isInteger(pIdx) ||
                        pIdx < 0 ||
                        pIdx >= draft.config.periods.length
                      ) {
                        triggerShake('Please select a period first.');
                        return;
                      }
                      if (!blockingTargetId) {
                        triggerShake(
                          blockingScope === 'teacher'
                            ? 'Please select a teacher to assign this period.'
                            : 'Please select a subject to assign this period.',
                        );
                        return;
                      }
                      const chosenDay: WorkingDay | 'ALL' =
                        blockingDaySelect === 'ALL'
                          ? 'ALL'
                          : (blockingDaySelect as WorkingDay);

                      const targetLabel =
                        blockingScope === 'teacher'
                          ? draft.teachers.find((t) => t.id === blockingTargetId)?.name ?? 'Teacher'
                          : draft.subjects.find((s) => s.id === blockingTargetId)?.name ?? 'Subject';
                      const perLabel = draft.config.periods[pIdx]?.label ?? `P${pIdx + 1}`;
                      const dayLabel = chosenDay === 'ALL' ? 'All Days' : chosenDay;

                      stageDraft(
                        (prev) =>
                          applyPeriodAssignmentRule(prev, {
                            scope: blockingScope,
                            targetId: blockingTargetId,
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

                {draftAssignmentRules.length > 0 && (
                  <div className="concession-sub-block">
                    <span className="concession-sub-title">Assigned Periods</span>
                    <div className="period-day-chips">
                      {draftAssignmentRules.map((rule) => {
                        const matchedPeriod =
                          draft.config.periods.find((p) => p.index === rule.periodIndex) ??
                          draft.config.periods[rule.periodIndex];
                        const perLabel =
                          matchedPeriod?.label ?? `P${rule.periodIndex + 1}`;
                        const dayLabel = rule.day === 'ALL' ? 'All Days' : rule.day;
                        const entityLabel =
                          rule.scope === 'teacher'
                            ? `Teacher: ${
                                draft.teachers.find((t) => t.id === rule.targetId)?.name ??
                                rule.targetId
                              }`
                            : `Subject: ${
                                draft.subjects.find((s) => s.id === rule.targetId)?.name ??
                                rule.targetId
                              }`;
                        return (
                          <span key={rule.id} className="assigned-rule-pill">
                            {dayLabel} · {perLabel} → {entityLabel}
                            <button
                              type="button"
                              onClick={() => removePeriodAssignmentRule(rule.id)}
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
            )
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
                    {institution.config.periods.map((period, pIdx) => {
                      const pKey = getPeriodKey(period, pIdx);
                      const disabledDays = savedDisabledDaysByPeriod[pKey] ?? [];
                      return (
                        <tr key={`${pIdx}_${period.label}`}>
                          <td>
                            <strong>{period.label}</strong>
                            <div style={{ fontSize: 11, color: '#64748b' }}>
                              {period.startTime}-{period.endTime}
                            </div>
                          </td>
                          {institution.config.workingDays.map((day) => {
                            if (disabledDays.includes(day)) {
                              return (
                                <td
                                  key={day}
                                  style={{ background: '#fef2f2', color: '#991b1b', fontWeight: 600 }}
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
        )}
      </main>
    </div>
  );
}
