import React, { useEffect, useMemo, useState } from 'react';
import { Institution, TimetableSlot } from './types/timetable';

// Root ManualSlotEditor version (src/ManualSlotEditor.tsx)
interface ManualSlotEditorProps {
  institution: Institution;
  solverSlots?: TimetableSlot[];
  onLockedSlotsChange?: (lockedSlots: TimetableSlot[]) => void;
  onGenerateTimetable?: () => void;
}

type ViewMode = 'class' | 'teacher' | 'room' | 'master';

interface ManualEditIssue {
  id: string;
  severity: 'error' | 'warning';
  message: string;
}

const EDITOR_STYLES = `
  @keyframes editorShake {
    0%, 100% { transform: translateX(0); }
    18% { transform: translateX(-7px); }
    36% { transform: translateX(7px); }
    54% { transform: translateX(-5px); }
    72% { transform: translateX(5px); }
    90% { transform: translateX(-2px); }
  }

  @keyframes editorSlideIn {
    from {
      opacity: 0;
      transform: translateY(-6px);
    }
    to {
      opacity: 1;
      transform: translateY(0);
    }
  }

  .editor-card {
    background: #ffffff;
    border: 1px solid #cbd5e1;
    border-radius: 12px;
    padding: 16px;
    margin-bottom: 24px;
    box-shadow: 0 2px 8px rgba(15, 23, 42, 0.05);
    font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
    color: #0f172a;
    box-sizing: border-box;
    width: 100%;
  }
  @media (min-width: 640px) {
    .editor-card {
      padding: 20px 22px;
    }
  }
  .editor-header {
    display: flex;
    flex-direction: column;
    align-items: stretch;
    gap: 10px;
    padding-bottom: 14px;
    margin-bottom: 14px;
    border-bottom: 1px solid #e2e8f0;
  }
  @media (min-width: 768px) {
    .editor-header {
      flex-direction: row;
      align-items: center;
      justify-content: space-between;
    }
  }
  .editor-heading {
    margin: 0;
    font-size: 18px;
    font-weight: 700;
    line-height: 1.3;
    color: #0f172a;
  }
  @media (min-width: 640px) {
    .editor-heading {
      font-size: 19px;
    }
  }
  .editor-subtitle {
    margin: 3px 0 0;
    font-size: 12px;
    color: #64748b;
    line-height: 1.4;
  }
  .status-row {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
  }
  .status-pill {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    padding: 4px 10px;
    border-radius: 999px;
    font-size: 11px;
    font-weight: 700;
    border: 1px solid transparent;
    white-space: nowrap;
  }
  @media (min-width: 640px) {
    .status-pill {
      font-size: 12px;
      padding: 5px 11px;
    }
  }
  .pill-auto {
    background: #ecfdf5;
    color: #065f46;
    border-color: #a7f3d0;
  }
  .pill-manual {
    background: #eef2ff;
    color: #3730a3;
    border-color: #c7d2fe;
  }
  .pill-locked {
    background: #f1f5f9;
    color: #475569;
    border-color: #cbd5e1;
  }
  .editor-controls-stack {
    display: flex;
    flex-direction: column;
    gap: 10px;
    padding: 12px;
    background: #f8fafc;
    border: 1px solid #e2e8f0;
    border-radius: 10px;
    margin-bottom: 14px;
  }
  .editor-group {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px;
  }
  .view-segmented {
    display: grid;
    grid-template-columns: repeat(2, 1fr);
    gap: 6px;
    width: 100%;
  }
  @media (min-width: 640px) {
    .view-segmented {
      display: inline-flex;
      flex-wrap: wrap;
      width: auto;
    }
  }
  .editor-btn {
    min-height: 36px;
    padding: 6px 12px;
    font-size: 12px;
    font-weight: 600;
    border-radius: 7px;
    border: 1px solid #cbd5e1;
    background: #ffffff;
    color: #0f172a;
    cursor: pointer;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 5px;
    transition: background-color 0.16s ease, border-color 0.16s ease, color 0.16s ease, transform 0.14s ease, box-shadow 0.16s ease;
    touch-action: manipulation;
  }
  .editor-btn:hover:not(:disabled) {
    background: #e2e8f0;
    border-color: #64748b;
    color: #0f172a;
    transform: translateY(-1px);
  }
  .editor-btn:active:not(:disabled) {
    transform: scale(0.97);
  }
  .editor-btn:focus-visible {
    outline: 2px solid #4f46e5;
    outline-offset: 2px;
  }
  .editor-btn:disabled {
    opacity: 0.45;
    cursor: not-allowed;
  }
  .editor-btn-primary {
    background: #0f172a;
    border-color: #0f172a;
    color: #ffffff;
  }
  .editor-btn-primary:hover:not(:disabled) {
    background: #1e293b;
    border-color: #1e293b;
    color: #ffffff;
  }
  .editor-btn-active {
    background: #4f46e5;
    border-color: #4338ca;
    color: #ffffff;
    box-shadow: 0 2px 6px rgba(79, 70, 229, 0.25);
  }
  .editor-btn-active:hover:not(:disabled) {
    background: #4338ca;
    border-color: #3730a3;
    color: #ffffff;
  }
  .editor-btn-edit-on {
    background: #059669;
    border-color: #047857;
    color: #ffffff;
  }
  .editor-btn-edit-on:hover:not(:disabled) {
    background: #047857;
    border-color: #065f46;
    color: #ffffff;
  }
  .editor-btn-shake {
    animation: editorShake 0.45s cubic-bezier(0.36, 0.07, 0.19, 0.97) both;
    background: #dc2626 !important;
    border-color: #b91c1c !important;
    color: #ffffff !important;
  }
  .missing-data-alert {
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
    gap: 12px;
    padding: 12px 14px;
    margin-bottom: 14px;
    border-radius: 9px;
    border: 1px solid #f59e0b;
    border-left: 4px solid #d97706;
    background: #fffbeb;
    color: #78350f;
    font-size: 12px;
    box-shadow: 0 4px 12px rgba(217, 119, 6, 0.12);
    animation: editorSlideIn 0.22s ease-out forwards, editorShake 0.4s ease-in-out;
  }
  .editor-select {
    min-height: 36px;
    padding: 6px 10px;
    font-size: 12px;
    font-weight: 600;
    border-radius: 7px;
    border: 1px solid #94a3b8;
    background: #ffffff;
    color: #0f172a;
    max-width: 100%;
  }
  .error-banner {
    border: 1px solid #fca5a5;
    background: #fef2f2;
    color: #991b1b;
    border-radius: 8px;
    padding: 12px 14px;
    margin-bottom: 14px;
    font-size: 12px;
  }
  .error-banner-title {
    margin: 0 0 6px;
    font-size: 13px;
    font-weight: 700;
    color: #7f1d1d;
  }
  .error-list {
    margin: 0;
    padding-left: 18px;
    display: flex;
    flex-direction: column;
    gap: 4px;
  }
  .warning-banner {
    border: 1px solid #fcd34d;
    background: #fffbeb;
    color: #92400e;
    border-radius: 8px;
    padding: 10px 14px;
    margin-bottom: 14px;
    font-size: 12px;
    font-weight: 600;
    animation: editorSlideIn 0.2s ease-out forwards;
  }
  .editor-helper {
    margin: 0 0 12px;
    font-size: 12px;
    line-height: 1.5;
    color: #475569;
  }
  @media (min-width: 640px) {
    .editor-helper {
      font-size: 13px;
    }
  }
  .editor-empty {
    padding: 28px 16px;
    text-align: center;
    border: 1px dashed #cbd5e1;
    border-radius: 8px;
    background: #f8fafc;
    font-size: 13px;
    color: #475569;
  }
  .table-scroll-wrap {
    width: 100%;
    overflow-x: auto;
    -webkit-overflow-scrolling: touch;
    border-radius: 8px;
    border: 1px solid #cbd5e1;
  }
  .editor-grid-table {
    width: 100%;
    min-width: 620px;
    border-collapse: collapse;
    font-size: 12px;
  }
  .editor-grid-table th,
  .editor-grid-table td {
    border: 1px solid #cbd5e1;
    padding: 7px;
    vertical-align: top;
  }
  @media (min-width: 640px) {
    .editor-grid-table th,
    .editor-grid-table td {
      padding: 8px;
    }
  }
  .editor-grid-table th {
    background: #f8fafc;
    font-weight: 700;
    text-align: center;
  }
  .sticky-day {
    position: sticky;
    left: 0;
    z-index: 2;
    background: #f8fafc;
    font-weight: 700;
    min-width: 78px;
  }
  .slot-chip {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 6px;
    padding: 6px 8px;
    min-height: 32px;
    border-radius: 6px;
    font-weight: 600;
    font-size: 11px;
    line-height: 1.25;
    box-sizing: border-box;
    touch-action: manipulation;
  }
`;

