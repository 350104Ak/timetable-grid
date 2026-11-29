import { useCallback, useEffect, useReducer, useRef } from 'react';
import type {
  Institution,
  SolveRequest,
  SolveResult,
  SolverOptions,
  SolverProgress,
  TimetableSlot,
  WorkerRequest,
  WorkerResponse,
} from '../types/timetable';

export type SolverStatus =
  /** Nothing running, no result yet (or after reset). */
  | 'idle'
  | 'running'
  /** "Stop & Keep Best" was requested; waiting for the worker to return its best state. */
  | 'stopping'
  /** Finished with every session placed. */
  | 'complete'
  /** Finished, but some sessions could not be placed (see result.unplaced). */
  | 'partial'
  | 'error';

export interface SolverError {
  message: string;
  details: string[];
}

export interface StartSolverArgs {
  institution: Institution;
  /** Slots with isLocked=true are pinned and honoured by the solver. */
  lockedSlots?: TimetableSlot[];
  options?: Partial<SolverOptions>;
}

export interface UseTimetableSolver {
  status: SolverStatus;
  isRunning: boolean;
  /** Latest progress message from the worker (null before the first run). */
  progress: SolverProgress | null;
  /** Result of the last finished run. Kept while a new run is in progress. */
  result: SolveResult | null;
  error: SolverError | null;
  start: (args: StartSolverArgs) => void;
  /** Ask the worker to finish quickly and return the best timetable found so far. */
  stopAndKeepBest: () => void;
  /** Terminate the worker immediately and discard the run (the previous result is kept). */
  cancel: () => void;
  /** Clear progress, result and error. */
  reset: () => void;
}

interface State {
  status: SolverStatus;
  progress: SolverProgress | null;
  result: SolveResult | null;
  error: SolverError | null;
}

type Action =
  | { type: 'start' }
  | { type: 'progress'; progress: SolverProgress }
  | { type: 'stopping' }
  | { type: 'complete'; result: SolveResult }
  | { type: 'error'; error: SolverError }
  | { type: 'cancel' }
  | { type: 'reset' };

const initialState: State = { status: 'idle', progress: null, result: null, error: null };

function reducer(state: State, action: Action): State {
  switch (action.type) {
    case 'start':
      return { ...state, status: 'running', progress: null, error: null };
    case 'progress':
      // Late progress messages after a stop request must not flip the status back.
      return { ...state, progress: action.progress };
    case 'stopping':
      return state.status === 'running' ? { ...state, status: 'stopping' } : state;
    case 'complete':
      return {
        status: action.result.status === 'complete' ? 'complete' : 'partial',
        progress: state.progress,
        result: action.result,
        error: null,
      };
    case 'error':
      return { ...state, status: 'error', error: action.error };
    case 'cancel':
      return { ...state, status: 'idle', progress: null };
    case 'reset':
      return initialState;
    default:
      return state;
  }
}

export function useTimetableSolver(): UseTimetableSolver {
  const [state, dispatch] = useReducer(reducer, initialState);
  const workerRef = useRef<Worker | null>(null);

  const terminateWorker = useCallback((): void => {
    if (workerRef.current) {
      workerRef.current.onmessage = null;
      workerRef.current.onerror = null;
      workerRef.current.onmessageerror = null;
      workerRef.current.terminate();
      workerRef.current = null;
    }
  }, []);

  // Never leak a worker when the component unmounts.
  useEffect(() => terminateWorker, [terminateWorker]);

  const start = useCallback(
    ({ institution, lockedSlots = [], options }: StartSolverArgs): void => {
      terminateWorker(); // a new run replaces any run in progress
      dispatch({ type: 'start' });

      let worker: Worker;
      try {
        worker = new Worker(new URL('../workers/solver.worker.ts', import.meta.url), { type: 'module' });
      } catch (err) {
        dispatch({
          type: 'error',
          error: { message: `Could not start the solver worker: ${err instanceof Error ? err.message : String(err)}`, details: [] },
        });
        return;
      }
      workerRef.current = worker;

      worker.onmessage = (event: MessageEvent<WorkerResponse>): void => {
        const msg = event.data;
        switch (msg.type) {
          case 'progress':
            dispatch({ type: 'progress', progress: msg.payload });
            break;
          case 'complete':
            dispatch({ type: 'complete', result: msg.payload });
            terminateWorker();
            break;
          case 'error':
            dispatch({ type: 'error', error: msg.payload });
            terminateWorker();
            break;
        }
      };
      worker.onerror = (event: ErrorEvent): void => {
        dispatch({ type: 'error', error: { message: event.message || 'The solver worker crashed.', details: [] } });
        terminateWorker();
      };
      worker.onmessageerror = (): void => {
        dispatch({ type: 'error', error: { message: 'The solver worker sent a message that could not be read.', details: [] } });
        terminateWorker();
      };

      const payload: SolveRequest = { institution, lockedSlots, options };
      const request: WorkerRequest = { type: 'start', payload };
      worker.postMessage(request);
    },
    [terminateWorker],
  );

  const stopAndKeepBest = useCallback((): void => {
    if (!workerRef.current) return;
    const request: WorkerRequest = { type: 'stop' };
    workerRef.current.postMessage(request);
    dispatch({ type: 'stopping' });
  }, []);

  const cancel = useCallback((): void => {
    terminateWorker();
    dispatch({ type: 'cancel' });
  }, [terminateWorker]);

  const reset = useCallback((): void => {
    terminateWorker();
    dispatch({ type: 'reset' });
  }, [terminateWorker]);

  return {
    status: state.status,
    isRunning: state.status === 'running' || state.status === 'stopping',
    progress: state.progress,
    result: state.result,
    error: state.error,
    start,
    stopAndKeepBest,
    cancel,
    reset,
  };
}
