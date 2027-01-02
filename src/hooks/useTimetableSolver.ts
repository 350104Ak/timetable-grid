import { useCallback, useRef, useState } from 'react';
import type { Institution, PlacementHint, SolveResult, TimetableSlot } from '../types/timetable';
import { solveTimetable } from '../workers/timetableEngine';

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

function formatWorkerError(ev: ErrorEvent): string {
  const parts: string[] = [];
  if (ev.message) parts.push(ev.message);
  if (ev.error instanceof Error && ev.error.message && ev.error.message !== ev.message) {
    parts.push(ev.error.message);
  }
  if (ev.filename) {
    const loc = ev.lineno ? `${ev.filename}:${ev.lineno}${ev.colno ? `:${ev.colno}` : ''}` : ev.filename;
    parts.push(loc);
  }
  return parts.join(' — ');
}

export function useTimetableSolver() {
  const workerRef = useRef<Worker | null>(null);
  const runIdRef = useRef<number>(0);
  const stopRequestedRef = useRef<boolean>(false);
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
    stopRequestedRef.current = true;
    setStatus('stopping');
    workerRef.current?.postMessage({ type: 'stop' });
  }, []);

  const stopAndKeepBest = useCallback(() => {
    stopRequestedRef.current = true;
    setStatus('stopping');
    workerRef.current?.postMessage({ type: 'stop' });
  }, []);

  const cancel = useCallback(() => {
    runIdRef.current += 1;
    stopRequestedRef.current = true;
    workerRef.current?.postMessage({ type: 'cancel' });
    workerRef.current?.terminate();
    workerRef.current = null;
    setIsSolving(false);
    setStatus('cancelled');
  }, []);

  const reset = useCallback(() => {
    runIdRef.current += 1;
    stopRequestedRef.current = true;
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

  const runOnMainThread = useCallback(
    async (
      runId: number,
      institution: Institution,
      lockedSlots: TimetableSlot[],
      strictMode: boolean,
      flexibleMode: boolean,
      seed: number,
      maxMs: number,
      reasonNote?: string,
    ) => {
      if (runId !== runIdRef.current) return;
      setProgress({
        placedSessions: 0,
        totalSessions: 0,
        phase: 'Solving',
        message: reasonNote
          ? 'Worker unavailable — solving directly in browser...'
          : 'Solving directly in browser...',
      });
      try {
        const res = await solveTimetable(
          {
            institution,
            lockedSlots: lockedSlots ?? [],
            hint: hintRef.current,
            flexibleMode: !strictMode && flexibleMode,
            seed,
            maxMs,
          },
          {
            tick: () => new Promise((resolve) => setTimeout(resolve, 0)),
            shouldStop: () => stopRequestedRef.current || runId !== runIdRef.current,
            onProgress: (placedSessions, totalSessions, phase) => {
              if (runId !== runIdRef.current) return;
              setProgress({
                placedSessions,
                totalSessions,
                phase,
                message: phase,
              });
            },
          },
        );
        if (runId !== runIdRef.current) return;
        setResult(res);
        hintRef.current = res.report?.hint ?? [];
        setIsSolving(false);
        setStatus('done');
      } catch (err) {
        if (runId !== runIdRef.current) return;
        const msg =
          err instanceof Error
            ? err.message || 'Solver failed while generating the timetable.'
            : String(err || 'Solver failed while generating the timetable.');
        const details = [
          msg,
          ...(reasonNote ? [`Worker fallback trigger: ${reasonNote}`] : []),
        ];
        setError({ message: msg, details });
        setIsSolving(false);
        setStatus('error');
      }
    },
    [],
  );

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

      const runId = ++runIdRef.current;
      stopRequestedRef.current = false;

      if (workerRef.current) {
        workerRef.current.terminate();
        workerRef.current = null;
      }

      const strictMode = Boolean(opts?.strictMode);
      const flexibleMode = strictMode ? false : Boolean(opts?.flexibleMode);
      const seed = opts?.seed ?? Math.floor(Math.random() * 2 ** 31);
      const maxMs = opts?.maxMs ?? 20000;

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

      let worker: Worker;
      try {
        worker = new Worker(
          new URL('../workers/solver.worker.ts', import.meta.url),
          { type: 'module' },
        );
      } catch (err) {
        const reason = err instanceof Error ? err.message : String(err);
        void runOnMainThread(
          runId,
          institution,
          lockedSlots,
          strictMode,
          flexibleMode,
          seed,
          maxMs,
          reason,
        );
        return;
      }

      workerRef.current = worker;
      let settled = false;

      worker.onmessage = (event: MessageEvent) => {
        if (runId !== runIdRef.current) return;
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
          settled = true;
          setResult(data.result as SolveResult);
          hintRef.current = (data.result as SolveResult).report?.hint ?? [];
          setIsSolving(false);
          setStatus('done');
          worker.terminate();
          if (workerRef.current === worker) workerRef.current = null;
        } else if (data.type === 'error') {
          settled = true;
          const msg = String(data.message ?? 'Solver failed');
          setError({
            message: msg,
            details: Array.isArray(data.details)
              ? data.details.map(String)
              : [msg],
          });
          setIsSolving(false);
          setStatus('error');
          worker.terminate();
          if (workerRef.current === worker) workerRef.current = null;
        }
      };

      worker.onerror = (ev) => {
        if (runId !== runIdRef.current || settled) return;
        ev.preventDefault?.();
        const reason = formatWorkerError(ev) || 'Worker failed to load or execute';
        worker.terminate();
        if (workerRef.current === worker) workerRef.current = null;
        // Fall back to main-thread async execution so the user always gets the
        // best timetable and exact teacher/constraint diagnostics instead of a
        // blank "Worker runtime error".
        void runOnMainThread(
          runId,
          institution,
          lockedSlots,
          strictMode,
          flexibleMode,
          seed,
          maxMs,
          reason,
        );
      };

      try {
        worker.postMessage({
          type: 'start',
          institution,
          lockedSlots,
          hint: hintRef.current,
          strictMode,
          flexibleMode,
          options: { seed, maxMs },
        });
      } catch (err) {
        const reason = err instanceof Error ? err.message : String(err);
        worker.terminate();
        if (workerRef.current === worker) workerRef.current = null;
        void runOnMainThread(
          runId,
          institution,
          lockedSlots,
          strictMode,
          flexibleMode,
          seed,
          maxMs,
          reason,
        );
      }
    },
    [runOnMainThread],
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
