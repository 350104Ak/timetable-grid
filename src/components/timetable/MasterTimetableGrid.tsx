import React from 'react';
import { formatTimeRange12h } from '../../periods/periodClassRules';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { DragEvent } from 'react';
import type { Institution, TimetableSlot } from '../../types/timetable';
import type { UseTimetableSolver } from '../../hooks/useTimetableSolver';
import {
  buildMoveModel,
  evaluateMove,
  findSwapChains,
  groupUnits,
  setUnitLocked,
  softScore,
  timeLabel,
  unitKeyOf,
  unitLabel,
} from './moveEngine';
import type { Model, MoveEvaluation, SwapSuggestion, TargetStatus, Unit } from './moveEngine';
import { useTimetableHistory } from './useTimetableHistory';

type View = 'class' | 'teacher' | 'room' | 'master';

const VIEWS: { id: View; label: string }[] = [
  { id: 'class', label: 'Class view' },
  { id: 'teacher', label: 'Teacher view' },
  { id: 'room', label: 'Room view' },
  { id: 'master', label: 'Master school view' },
];

const CELL_STYLE: Record<TargetStatus, string> = {
  current: 'bg-slate-200',
  valid: 'bg-green-100 ring-1 ring-inset ring-green-500',
  warning: 'bg-yellow-100 ring-1 ring-inset ring-yellow-500',
  conflict: 'bg-red-100 ring-1 ring-inset ring-red-400',
};

const STATUS_MARK: Record<TargetStatus, string> = { current: '•', valid: '✓', warning: '!', conflict: '✕' };

const STATUS_TEXT: Record<TargetStatus, string> = {
  current: 'Current position',
  valid: 'Valid',
  warning: 'Allowed, with a soft warning',
  conflict: 'Hard conflict',
};

interface Selection {
  unitKey: string;
  /** Which period of a multi-period block was grabbed. */
  offset: number;
}

interface Pending {
  unitKey: string;
  day: number;
  start: number;
  reasons: string[];
  suggestions: SwapSuggestion[];
}

export interface MasterTimetableGridProps {
  institution: Institution;
  solver: UseTimetableSolver;
}

const belongsTo = (model: Model, view: View, entityId: string, slot: TimetableSlot): boolean => {
  if (view === 'teacher') return slot.teacherIds.includes(entityId);
  if (view === 'room') return slot.roomId === entityId;
  // Class (and master rows): whole-class, merged and sub-batch lessons.
  return (model.studentKeys.get(slot.allocationId) ?? []).some(
    (k) => k === entityId || model.inst.subBatches.some((b) => b.id === k && b.classId === entityId),
  );
};

