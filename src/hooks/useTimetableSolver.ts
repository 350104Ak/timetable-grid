import { useCallback, useRef, useState } from 'react';
import type { Institution, PlacementHint, SolveResult, TimetableSlot } from '../types/timetable';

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

export interface StartSolverPayload {
  institution?: Institution;
  lockedSlots?: TimetableSlot[];
  strictMode?: boolean;
  flexibleMode?: boolean;
  seed?: number;
  maxMs?: number;
  options?: SolveOptions;
}

export function useTimetableSolver() {
  const workerRef = useRef<Worker | null>(null);
  const hintRef = useRef<PlacementHint[]>([]);
  const lastInstitutionKeyRef = useRef<string>('');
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
    hintRef.current = [];
    lastInstitutionKeyRef.current = '';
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
      const instKey = JSON.stringify(institution);
      if (lastInstitutionKeyRef.current !== instKey) {
        hintRef.current = [];
        lastInstitutionKeyRef.current = instKey;
      }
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
          hintRef.current = (data.result as SolveResult).report?.hint ?? [];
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
        hint: hintRef.current,
        strictMode,
        flexibleMode,
        options: {
          seed: opts?.seed,
          maxMs: opts?.maxMs ?? 20000,
        },
      });
    },
    [],
  );

  function start(payload?: StartSolverPayload): void;
  function start(
    institution?: Institution,
    lockedSlots?: TimetableSlot[],
    opts?: SolveOptions,
  ): void;
  function start(
    arg1?: Institution | StartSolverPayload,
    lockedSlots?: TimetableSlot[],
    opts?: SolveOptions,
  ): void {
    const prev = lastParamsRef.current;

    if (arg1 && typeof arg1 === 'object' && 'institution' in arg1) {
      const payload = arg1 as StartSolverPayload;
      const targetInstitution = payload.institution ?? prev?.institution;
      if (!targetInstitution) return;
      const mergedOpts: SolveOptions = {
        ...(prev?.opts ?? {}),
        ...(payload.options ?? {}),
        strictMode:
          payload.strictMode !== undefined
            ? payload.strictMode
            : (payload.options?.strictMode ?? prev?.opts?.strictMode),
        flexibleMode:
          payload.flexibleMode !== undefined
            ? payload.flexibleMode
            : (payload.options?.flexibleMode ?? prev?.opts?.flexibleMode),
        seed:
          payload.seed !== undefined
            ? payload.seed
            : (payload.options?.seed ?? prev?.opts?.seed),
        maxMs:
          payload.maxMs !== undefined
            ? payload.maxMs
            : (payload.options?.maxMs ?? prev?.opts?.maxMs),
      };
      solve(
        targetInstitution,
        payload.lockedSlots ?? prev?.lockedSlots ?? [],
        mergedOpts,
      );
      return;
    }

    const targetInstitution = (arg1 as Institution | undefined) ?? prev?.institution;
    if (!targetInstitution) return;
    solve(
      targetInstitution,
      lockedSlots ?? prev?.lockedSlots ?? [],
      opts ?? prev?.opts,
    );
  }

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
