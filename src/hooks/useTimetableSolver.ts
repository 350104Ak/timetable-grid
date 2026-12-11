import { useCallback, useRef, useState } from 'react';
import type { Institution, SolveResult, TimetableSlot } from '../types/timetable';

export interface SolverStartPayload {
  institution: Institution;
  lockedSlots?: TimetableSlot[];
  strictMode?: boolean;
  flexibleMode?: boolean;
  options?: {
    seed?: number;
    maxMs?: number;
    [key: string]: unknown;
  };
}

export interface SolverErrorInfo {
  message: string;
  details?: string[];
}

export interface SolverProgressInfo {
  placedSessions: number;
  totalSessions: number;
  phase: string;
  message?: string;
}

export function useTimetableSolver() {
  const [result, setResult] = useState<SolveResult | null>(null);
  const [error, setError] = useState<SolverErrorInfo | null>(null);
  const [isRunning, setIsRunning] = useState<boolean>(false);
  const [status, setStatus] = useState<'idle' | 'running' | 'stopping'>('idle');
  const [progress, setProgress] = useState<SolverProgressInfo | null>(null);

  const workerRef = useRef<Worker | null>(null);

  const cleanupWorker = useCallback(() => {
    if (workerRef.current) {
      workerRef.current.terminate();
      workerRef.current = null;
    }
  }, []);

  const start = useCallback(
    (payload: SolverStartPayload) => {
      cleanupWorker();
      setError(null);
      setResult(null);
      setIsRunning(true);
      setStatus('running');
      setProgress({
        placedSessions: 0,
        totalSessions: 0,
        phase: 'Initializing solver',
        message: 'Initializing solver',
      });

      const strictMode = Boolean(
        payload.strictMode ??
          (payload.institution.config as unknown as Record<string, unknown>).strictMode,
      );
      const flexibleMode = strictMode
        ? false
        : Boolean(
            payload.flexibleMode ??
              (payload.institution.config as unknown as Record<string, unknown>).flexibleFallback,
          );
      const seed =
        typeof payload.options?.seed === 'number' ? payload.options.seed : undefined;

      const configWithFlags = {
        ...payload.institution.config,
        ...(seed !== undefined ? { seed } : {}),
        strictMode,
        strictConsecutive: strictMode,
        flexibleFallback: flexibleMode,
      } as Institution['config'];

      const preparedInstitution: Institution = {
        ...payload.institution,
        config: configWithFlags,
        constraints: {
          ...payload.institution.constraints,
          hard: {
            ...payload.institution.constraints.hard,
            teacherAvailability: true,
          },
        },
      };

      try {
        const worker = new Worker(
          new URL('../workers/solver.worker.ts', import.meta.url),
          { type: 'module' },
        );
        workerRef.current = worker;

        worker.onmessage = (event: MessageEvent) => {
          const data = event.data ?? {};
          if (data.type === 'progress') {
            const phase = String(data.phase ?? 'Solving');
            setProgress({
              placedSessions: Number(data.placedSessions ?? 0),
              totalSessions: Number(data.totalSessions ?? 0),
              phase,
              message: typeof data.message === 'string' && data.message ? data.message : phase,
            });
            return;
          }

          if (data.type === 'error') {
            const msg = String(data.message ?? 'Solver failed to generate a timetable.');
            const detailsList =
              Array.isArray(data.details) && data.details.length > 0
                ? data.details.map(String)
                : [msg];
            setIsRunning(false);
            setStatus('idle');
            setError({
              message: msg,
              details: detailsList,
            });
            cleanupWorker();
            return;
          }

          if (data.type === 'done' || data.result) {
            const solveResult = (data.result ?? data) as SolveResult;
            setResult(solveResult);
            setIsRunning(false);
            setStatus('idle');
            cleanupWorker();
          }
        };

        worker.onerror = (ev) => {
          const errMsg = ev.message || 'Unexpected worker error while generating timetable.';
          setIsRunning(false);
          setStatus('idle');
          setError({
            message: errMsg,
            details: [errMsg],
          });
          cleanupWorker();
        };

        worker.postMessage({
          type: 'start',
          institution: preparedInstitution,
          lockedSlots: payload.lockedSlots ?? [],
          strictMode,
          flexibleMode,
          options: payload.options,
        });
      } catch (err) {
        const errMsg =
          err instanceof Error ? err.message : 'Failed to start timetable solver worker.';
        setIsRunning(false);
        setStatus('idle');
        setError({
          message: errMsg,
          details: [errMsg],
        });
      }
    },
    [cleanupWorker],
  );

  const stopAndKeepBest = useCallback(() => {
    setStatus('stopping');
    workerRef.current?.postMessage({ type: 'stop' });
  }, []);

  const cancel = useCallback(() => {
    workerRef.current?.postMessage({ type: 'cancel' });
    cleanupWorker();
    setIsRunning(false);
    setStatus('idle');
  }, [cleanupWorker]);

  const reset = useCallback(() => {
    cleanupWorker();
    setResult(null);
    setError(null);
    setIsRunning(false);
    setStatus('idle');
    setProgress(null);
  }, [cleanupWorker]);

  return {
    result,
    error,
    isRunning,
    status,
    progress,
    start,
    stopAndKeepBest,
    cancel,
    reset,
  };
}

export type UseTimetableSolver = ReturnType<typeof useTimetableSolver>;