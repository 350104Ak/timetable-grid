import { useCallback, useRef, useState } from 'react';
import type { Institution, SolveResult, TimetableSlot } from '../types/timetable';

export interface SolverProgress {
  placedSessions: number;
  totalSessions: number;
  phase: string;
  message: string;
}

export interface SolverError {
  message: string;
  details: string[];
}

export function useTimetableSolver() {
  const workerRef = useRef<Worker | null>(null);
  const [isSolving, setIsSolving] = useState(false);
  const [progress, setProgress] = useState<SolverProgress | null>(null);
  const [error, setError] = useState<SolverError | null>(null);
  const [result, setResult] = useState<SolveResult | null>(null);

  const stop = useCallback(() => {
    workerRef.current?.postMessage({ type: 'stop' });
  }, []);

  const cancel = useCallback(() => {
    workerRef.current?.postMessage({ type: 'cancel' });
    workerRef.current?.terminate();
    workerRef.current = null;
    setIsSolving(false);
  }, []);

  const solve = useCallback(
    (
      institution: Institution,
      lockedSlots: TimetableSlot[],
      opts?: {
        strictMode?: boolean;
        flexibleMode?: boolean;
        seed?: number;
        maxMs?: number;
      },
    ) => {
      if (workerRef.current) {
        workerRef.current.terminate();
        workerRef.current = null;
      }

      const strictMode = Boolean(opts?.strictMode);
      const flexibleMode = strictMode ? false : Boolean(opts?.flexibleMode);

      setError(null);
      setResult(null);
      setIsSolving(true);
      setProgress({
        placedSessions: 0,
        totalSessions: 0,
        phase: 'Initializing',
        message: 'Starting solver worker...',
      });

      const worker = new Worker(
        new URL('../workers/solver.worker.ts', import.meta.url),
        { type: 'module' },
      );
      workerRef.current = worker;

      worker.onmessage = (event: MessageEvent) => {
        const data = event.data;
        if (!data) return;

        if (data.type === 'progress') {
          setProgress({
            placedSessions: Number(data.placedSessions ?? 0),
            totalSessions: Number(data.totalSessions ?? 0),
            phase: String(data.phase ?? 'Solving'),
            message: String(data.message ?? ''),
          });
        } else if (data.type === 'done') {
          setResult(data.result as SolveResult);
          setIsSolving(false);
          worker.terminate();
          workerRef.current = null;
        } else if (data.type === 'error') {
          setError({
            message: String(data.message ?? 'Solver failed'),
            details: Array.isArray(data.details)
              ? data.details.map(String)
              : [String(data.message ?? 'Solver failed')],
          });
          setIsSolving(false);
          worker.terminate();
          workerRef.current = null;
        }
      };

      worker.onerror = (ev) => {
        setError({
          message: ev.message || 'Worker runtime error',
          details: [ev.message || 'Worker runtime error'],
        });
        setIsSolving(false);
        worker.terminate();
        workerRef.current = null;
      };

      worker.postMessage({
        type: 'start',
        institution,
        lockedSlots,
        strictMode,
        flexibleMode,
        options: {
          seed: opts?.seed,
          maxMs: opts?.maxMs ?? 7000,
        },
      });
    },
    [],
  );

  return {
    solve,
    stop,
    cancel,
    isSolving,
    progress,
    error,
    result,
  };
}