export const ManualSlotEditor: React.FC<ManualSlotEditorProps> = ({
  institution,
  solverSlots,
  onLockedSlotsChange,
  onGenerateTimetable,
}) => {
  const hasGeneratedTimetable = Boolean(solverSlots && solverSlots.length > 0);

  const [viewMode, setViewMode] = useState<ViewMode>('class');
  const [selectedTargetId, setSelectedTargetId] = useState<string>(
    () => institution.classes[0]?.id ?? ''
  );

  const [isManualEditActive, setIsManualEditActive] = useState<boolean>(false);
  const [hasManualEdits, setHasManualEdits] = useState<boolean>(false);

  const [history, setHistory] = useState<TimetableSlot[][]>([]);
  const [redoStack, setRedoStack] = useState<TimetableSlot[][]>([]);
  const [localSlots, setLocalSlots] = useState<TimetableSlot[]>(() => solverSlots ?? []);
  const [draggedSlotId, setDraggedSlotId] = useState<string | null>(null);
  const [selectedSlotId, setSelectedSlotId] = useState<string | null>(null);
  const [actionNotice, setActionNotice] = useState<string>('');

  const [shakeGenerate, setShakeGenerate] = useState<boolean>(false);
  const [emptySetupAlert, setEmptySetupAlert] = useState<string>('');

  useEffect(() => {
    if (solverSlots && solverSlots.length > 0) {
      setLocalSlots(solverSlots);
      setHistory([]);
      setRedoStack([]);
      setSelectedSlotId(null);
      setDraggedSlotId(null);
      setHasManualEdits(false);
      setActionNotice('');
      setEmptySetupAlert('');
    }
  }, [solverSlots]);

  const slots = useMemo(
    () => (hasManualEdits ? localSlots : solverSlots ?? localSlots),
    [hasManualEdits, localSlots, solverSlots]
  );

  const getSubjectLabel = (subjectId: string) => {
    const subj = institution.subjects.find((s) => s.id === subjectId);
    return subj ? `${subj.name} (${subj.code})` : subjectId;
  };

  const getClassLabel = (classId: string) =>
    institution.classes.find((c) => c.id === classId)?.name ?? classId;

  const getTeacherLabel = (teacherId: string) => {
    const t = institution.teachers.find((item) => item.id === teacherId);
    return t ? `${t.name} (${t.code})` : teacherId;
  };

  const getPeriodLabel = (periodIndex: number) =>
    institution.config.periods.find((p) => p.index === periodIndex)?.label ?? `P${periodIndex + 1}`;

  const handleGenerateClick = () => {
    const missing: string[] = [];
    if (institution.classes.length === 0) missing.push('Classes');
    if (institution.teachers.length === 0) missing.push('Teachers');
    if (institution.subjects.length === 0) missing.push('Subjects');

    if (missing.length > 0) {
      setEmptySetupAlert(
        `Please add at least one item in ${missing.join(', ')} and click Save before generating a timetable.`
      );
      setShakeGenerate(true);
      setTimeout(() => setShakeGenerate(false), 500);
      onGenerateTimetable?.();
      return;
    }

    setEmptySetupAlert('');
    setIsManualEditActive(false);
    onGenerateTimetable?.();
  };

  const manualEditIssues = useMemo<ManualEditIssue[]>(() => {
    if (!hasManualEdits || slots.length === 0) return [];

    const issues: ManualEditIssue[] = [];

    for (let i = 0; i < slots.length; i++) {
      const a = slots[i];
      const dayName = institution.config.workingDays[a.day] ?? `Day ${a.day + 1}`;
      const periodDef = institution.config.periods.find((p) => p.index === a.startPeriod);
      const periodName = periodDef?.label ?? getPeriodLabel(a.startPeriod);
      const subjName = getSubjectLabel(a.subjectId);

      if (!periodDef || periodDef.kind === 'break') {
        issues.push({
          id: `break_${a.id}`,
          severity: 'error',
          message: `Manual Edit Error: "${subjName}" on ${dayName} (${periodName}) is placed in a non-teaching/break slot.`,
        });
      }

      for (const tid of a.teacherIds) {
        const teacher = institution.teachers.find((t) => t.id === tid);
        const isAvailable = teacher?.availability?.[a.day]?.[a.startPeriod] ?? true;
        if (teacher && !isAvailable) {
          issues.push({
            id: `avail_${a.id}_${tid}`,
            severity: 'error',
            message: `Manual Edit Error: Teacher ${getTeacherLabel(tid)} is unavailable on ${dayName} ${periodName} for "${subjName}".`,
          });
        }
      }

      for (let j = i + 1; j < slots.length; j++) {
        const b = slots[j];
        if (a.day !== b.day) continue;

        const aStart = a.startPeriod;
        const aEnd = a.startPeriod + (a.length || 1);
        const bStart = b.startPeriod;
        const bEnd = b.startPeriod + (b.length || 1);
        const overlapsPeriod = aStart < bEnd && bStart < aEnd;
        if (!overlapsPeriod) continue;

        const sharedTeachers = a.teacherIds.filter((tid) => b.teacherIds.includes(tid));
        for (const tid of sharedTeachers) {
          issues.push({
            id: `tclash_${a.id}_${b.id}_${tid}`,
            severity: 'error',
            message: `Manual Edit Error: Teacher clash for ${getTeacherLabel(tid)} on ${dayName} ${periodName} ("${getSubjectLabel(a.subjectId)}" vs "${getSubjectLabel(b.subjectId)}").`,
          });
        }

        const sharedClasses = a.classIds.filter((cid) => b.classIds.includes(cid));
        for (const cid of sharedClasses) {
          issues.push({
            id: `cclash_${a.id}_${b.id}_${cid}`,
            severity: 'error',
            message: `Manual Edit Error: Class clash in ${getClassLabel(cid)} on ${dayName} ${periodName} ("${getSubjectLabel(a.subjectId)}" vs "${getSubjectLabel(b.subjectId)}").`,
          });
        }

        if (a.roomId && b.roomId && a.roomId === b.roomId) {
          const roomName = institution.rooms.find((r) => r.id === a.roomId)?.name ?? a.roomId;
          issues.push({
            id: `rclash_${a.id}_${b.id}_${a.roomId}`,
            severity: 'error',
            message: `Manual Edit Error: Room clash in ${roomName} on ${dayName} ${periodName}.`,
          });
        }
      }
    }

    return issues;
  }, [hasManualEdits, slots, institution]);

  const updateSlots = (next: TimetableSlot[]) => {
    setHistory((prev) => [...prev, slots]);
    setRedoStack([]);
    setLocalSlots(next);
    setHasManualEdits(true);
    if (onLockedSlotsChange) {
      onLockedSlotsChange(next.filter((s) => s.isLocked));
    }
  };

  const handleUndo = () => {
    if (!isManualEditActive || history.length === 0) return;
    const previous = history[history.length - 1];
    setRedoStack((prev) => [...prev, slots]);
    setHistory((prev) => prev.slice(0, -1));
    setLocalSlots(previous);
    setHasManualEdits(true);
  };

  const handleRedo = () => {
    if (!isManualEditActive || redoStack.length === 0) return;
    const next = redoStack[redoStack.length - 1];
    setHistory((prev) => [...prev, slots]);
    setRedoStack((prev) => prev.slice(0, -1));
    setLocalSlots(next);
    setHasManualEdits(true);
  };

  const handleRestoreAutoGenerated = () => {
    if (!solverSlots || solverSlots.length === 0) return;
    setLocalSlots(solverSlots);
    setHistory([]);
    setRedoStack([]);
    setSelectedSlotId(null);
    setDraggedSlotId(null);
    setHasManualEdits(false);
    setActionNotice('Restored clean auto-generated timetable (0 errors).');
    if (onLockedSlotsChange) {
      onLockedSlotsChange(solverSlots.filter((s) => s.isLocked));
    }
  };

  const targetOptions = useMemo(() => {
    if (viewMode === 'class') {
      return institution.classes.map((c) => ({ id: c.id, label: c.name }));
    }
    if (viewMode === 'teacher') {
      return institution.teachers.map((t) => ({ id: t.id, label: `${t.name} (${t.code})` }));
    }
    if (viewMode === 'room') {
      return institution.rooms.map((r) => ({ id: r.id, label: r.name }));
    }
    return [];
  }, [institution, viewMode]);

  const activeTargetId =
    viewMode === 'master'
      ? ''
      : targetOptions.some((o) => o.id === selectedTargetId)
      ? selectedTargetId
      : targetOptions[0]?.id ?? '';

  const visibleSlots = useMemo(() => {
    if (viewMode === 'master') return slots;
    if (!activeTargetId) return [];
    return slots.filter((s) => {
      if (viewMode === 'class') return s.classIds.includes(activeTargetId);
      if (viewMode === 'teacher') return s.teacherIds.includes(activeTargetId);
      if (viewMode === 'room') return s.roomId === activeTargetId;
      return true;
    });
  }, [slots, viewMode, activeTargetId]);

  const handleMoveSlot = (slotId: string, day: number, startPeriod: number) => {
    if (!isManualEditActive) {
      setActionNotice('Enable "Manual Edit" after generating a timetable to move slots.');
      return;
    }
    const next = slots.map((s) =>
      s.id === slotId ? { ...s, day, startPeriod } : s
    );
    updateSlots(next);
    setDraggedSlotId(null);
    setSelectedSlotId(null);
    setActionNotice('');
  };

  const handleTogglePin = (slotId: string) => {
    if (!isManualEditActive) {
      setActionNotice('Enable "Manual Edit" after generating a timetable to pin/unpin slots.');
      return;
    }
    const next = slots.map((s) =>
      s.id === slotId ? { ...s, isLocked: !s.isLocked } : s
    );
    updateSlots(next);
  };

  const handlePinAllShown = () => {
    if (!isManualEditActive) return;
    const shownIds = new Set(visibleSlots.map((s) => s.id));
    const next = slots.map((s) =>
      shownIds.has(s.id) ? { ...s, isLocked: true } : s
    );
    updateSlots(next);
  };

  const handleUnpinAll = () => {
    if (!isManualEditActive) return;
    const shownIds = new Set(visibleSlots.map((s) => s.id));
    const next = slots.map((s) =>
      shownIds.has(s.id) ? { ...s, isLocked: false } : s
    );
    updateSlots(next);
  };

  return (
    <section className="editor-card" aria-label="Timetable Editor & Views">
      <style>{EDITOR_STYLES}</style>

      <div className="editor-header">
        <div>
          <h2 className="editor-heading">Timetable Editor &amp; Views</h2>
          <p className="editor-subtitle">
            {viewMode === 'master'
              ? 'Master school view'
              : `${viewMode.charAt(0).toUpperCase() + viewMode.slice(1)} view`}{' '}
            · Automated generation excludes all hard conflicts
          </p>
        </div>

        <div className="status-row">
          {!hasGeneratedTimetable ? (
            <span className="status-pill pill-locked">Generate first to unlock Manual Edit</span>
          ) : hasManualEdits ? (
            <span className="status-pill pill-manual">
              Manual Edit Active · {manualEditIssues.length}{' '}
              {manualEditIssues.length === 1 ? 'Error' : 'Errors'}
            </span>
          ) : (
            <span className="status-pill pill-auto">Clean Auto-Generated (0 Errors)</span>
          )}
          <span className="status-pill pill-locked">{slots.length} total slots</span>
        </div>
      </div>

      {emptySetupAlert && (
        <div className="missing-data-alert" role="alert">
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <span
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                width: 22,
                height: 22,
                borderRadius: '50%',
                background: '#f59e0b',
                color: '#ffffff',
                fontWeight: 800,
                fontSize: 13,
                flexShrink: 0,
              }}
            >
              !
            </span>
            <span style={{ fontWeight: 600 }}>{emptySetupAlert}</span>
          </div>
          <button
            type="button"
            onClick={() => setEmptySetupAlert('')}
            aria-label="Close alert"
            style={{
              background: 'transparent',
              border: 'none',
              color: '#92400e',
              fontWeight: 700,
              fontSize: 14,
              cursor: 'pointer',
              padding: '0 4px',
            }}
          >
            ✕
          </button>
        </div>
      )}

      <div className="editor-controls-stack">
        <div className="editor-group">
          <button
            type="button"
            onClick={handleGenerateClick}
            className={`editor-btn editor-btn-primary ${shakeGenerate ? 'editor-btn-shake' : ''}`}
          >
            Generate timetable
          </button>

          <button
            type="button"
            disabled={!hasGeneratedTimetable}
            onClick={() => {
              setIsManualEditActive((prev) => {
                const next = !prev;
                if (!next) {
                  setSelectedSlotId(null);
                  setDraggedSlotId(null);
                }
                return next;
              });
            }}
            className={`editor-btn ${isManualEditActive ? 'editor-btn-edit-on' : ''}`}
          >
            {isManualEditActive ? '✓ Manual Edit Enabled' : 'Manual Edit'}
          </button>

          {hasManualEdits && hasGeneratedTimetable && (
            <button
              type="button"
              onClick={handleRestoreAutoGenerated}
              className="editor-btn"
            >
              Reset to Clean Auto-Generated
            </button>
          )}

          <button
            type="button"
            onClick={handleUndo}
            disabled={!isManualEditActive || history.length === 0}
            className="editor-btn"
          >
            Undo
          </button>
          <button
            type="button"
            onClick={handleRedo}
            disabled={!isManualEditActive || redoStack.length === 0}
            className="editor-btn"
          >
            Redo
          </button>
        </div>

        <div className="editor-group">
          <div className="view-segmented" role="group" aria-label="View mode">
            {(
              [
                { id: 'class', label: 'Class view' },
                { id: 'teacher', label: 'Teacher view' },
                { id: 'room', label: 'Room view' },
                { id: 'master', label: 'Master school view' },
              ] as const
            ).map((mode) => (
              <button
                key={mode.id}
                type="button"
                onClick={() => {
                  setViewMode(mode.id);
                  if (mode.id === 'class' && institution.classes[0]) {
                    setSelectedTargetId(institution.classes[0].id);
                  } else if (mode.id === 'teacher' && institution.teachers[0]) {
                    setSelectedTargetId(institution.teachers[0].id);
                  } else if (mode.id === 'room' && institution.rooms[0]) {
                    setSelectedTargetId(institution.rooms[0].id);
                  }
                }}
                className={`editor-btn ${viewMode === mode.id ? 'editor-btn-active' : ''}`}
              >
                {mode.label}
              </button>
            ))}
          </div>
        </div>

        <div className="editor-group">
          {viewMode !== 'master' && (
            <select
              aria-label="Select target"
              value={activeTargetId}
              onChange={(e) => setSelectedTargetId(e.target.value)}
              className="editor-select"
              style={{ flex: '1 1 170px' }}
            >
              {targetOptions.map((opt) => (
                <option key={opt.id} value={opt.id}>
                  {opt.label}
                </option>
              ))}
            </select>
          )}
          <button
            type="button"
            onClick={handlePinAllShown}
            disabled={!isManualEditActive || visibleSlots.length === 0}
            className="editor-btn"
          >
            Pin all shown
          </button>
          <button
            type="button"
            onClick={handleUnpinAll}
            disabled={!isManualEditActive || visibleSlots.length === 0}
            className="editor-btn"
          >
            Unpin all
          </button>
        </div>
      </div>

      {manualEditIssues.length > 0 && (
        <div className="error-banner" role="alert">
          <p className="error-banner-title">
            Manual Editing Errors Detected ({manualEditIssues.length}) — Automated generation excludes all such errors:
          </p>
          <ul className="error-list">
            {manualEditIssues.map((issue) => (
              <li key={issue.id}>{issue.message}</li>
            ))}
          </ul>
        </div>
      )}

      {actionNotice && (
        <div className="warning-banner" role="status">
          {actionNotice}
        </div>
      )}

      <p className="editor-helper">
        {!hasGeneratedTimetable
          ? 'Generate a timetable first. Automated generation excludes conflicts automatically; manual editing unlocks after generation.'
          : isManualEditActive
          ? 'Manual Edit is ON: Tap a lesson, then tap an empty slot (or drag on desktop) to move it. Any conflict caused by manual editing will be reported above.'
          : 'Viewing clean auto-generated timetable. Tap "Manual Edit" above if you want to manually adjust slots.'}
      </p>

      {slots.length === 0 ? (
        <div className="editor-empty">
          No timetable yet. Generate one to view or manually edit.
        </div>
      ) : (
        <div className="table-scroll-wrap">
          <table className="editor-grid-table">
            <thead>
              <tr>
                <th className="sticky-day" style={{ textAlign: 'left', zIndex: 3 }}>
                  Day
                </th>
                {institution.config.periods.map((p) => (
                  <th key={p.index}>{p.label}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {institution.config.workingDays.map((dayName, dIdx) => (
                <tr key={dayName}>
                  <td className="sticky-day">{dayName}</td>
                  {institution.config.periods.map((p) => {
                    if (p.kind === 'break') {
                      return (
                        <td
                          key={p.index}
                          style={{ textAlign: 'center', color: '#94a3b8', background: '#f8fafc' }}
                        >
                          Break
                        </td>
                      );
                    }

                    const cellSlots = visibleSlots.filter(
                      (s) => s.day === dIdx && s.startPeriod === p.index
                    );

                    return (
                      <td
                        key={p.index}
                        onDragOver={(e) => {
                          if (isManualEditActive) e.preventDefault();
                        }}
                        onDrop={() => {
                          if (isManualEditActive && draggedSlotId) {
                            handleMoveSlot(draggedSlotId, dIdx, p.index);
                          }
                        }}
                        onClick={() => {
                          if (isManualEditActive && selectedSlotId && cellSlots.length === 0) {
                            handleMoveSlot(selectedSlotId, dIdx, p.index);
                          }
                        }}
                        style={{
                          minWidth: 112,
                          cursor: isManualEditActive && selectedSlotId ? 'pointer' : 'default',
                        }}
                      >
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                          {cellSlots.map((slot) => {
                            const isSelected = selectedSlotId === slot.id;
                            return (
                              <div
                                key={slot.id}
                                draggable={isManualEditActive}
                                onDragStart={() => {
                                  if (isManualEditActive) setDraggedSlotId(slot.id);
                                }}
                                onClick={(e) => {
                                  if (!isManualEditActive) return;
                                  e.stopPropagation();
                                  setSelectedSlotId((curr) =>
                                    curr === slot.id ? null : slot.id
                                  );
                                }}
                                className="slot-chip"
                                style={{
                                  border: isSelected
                                    ? '1.5px solid #4f46e5'
                                    : '1px solid #cbd5e1',
                                  background: isSelected ? '#eef2ff' : '#f8fafc',
                                  cursor: isManualEditActive ? 'grab' : 'default',
                                }}
                              >
                                <span style={{ wordBreak: 'break-word' }}>
                                  {getSubjectLabel(slot.subjectId)}
                                </span>
                                <button
                                  type="button"
                                  disabled={!isManualEditActive}
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    handleTogglePin(slot.id);
                                  }}
                                  title={slot.isLocked ? 'Unpin slot' : 'Pin slot'}
                                  style={{
                                    border: 'none',
                                    background: 'transparent',
                                    cursor: isManualEditActive ? 'pointer' : 'default',
                                    fontSize: 13,
                                    padding: '2px',
                                    minWidth: 24,
                                    minHeight: 24,
                                    opacity: isManualEditActive ? 1 : 0.6,
                                  }}
                                >
                                  {slot.isLocked ? '🔒' : '🔓'}
                                </button>
                              </div>
                            );
                          })}
                        </div>
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
};