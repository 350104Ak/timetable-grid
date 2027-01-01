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

export type SolverStatus =
  | 'idle'
  | 'running'
  | 'stopping'
  | 'done'
  | 'error'
  | 'cancelled';

export interface SolveOptions {
  strictMode?: boolean;
  flexibleMode?: boolean;
  seed?: number;
  maxMs?: number;
}

export function useTimetableSolver() {
  const workerRef = useRef<Worker | null>(null);
  const lastParamsRef = useRef<{
    institution: Institution;
    lockedSlots: TimetableSlot[];
    opts?: SolveOptions;
  } | null>(null);

  const [isSolving, setIsSolving] = useState(false);
  const [status, setStatus] = useState<SolverStatus>('idle');
  const [progress, setProgress] = useState<SolverProgress | null>(null);
  const [error, setError] = useState<SolverError | null>(null);
  const [result, setResult] = useState<SolveResult | null>(null);

  const stop = useCallback(() => {
    setStatus('stopping');
    workerRef.current?.postMessage({ type: 'stop' });
  }, []);

  const stopAndKeepBest = useCallback(() => {
    setStatus('stopping');
    workerRef.current?.postMessage({ type: 'stop' });
  }, []);

  const cancel = useCallback(() => {
    workerRef.current?.postMessage({ type: 'cancel' });
    workerRef.current?.terminate();
    workerRef.current = null;
    setIsSolving(false);
    setStatus('cancelled');
  }, []);

  const reset = useCallback(() => {
    if (workerRef.current) {
      workerRef.current.terminate();
      workerRef.current = null;
    }
    setIsSolving(false);
    setStatus('idle');
    setProgress(null);
    setError(null);
    setResult(null);
  }, []);

  const solve = useCallback(
    (
      institution: Institution,
      lockedSlots: TimetableSlot[],
      opts?: SolveOptions,
    ) => {
      lastParamsRef.current = { institution, lockedSlots, opts };

      if (workerRef.current) {
        workerRef.current.terminate();
        workerRef.current = null;
      }

      const strictMode = Boolean(opts?.strictMode);
      const flexibleMode = strictMode ? false : Boolean(opts?.flexibleMode);

      setError(null);
      setResult(null);
      setIsSolving(true);
      setStatus('running');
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
          setStatus('done');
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
          setStatus('error');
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
        setStatus('error');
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

  const start = useCallback(
    (
      institution?: Institution,
      lockedSlots?: TimetableSlot[],
      opts?: SolveOptions,
    ) => {
      const prev = lastParamsRef.current;
      const targetInstitution = institution ?? prev?.institution;
      if (!targetInstitution) return;
      solve(
        targetInstitution,
        lockedSlots ?? prev?.lockedSlots ?? [],
        opts ?? prev?.opts,
      );
    },
    [solve],
  );

  return {
    solve,
    start,
    stop,
    stopAndKeepBest,
    cancel,
    reset,
    isSolving,
    isRunning: isSolving,
    status,
    progress,
    error,
    result,
  };
}

export type UseTimetableSolver = ReturnType<typeof useTimetableSolver>;
