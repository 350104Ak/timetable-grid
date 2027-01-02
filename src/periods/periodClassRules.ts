import type { Institution, PeriodDefinition } from '../types/timetable';

export type WorkingDay = Institution['config']['workingDays'][number];
export type PeriodDisabledClassesMap = Record<string, string[]>;

export const ALL_CLASS_OPTION_VALUE = 'ALL';

export function getPeriodRuleKey(period: PeriodDefinition, index: number): string {
  const rec = period as unknown as Record<string, unknown>;
  if (typeof rec.id === 'string' && rec.id.trim().length > 0) {
    return rec.id.trim();
  }
  return `period_${index}_${period.label}`;
}

export function parseTimeToMinutes(timeStr: string | undefined): number | null {
  if (!timeStr) return null;
  const match = /^(\d{1,2}):(\d{2})$/.exec(timeStr.trim());
  if (!match) return null;
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  if (hours < 0 || hours > 23 || minutes < 0 || minutes > 59) return null;
  return hours * 60 + minutes;
}

export function formatTime12h(timeStr: string | undefined): string {
  if (!timeStr) return '';
  const mins = parseTimeToMinutes(timeStr);
  if (mins === null) return timeStr.trim();
  const h24 = Math.floor(mins / 60);
  const m = mins % 60;
  const suffix = h24 >= 12 ? 'PM' : 'AM';
  const h12 = h24 % 12 === 0 ? 12 : h24 % 12;
  return `${h12}:${String(m).padStart(2, '0')} ${suffix}`;
}

export function formatTimeRange12h(start?: string, end?: string): string {
  const s = formatTime12h(start);
  const e = formatTime12h(end);
  if (s && e) return `${s} - ${e}`;
  return s || e;
}

export function sortPeriodsByTime(periods: PeriodDefinition[]): PeriodDefinition[] {
  const sorted = [...periods].sort((a, b) => {
    const aMin = parseTimeToMinutes(a.startTime);
    const bMin = parseTimeToMinutes(b.startTime);
    if (aMin !== null && bMin !== null && aMin !== bMin) {
      return aMin - bMin;
    }
    const timeCmp = (a.startTime || '').localeCompare(b.startTime || '');
    if (timeCmp !== 0) return timeCmp;
    return a.index - b.index;
  });

  let teachingNumber = 0;
  return sorted.map((period, idx) => {
    let nextLabel = period.label;
    if (period.kind === 'teaching') {
      teachingNumber += 1;
      if (/^P\d+$/i.test(period.label.trim())) {
        nextLabel = `P${teachingNumber}`;
      }
    }
    return {
      ...period,
      label: nextLabel,
      index: idx,
    };
  });
}

export function readDisabledClassesByPeriod(inst: Institution): PeriodDisabledClassesMap {
  const rec = inst.config as unknown as Record<string, unknown>;
  const raw = rec.disabledClassesByPeriod;
  if (!raw || typeof raw !== 'object') return {};
  const map: PeriodDisabledClassesMap = {};
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (Array.isArray(value)) {
      map[key] = value.filter((id): id is string => typeof id === 'string' && id.trim().length > 0);
    }
  }
  return map;
}

export function writeDisabledClassesByPeriod(
  inst: Institution,
  map: PeriodDisabledClassesMap,
): Institution {
  return {
    ...inst,
    config: {
      ...inst.config,
      disabledClassesByPeriod: map,
    } as Institution['config'],
  };
}

export function applyPeriodClassSelectionOnAdd(
  inst: Institution,
  periodKey: string,
  selectedClassValue: string,
): PeriodDisabledClassesMap {
  const currentMap = readDisabledClassesByPeriod(inst);
  const nextMap: PeriodDisabledClassesMap = { ...currentMap };

  if (selectedClassValue === ALL_CLASS_OPTION_VALUE || inst.classes.length === 0) {
    delete nextMap[periodKey];
    return nextMap;
  }

  const disabledForOtherClasses = inst.classes
    .map((cls) => cls.id)
    .filter((classId) => classId !== selectedClassValue);

  if (disabledForOtherClasses.length > 0) {
    nextMap[periodKey] = disabledForOtherClasses;
  } else {
    delete nextMap[periodKey];
  }

  return nextMap;
}

export function setPeriodDisabledForClass(
  inst: Institution,
  periodKey: string,
  classId: string,
  isDisabled: boolean,
): PeriodDisabledClassesMap {
  const currentMap = readDisabledClassesByPeriod(inst);
  const existing = currentMap[periodKey] ?? [];
  const nextList = isDisabled
    ? Array.from(new Set([...existing, classId]))
    : existing.filter((id) => id !== classId);

  const nextMap: PeriodDisabledClassesMap = { ...currentMap };
  if (nextList.length === 0) {
    delete nextMap[periodKey];
  } else {
    nextMap[periodKey] = nextList;
  }
  return nextMap;
}

export function isPeriodDisabledForClass(
  map: PeriodDisabledClassesMap,
  periodKey: string,
  classId: string,
): boolean {
  if (!classId || classId === ALL_CLASS_OPTION_VALUE) return false;
  return (map[periodKey] ?? []).includes(classId);
}
