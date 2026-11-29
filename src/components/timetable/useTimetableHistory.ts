import { useCallback, useReducer } from 'react';
import type { TimetableSlot } from '../../types/timetable';

export interface HistoryEntry {
  slots: TimetableSlot[];
  /** What produced this state, e.g. "Move MAT (Grade 8A)". */
  label: string;
}

export interface HistoryState {
  past: HistoryEntry[];
  present: HistoryEntry;
  future: HistoryEntry[];
}

export type HistoryAction = { type: 'commit'; entry: HistoryEntry } | { type: 'undo' } | { type: 'redo' };

const LIMIT = 100;

export const initialHistory: HistoryState = { past: [], present: { slots: [], label: '' }, future: [] };

export function historyReducer(state: HistoryState, action: HistoryAction): HistoryState {
  switch (action.type) {
    case 'commit': {
      // The very first timetable is the baseline: there is nothing to undo back to.
      const isFirst = state.present.slots.length === 0 && state.past.length === 0;
      return {
        past: isFirst ? [] : [...state.past, state.present].slice(-LIMIT),
        present: action.entry,
        future: [],
      };
    }
    case 'undo': {
      const previous = state.past[state.past.length - 1];
      if (!previous) return state;
      return { past: state.past.slice(0, -1), present: previous, future: [state.present, ...state.future] };
    }
    case 'redo': {
      const [next, ...future] = state.future;
      if (!next) return state;
      return { past: [...state.past, state.present], present: next, future };
    }
  }
}

export function useTimetableHistory() {
  const [state, dispatch] = useReducer(historyReducer, initialHistory);
  const commit = useCallback((slots: TimetableSlot[], label: string) => dispatch({ type: 'commit', entry: { slots, label } }), []);
  const undo = useCallback(() => dispatch({ type: 'undo' }), []);
  const redo = useCallback(() => dispatch({ type: 'redo' }), []);
  return {
    slots: state.present.slots,
    undoLabel: state.past.length > 0 ? state.present.label : null,
    redoLabel: state.future[0]?.label ?? null,
    commit,
    undo,
    redo,
  };
}
