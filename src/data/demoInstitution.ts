import { DEFAULT_CONSTRAINTS } from '../types/timetable';
import type { Institution, PeriodDefinition } from '../types/timetable';

const WORKING_DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday'];

const PERIODS: PeriodDefinition[] = [
  { index: 0, label: 'P1', startTime: '09:00', endTime: '09:45', kind: 'teaching' },
  { index: 1, label: 'P2', startTime: '09:45', endTime: '10:30', kind: 'teaching' },
  { index: 2, label: 'P3', startTime: '10:30', endTime: '11:15', kind: 'teaching' },
  { index: 3, label: 'P4', startTime: '11:15', endTime: '12:00', kind: 'teaching' },
  { index: 4, label: 'Break', startTime: '12:00', endTime: '12:30', kind: 'break' },
  { index: 5, label: 'P5', startTime: '12:30', endTime: '13:15', kind: 'teaching' },
  { index: 6, label: 'P6', startTime: '13:15', endTime: '14:00', kind: 'teaching' },
  { index: 7, label: 'P7', startTime: '14:00', endTime: '14:45', kind: 'teaching' },
];

export const demoInstitution: Institution = {
  id: 'inst-blank',
  name: 'Timetable Workspace',
  config: {
    workingDays: WORKING_DAYS,
    periods: PERIODS,
    halfDayStartPeriod: 4,
  },
  classes: [],
  subBatches: [],
  subjects: [],
  teachers: [],
  rooms: [
    { id: 'room-1', name: 'Room 1', capacity: 60, type: 'classroom' },
    { id: 'room-2', name: 'Room 2', capacity: 60, type: 'classroom' },
  ],
  allocations: [],
  parallelBlocks: [],
  constraints: DEFAULT_CONSTRAINTS,
};

export function createDemoInstitution(): Institution {
  return structuredClone(demoInstitution);
}