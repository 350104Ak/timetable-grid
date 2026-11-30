import { DEFAULT_CONSTRAINTS } from '../types/timetable';
import type { Institution, PeriodDefinition } from '../types/timetable';

type WorkingDay = Institution['config']['workingDays'][number];

const WORKING_DAYS: WorkingDay[] = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday'];
const PERIODS: PeriodDefinition[] = [];

export const demoInstitution: Institution = {
  id: 'inst-blank',
  name: 'Timetable Workspace',
  config: {
    workingDays: WORKING_DAYS,
    periods: PERIODS,
    halfDayStartPeriod: 0,
  },
  classes: [],
  subBatches: [],
  subjects: [],
  teachers: [],
  rooms: [],
  allocations: [],
  parallelBlocks: [],
  constraints: DEFAULT_CONSTRAINTS,
};

export function createDemoInstitution(): Institution {
  return structuredClone(demoInstitution);
}