export function MasterTimetableGrid({ institution, solver }: MasterTimetableGridProps) {
  const model = useMemo(() => buildMoveModel(institution), [institution]);
  const { slots, commit, undo, redo, undoLabel, redoLabel } = useTimetableHistory();

  const [view, setView] = useState<View>('class');
  const [entity, setEntity] = useState({
    class: institution.classes[0]?.id ?? '',
    teacher: institution.teachers[0]?.id ?? '',
    room: institution.rooms[0]?.id ?? '',
  });
  const [selection, setSelection] = useState<Selection | null>(null);
  const [hover, setHover] = useState<{ day: number; period: number; row: string } | null>(null);
  const [pending, setPending] = useState<Pending | null>(null);
  const [message, setMessage] = useState('');
  const busy = solver.isRunning;

  // Every finished solver run becomes one undoable step.
  const seenResult = useRef<UseTimetableSolver['result']>(null);
  useEffect(() => {
    if (!solver.result || seenResult.current === solver.result) return;
    seenResult.current = solver.result;
    commit(solver.result.slots, 'Generate timetable');
    setSelection(null);
    setPending(null);
    setMessage('');
  }, [solver.result, commit]);

  const units = useMemo(() => groupUnits(slots), [slots]);
  const score = useMemo(() => softScore(model, slots), [model, slots]);
  const lockedCount = useMemo(() => [...units.values()].filter((u) => u.isLocked).length, [units]);

  /** Evaluation of every possible start time for the selected lesson. */
  const targets = useMemo(() => {
    const map = new Map<string, MoveEvaluation>();
    if (!selection || !units.has(selection.unitKey)) return map;
    institution.config.workingDays.forEach((_, day) => {
      institution.config.periods.forEach((p) => {
        map.set(`${day}:${p.index}`, evaluateMove(model, slots, selection.unitKey, day, p.index, score));
      });
    });
    return map;
  }, [selection, units, model, slots, score, institution]);

  const clearSelection = useCallback(() => {
    setSelection(null);
    setHover(null);
  }, []);

  const apply = useCallback(
    (next: TimetableSlot[], label: string) => {
      commit(next, label);
      setPending(null);
      setMessage(label);
      clearSelection();
    },
    [commit, clearSelection],
  );

  const stepHistory = useCallback(
    (direction: 'undo' | 'redo') => {
      if (busy) return;
      (direction === 'undo' ? undo : redo)();
      setPending(null);
      setMessage('');
      clearSelection();
    },
    [busy, undo, redo, clearSelection],
  );

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        clearSelection();
        setPending(null);
        return;
      }
      if (!(e.ctrlKey || e.metaKey)) return;
      if ((e.target as HTMLElement | null)?.closest('input, textarea, [contenteditable="true"]')) return;
      const key = e.key.toLowerCase();
      if (key === 'z' || key === 'y') {
        e.preventDefault();
        stepHistory(key === 'y' || e.shiftKey ? 'redo' : 'undo');
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [stepHistory, clearSelection]);

  /** Row id of the grid being dropped on (class id in master view, else the chosen entity). */
  const entityId = view === 'master' ? '' : entity[view];

  const rowAccepts = (rowId: string): boolean =>
    view !== 'master' || !selection || !!units.get(selection.unitKey)?.slots.some((s) => belongsTo(model, 'class', rowId, s));

  const evaluationAt = (rowId: string, day: number, period: number): MoveEvaluation | null => {
    if (!selection || !rowAccepts(rowId)) return null;
    const start = period - selection.offset;
    return (
      targets.get(`${day}:${start}`) ?? { status: 'conflict', reasons: ['Does not fit inside the school day'], delta: 0 }
    );
  };

  const drop = (rowId: string, day: number, period: number) => {
    if (!selection || busy) return;
    const unit = units.get(selection.unitKey);
    const evaluation = evaluationAt(rowId, day, period);
    if (!unit) return;
    if (!evaluation) {
      setMessage('Drop the lesson in a row of a class that attends it.');
      clearSelection();
      return;
    }
    const start = period - selection.offset;
    if (evaluation.status === 'current') {
      clearSelection();
      return;
    }
    if (evaluation.next) {
      apply(evaluation.next, `Move ${unitLabel(model, unit)} to ${timeLabel(model, day, start)}`);
      return;
    }
    setPending({
      unitKey: unit.key,
      day,
      start: Math.max(0, start),
      reasons: evaluation.reasons,
      suggestions: findSwapChains(model, slots, unit.key, day, start),
    });
    setMessage('');
    clearSelection();
  };

  const togglePin = (unit: Unit) => {
    commit(
      setUnitLocked(slots, new Set([unit.key]), !unit.isLocked),
      `${unit.isLocked ? 'Unpin' : 'Pin'} ${unitLabel(model, unit)}`,
    );
    setPending(null);
    clearSelection();
  };

  const pinMany = (keys: Set<string>, locked: boolean, label: string) => {
    commit(setUnitLocked(slots, keys, locked), label);
    setPending(null);
    clearSelection();
  };

  const generate = () => {
    clearSelection();
    setPending(null);
    setMessage('');
    solver.start({
      institution,
      lockedSlots: slots.filter((s) => s.isLocked),
      // A fresh seed, so regenerating actually explores a different arrangement.
      options: { seed: Math.floor(Math.random() * 2 ** 31) },
    });
  };

  /* ------------------------------- rendering ------------------------------- */

  const { periods, workingDays } = institution.config;

  const renderCard = (slot: TimetableSlot, period: number, compact: boolean) => {
    const unit = units.get(unitKeyOf(slot))!;
    const selected = selection?.unitKey === unit.key;
    const code = model.subjectCode.get(slot.subjectId) ?? slot.subjectId;
    const groups = [...slot.classIds, ...slot.subBatchIds].map((id) => model.keyName.get(id) ?? id).join(', ');
    const teachers = slot.teacherIds.map((id) => model.teacherCode.get(id) ?? id).join(', ');
    const room = model.roomName.get(slot.roomId) ?? slot.roomId;
    const part = slot.length > 1 ? ` ${period - slot.startPeriod + 1}/${slot.length}` : '';
    const detail = view === 'teacher' ? `${groups} · ${room}` : view === 'room' ? `${groups} · ${teachers}` : `${teachers} · ${room}`;
    const description = `${model.subjectName.get(slot.subjectId)}, ${groups}, ${teachers}, ${room}, ${timeLabel(model, slot.day, slot.startPeriod)}`;
    const select = () => setSelection({ unitKey: unit.key, offset: period - unit.start });

    return (
      <div
        key={slot.id}
        data-unit={unit.key}
        draggable={!unit.isLocked && !busy}
        onDragStart={(e: DragEvent) => {
          e.dataTransfer.effectAllowed = 'move';
          e.dataTransfer.setData('text/plain', unit.key);
          setPending(null);
          select();
        }}
        onDragEnd={clearSelection}
        className={`flex items-start gap-1 rounded border-l-4 bg-white px-1 py-0.5 text-left shadow-sm ${
          unit.isLocked ? 'cursor-default ring-1 ring-slate-500' : 'cursor-grab'
        } ${selected ? 'outline outline-2 outline-indigo-600' : ''}`}
        style={{ borderLeftColor: model.subjectColor.get(slot.subjectId) }}
        title={description}
      >
        <button
          type="button"
          className="min-w-0 flex-1 text-left"
          aria-label={`Select ${description}${unit.isLocked ? ', pinned' : ''}`}
          aria-pressed={selected}
          disabled={busy}
          onClick={(e) => {
            // While another lesson is selected, the click means "put it here".
            if (selection && !selected) return;
            e.stopPropagation();
            if (selected) clearSelection();
            else if (unit.isLocked) setMessage('This lesson is pinned. Unpin it to move it.');
            else {
              setPending(null);
              setMessage('');
              select();
            }
          }}
        >
          <span className="block truncate text-xs font-semibold">
            {code}
            {part}
          </span>
          <span className="block truncate text-[10px] text-slate-500">{compact ? teachers : detail}</span>
          {!compact && view === 'class' && slot.subBatchIds.length > 0 && (
            <span className="block truncate text-[10px] text-slate-500">{groups}</span>
          )}
        </button>
        <button
          type="button"
          className={`shrink-0 rounded text-[11px] leading-4 ${unit.isLocked ? '' : 'opacity-60 grayscale hover:opacity-100'}`}
          aria-label={`${unit.isLocked ? 'Unpin' : 'Pin'} ${description}`}
          aria-pressed={unit.isLocked}
          disabled={busy}
          onClick={(e) => {
            e.stopPropagation();
            togglePin(unit);
          }}
        >
          {unit.isLocked ? '🔒' : '🔓'}
        </button>
      </div>
    );
  };

  const renderCell = (rowId: string, day: number, period: number, lessons: TimetableSlot[], compact: boolean) => {
    const def = periods[period]!;
    const evaluation = evaluationAt(rowId, day, period);
    const isBreak = def.kind === 'break';
    const hovered = hover?.day === day && hover.period === period && hover.row === rowId;
    const label = `${timeLabel(model, day, period)}${
      evaluation ? `: ${STATUS_TEXT[evaluation.status]}. ${evaluation.reasons.join('; ')}` : ''
    }`;
    return (
      <td
        key={`${day}:${period}`}
        data-cell={`${rowId}|${day}|${period}`}
        data-status={evaluation?.status}
        className={`relative border border-slate-200 p-0.5 align-top ${
          isBreak ? (compact ? 'bg-slate-100' : 'bg-slate-100 text-center') : evaluation ? CELL_STYLE[evaluation.status] : ''
        } ${hovered ? 'outline outline-2 -outline-offset-2 outline-slate-900' : ''}`}
        title={evaluation ? label : undefined}
        onDragOver={(e) => {
          if (!selection) return;
          e.preventDefault(); // allow dropping on red cells too: that opens swap suggestions
          if (!hovered) setHover({ day, period, row: rowId });
        }}
        onDrop={(e) => {
          e.preventDefault();
          drop(rowId, day, period);
        }}
        onMouseEnter={() => selection && setHover({ day, period, row: rowId })}
        onClick={() => selection && drop(rowId, day, period)}
      >
        {!isBreak && (
          <div className={`flex flex-col gap-0.5 ${compact ? 'min-h-[2.25rem]' : 'min-h-[3rem]'}`}>
            {evaluation && evaluation.status !== 'current' && (
              <button
                type="button"
                className="absolute right-0.5 bottom-0 z-10 text-[11px] font-bold text-slate-700"
                aria-label={`Move here. ${label}`}
                onFocus={() => setHover({ day, period, row: rowId })}
                onClick={(e) => {
                  e.stopPropagation();
                  drop(rowId, day, period);
                }}
              >
                {STATUS_MARK[evaluation.status]}
              </button>
            )}
            {lessons.map((s) => renderCard(s, period, compact))}
          </div>
        )}
      </td>
    );
  };

  const lessonsAt = (list: TimetableSlot[], day: number, period: number) =>
    list.filter((s) => s.day === day && period >= s.startPeriod && period < s.startPeriod + s.length);

  const renderEntityGrid = () => {
    const mine = slots.filter((s) => belongsTo(model, view, entityId, s));
    const teacher = view === 'teacher' ? institution.teachers.find((t) => t.id === entityId) : undefined;
    return (
      <table className="w-full min-w-[640px] table-fixed border-collapse text-sm">
        <thead>
          <tr>
            <th className="w-24 border border-slate-200 bg-slate-50 p-1 text-left">Period</th>
            {workingDays.map((d) => (
              <th key={d} className="border border-slate-200 bg-slate-50 p-1">
                {d}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {periods.map((p) => (
            <tr key={p.index}>
              <th className="border border-slate-200 bg-slate-50 p-1 text-left align-top font-medium">
                {p.label}
                <span className="block text-[10px] font-normal text-slate-500">
                  {formatTimeRange12h(p.startTime, p.endTime)}
                </span>
              </th>
              {workingDays.map((_, day) => {
                const lessons = lessonsAt(mine, day, p.index);
                if (teacher && p.kind === 'teaching' && !teacher.availability[day]?.[p.index] && !selection && lessons.length === 0) {
                  return (
                    <td key={day} className="border border-slate-200 bg-slate-100 p-1 text-center text-[10px] text-slate-500">
                      Unavailable
                    </td>
                  );
                }
                return renderCell(entityId, day, p.index, lessons, false);
              })}
            </tr>
          ))}
        </tbody>
      </table>
    );
  };

  const renderMasterGrid = () => (
    <table className="border-collapse text-sm">
      <thead>
        <tr>
          <th rowSpan={2} className="sticky left-0 z-20 border border-slate-200 bg-slate-50 p-1 text-left">
            Class
          </th>
          {workingDays.map((d) => (
            <th key={d} colSpan={periods.length} className="border border-l-2 border-slate-300 bg-slate-50 p-1 text-left">
              {d}
            </th>
          ))}
        </tr>
        <tr>
          {workingDays.flatMap((d) =>
            periods.map((p) => (
              <th
                key={`${d}${p.index}`}
                className={`border border-slate-200 bg-slate-50 text-[10px] font-medium ${
                  p.kind === 'break' ? 'w-3 min-w-[0.75rem]' : 'min-w-[5rem] p-1'
                }`}
                title={`${p.label} ${formatTimeRange12h(p.startTime, p.endTime)}`}
              >
                {p.kind === 'break' ? '' : p.label}
              </th>
            )),
          )}
        </tr>
      </thead>
      <tbody>
        {institution.classes.map((c) => {
          const mine = slots.filter((s) => belongsTo(model, 'class', c.id, s));
          return (
            <tr key={c.id} className={selection && !rowAccepts(c.id) ? 'opacity-40' : ''}>
              <th className="sticky left-0 z-20 whitespace-nowrap border border-slate-200 bg-slate-50 p-1 text-left">{c.name}</th>
              {workingDays.flatMap((_, day) =>
                periods.map((p) => renderCell(c.id, day, p.index, lessonsAt(mine, day, p.index), true)),
              )}
            </tr>
          );
        })}
      </tbody>
    </table>
  );

  const options =
    view === 'class' ? institution.classes : view === 'teacher' ? institution.teachers : view === 'room' ? institution.rooms : [];

  const hoverEvaluation = hover ? evaluationAt(hover.row, hover.day, hover.period) : null;
  const selectedUnit = selection ? units.get(selection.unitKey) : undefined;
  const lockWarnings = solver.result?.warnings.filter((w) => w.startsWith('Locked slot')) ?? [];
  const button = 'rounded border border-slate-300 bg-white px-3 py-1.5 text-sm disabled:opacity-40';

  return (
    <section className="space-y-3" aria-label="Master timetable grid">
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          className="rounded bg-indigo-600 px-3 py-1.5 text-sm text-white disabled:opacity-50"
          disabled={busy}
          onClick={generate}
        >
          {slots.length === 0 ? 'Generate timetable' : lockedCount > 0 ? `Regenerate (keep ${lockedCount} pinned)` : 'Regenerate'}
        </button>
        {busy && (
          <button type="button" className={button} disabled={solver.status === 'stopping'} onClick={solver.stopAndKeepBest}>
            Stop &amp; keep best
          </button>
        )}
        <button
          type="button"
          className={button}
          disabled={busy || undoLabel === null}
          title={undoLabel ? `Undo: ${undoLabel} (Ctrl/⌘+Z)` : 'Nothing to undo'}
          onClick={() => stepHistory('undo')}
        >
          ↶ Undo
        </button>
        <button
          type="button"
          className={button}
          disabled={busy || redoLabel === null}
          title={redoLabel ? `Redo: ${redoLabel} (Ctrl/⌘+Shift+Z)` : 'Nothing to redo'}
          onClick={() => stepHistory('redo')}
        >
          ↷ Redo
        </button>
        {slots.length > 0 && (
          <span className="text-sm text-slate-600">
            Soft cost {score.total.toFixed(1)} · {lockedCount} pinned
          </span>
        )}
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <div role="group" aria-label="View" className="inline-flex flex-wrap rounded border border-slate-300 bg-white p-0.5">
          {VIEWS.map((v) => (
            <button
              key={v.id}
              type="button"
              aria-pressed={view === v.id}
              className={`rounded px-3 py-1 text-sm ${view === v.id ? 'bg-slate-800 text-white' : ''}`}
              onClick={() => {
                setView(v.id);
                clearSelection();
                setPending(null);
              }}
            >
              {v.label}
            </button>
          ))}
        </div>
        {view !== 'master' && (
          <>
            <select
              className="rounded border border-slate-300 bg-white px-2 py-1.5 text-sm"
              aria-label={`Choose ${view}`}
              value={entityId}
              onChange={(e) => {
                setEntity({ ...entity, [view]: e.target.value });
                clearSelection();
                setPending(null);
              }}
            >
              {options.map((o) => (
                <option key={o.id} value={o.id}>
                  {o.name}
                </option>
              ))}
            </select>
            <button
              type="button"
              className={button}
              disabled={busy || slots.length === 0}
              onClick={() =>
                pinMany(
                  new Set(slots.filter((s) => belongsTo(model, view, entityId, s)).map(unitKeyOf)),
                  true,
                  'Pin all in view',
                )
              }
            >
              Pin all shown
            </button>
          </>
        )}
        <button
          type="button"
          className={button}
          disabled={busy || lockedCount === 0}
          onClick={() => pinMany(new Set(units.keys()), false, 'Unpin all')}
        >
          Unpin all
        </button>
      </div>

      {/* Fixed height, so the grid does not jump while dragging. */}
      <div role="status" aria-live="polite" className="h-14 overflow-auto rounded border border-slate-200 bg-white px-3 py-1.5 text-sm">
        {selectedUnit ? (
          <>
            <p className="font-medium">
              Moving {unitLabel(model, selectedUnit)}. Drop it, or click a slot. Esc cancels.
            </p>
            <p>
              {hoverEvaluation && hover
                ? `${STATUS_MARK[hoverEvaluation.status]} ${timeLabel(model, hover.day, hover.period)}: ${STATUS_TEXT[hoverEvaluation.status]}${
                    hoverEvaluation.reasons.length ? ` — ${hoverEvaluation.reasons.join('; ')}` : ''
                  }`
                : '✓ green: valid · ! yellow: soft warning · ✕ red: hard conflict'}
            </p>
          </>
        ) : (
          <p className="text-slate-600">
            {busy
              ? `Solving… ${solver.progress?.message ?? ''}`
              : message || 'Drag a lesson (or click it, then click a slot) to reschedule. Use the lock to pin it.'}
          </p>
        )}
      </div>

      {solver.error && (
        <div role="alert" className="rounded border border-red-300 bg-red-50 p-3 text-sm text-red-800">
          {solver.error.message}
          {solver.error.details.map((d) => (
            <p key={d}>{d}</p>
          ))}
        </div>
      )}
      {lockWarnings.length > 0 && (
        <div role="alert" className="rounded border border-amber-300 bg-amber-50 p-3 text-sm text-amber-800">
          {lockWarnings.map((w) => (
            <p key={w}>{w}</p>
          ))}
        </div>
      )}
      {!busy && solver.result && solver.result.unplaced.length > 0 && (
        <details className="rounded border border-red-300 bg-red-50 p-3 text-sm text-red-800">
          <summary>The last run could not place {solver.result.unplaced.length} lesson(s)</summary>
          {solver.result.unplaced.map((u) => (
            <p key={`${u.allocationId}#${u.sessionIndex}`}>
              {u.allocationId}: {u.reason}
            </p>
          ))}
        </details>
      )}

      {pending && (
        <div role="dialog" aria-label="Swap suggestions" className="rounded border border-red-300 bg-white p-3 text-sm shadow">
          <div className="flex items-start justify-between gap-3">
            <p>
              <strong>
                Can’t drop directly on {timeLabel(model, pending.day, pending.start)}:
              </strong>{' '}
              {pending.reasons.join('; ')}
            </p>
            <button type="button" className={button} onClick={() => setPending(null)}>
              Close
            </button>
          </div>
          {pending.suggestions.length === 0 ? (
            <p className="mt-2 text-slate-600">No safe swap of up to 3 steps frees this slot.</p>
          ) : (
            <ul className="mt-2 space-y-2">
              {pending.suggestions.map((s) => (
                <li key={s.id} className="flex items-center justify-between gap-3 rounded border border-slate-200 p-2">
                  <div>
                    <p className="font-medium">
                      {s.steps.length}-step swap ·{' '}
                      <span className={s.delta > 1e-9 ? 'text-yellow-700' : 'text-green-700'}>
                        soft cost {s.delta > 0 ? '+' : ''}
                        {s.delta.toFixed(1)}
                      </span>
                    </p>
                    <ol className="list-decimal pl-5">
                      {s.steps.map((m) => (
                        <li key={m.unitKey}>
                          {m.label}: {timeLabel(model, m.from.day, m.from.start)} → {timeLabel(model, m.to.day, m.to.start)}
                        </li>
                      ))}
                    </ol>
                  </div>
                  <button
                    type="button"
                    className={button}
                    onClick={() =>
                      apply(s.next, `${s.steps.length}-step swap to ${timeLabel(model, pending.day, pending.start)}`)
                    }
                  >
                    Apply
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      {slots.length === 0 ? (
        <p className="rounded border border-dashed border-slate-300 p-8 text-center text-slate-500">
          No timetable yet. Generate one to start editing.
        </p>
      ) : (
        <div
          className={`max-h-[75vh] overflow-auto rounded border border-slate-200 bg-white ${busy ? 'pointer-events-none opacity-60' : ''}`}
        >
          {view === 'master' ? renderMasterGrid() : renderEntityGrid()}
        </div>
      )}
    </section>
  );
}