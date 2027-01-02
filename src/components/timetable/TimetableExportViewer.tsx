import React, { useMemo, useState } from 'react';
import { formatTimeRange12h } from '../../periods/periodClassRules';
import type { Institution, TimetableSlot } from '../../types/timetable';

interface TimetableExportViewerProps {
  institution: Institution;
  slots: TimetableSlot[];
}

function escapeCsv(value: string): string {
  const safe = value.replace(/"/g, '""');
  return `"${safe}"`;
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function triggerDownload(content: string | BlobPart[], mimeType: string, filename: string): void {
  const blob = new Blob(Array.isArray(content) ? content : [content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}

function shortDayCode(dayName: string): string {
  const clean = dayName.trim();
  if (!clean) return '';
  return clean.slice(0, 2);
}

export function TimetableExportViewer({ institution, slots }: TimetableExportViewerProps) {
  const [selectedSubjectId, setSelectedSubjectId] = useState<string>('all');
  const [selectedTeacherId, setSelectedTeacherId] = useState<string>('all');
  const [selectedDay, setSelectedDay] = useState<string>('all');
  const [selectedClassId, setSelectedClassId] = useState<string>(() => institution.classes[0]?.id ?? 'all');
  const [classTeacherName, setClassTeacherName] = useState<string>('');
  const [layoutMode, setLayoutMode] = useState<'classic-grid' | 'table'>('classic-grid');
  const [showPreview, setShowPreview] = useState<boolean>(true);

  const subjectCodeMap = useMemo(
    () => new Map(institution.subjects.map((s) => [s.id, s.code])),
    [institution.subjects]
  );

  const subjectFullMap = useMemo(
    () => new Map(institution.subjects.map((s) => [s.id, `${s.name} (${s.code})`])),
    [institution.subjects]
  );

  const teacherNameMap = useMemo(
    () => new Map(institution.teachers.map((t) => [t.id, t.name])),
    [institution.teachers]
  );

  const teacherFullMap = useMemo(
    () => new Map(institution.teachers.map((t) => [t.id, `${t.name} (${t.code})`])),
    [institution.teachers]
  );

  const classMap = useMemo(
    () => new Map(institution.classes.map((c) => [c.id, c.name])),
    [institution.classes]
  );

  const roomMap = useMemo(
    () => new Map(institution.rooms.map((r) => [r.id, r.name])),
    [institution.rooms]
  );

  const periodRangeMap = useMemo(
    () => new Map(institution.config.periods.map((p) => [p.index, formatTimeRange12h(p.startTime, p.endTime)])),
    [institution.config.periods]
  );

  const periodLabelMap = useMemo(
    () => new Map(institution.config.periods.map((p) => [p.index, `${p.label} (${formatTimeRange12h(p.startTime, p.endTime)})`])),
    [institution.config.periods]
  );

  const teachingPeriods = useMemo(
    () => institution.config.periods.filter((p) => p.kind === 'teaching'),
    [institution.config.periods]
  );

  const filteredSlots = useMemo(() => {
    return slots.filter((slot) => {
      if (selectedSubjectId !== 'all' && slot.subjectId !== selectedSubjectId) return false;
      if (selectedTeacherId !== 'all' && !slot.teacherIds.includes(selectedTeacherId)) return false;
      if (selectedDay !== 'all' && slot.day !== Number(selectedDay)) return false;
      if (selectedClassId !== 'all' && !slot.classIds.includes(selectedClassId)) return false;
      return true;
    });
  }, [slots, selectedSubjectId, selectedTeacherId, selectedDay, selectedClassId]);

  const isStaffMode = selectedTeacherId !== 'all';
  const isClassAndSubjectMode = selectedClassId !== 'all' && selectedSubjectId !== 'all';
  const isSubjectOnlyMode = !isStaffMode && !isClassAndSubjectMode && selectedSubjectId !== 'all';

  const topMetaLabel = useMemo(() => {
    if (isStaffMode) return '';
    const custom = classTeacherName.trim();
    if (custom) return `Class teacher: ${custom.toUpperCase()}`;
    const fallbackTeacher = institution.teachers[0]?.name;
    return fallbackTeacher ? `Class teacher: ${fallbackTeacher.toUpperCase()}` : '';
  }, [isStaffMode, classTeacherName, institution.teachers]);

  const bottomLeftLabel = useMemo(() => {
    if (isStaffMode) {
      const tName = teacherNameMap.get(selectedTeacherId) ?? selectedTeacherId;
      return `Teacher ${tName.toUpperCase()}`;
    }
    if (isClassAndSubjectMode) {
      const clsName = classMap.get(selectedClassId) ?? selectedClassId;
      const subName = subjectFullMap.get(selectedSubjectId) ?? selectedSubjectId;
      return `${clsName.toUpperCase()} — ${subName.toUpperCase()}`;
    }
    if (isSubjectOnlyMode) {
      return (subjectFullMap.get(selectedSubjectId) ?? selectedSubjectId).toUpperCase();
    }
    if (selectedClassId !== 'all') {
      return (classMap.get(selectedClassId) ?? selectedClassId).toUpperCase();
    }
    return institution.name.toUpperCase();
  }, [
    isStaffMode,
    isClassAndSubjectMode,
    isSubjectOnlyMode,
    selectedTeacherId,
    selectedClassId,
    selectedSubjectId,
    teacherNameMap,
    classMap,
    subjectFullMap,
    institution.name,
  ]);

  const generatedDateText = useMemo(() => {
    const now = new Date();
    return `${now.getMonth() + 1}/${now.getDate()}/${now.getFullYear()}`;
  }, []);

  const rows = useMemo(() => {
    return filteredSlots.map((slot) => {
      const dayName = institution.config.workingDays[slot.day] ?? `Day ${slot.day + 1}`;
      const periodLabel = periodLabelMap.get(slot.startPeriod) ?? `P${slot.startPeriod + 1}`;
      const subjectLabel = subjectFullMap.get(slot.subjectId) ?? slot.subjectId;
      const classLabel =
        slot.classIds.map((id) => classMap.get(id) ?? id).join(', ') ||
        slot.subBatchIds.join(', ') ||
        '-';
      const teacherLabel =
        slot.teacherIds.map((id) => teacherFullMap.get(id) ?? id).join(', ') || '-';
      const roomLabel = slot.roomId ? roomMap.get(slot.roomId) ?? slot.roomId : '-';

      return {
        id: slot.id,
        day: dayName,
        period: periodLabel,
        className: classLabel,
        subject: subjectLabel,
        teacher: teacherLabel,
        room: roomLabel,
        length: slot.length,
        locked: slot.isLocked ? 'Yes' : 'No',
      };
    });
  }, [
    filteredSlots,
    institution.config.workingDays,
    periodLabelMap,
    subjectFullMap,
    classMap,
    teacherFullMap,
    roomMap,
  ]);

  const filterSuffix = useMemo(() => {
    const parts: string[] = [];
    if (selectedClassId !== 'all') parts.push(classMap.get(selectedClassId) ?? selectedClassId);
    if (selectedTeacherId !== 'all') parts.push(teacherNameMap.get(selectedTeacherId) ?? selectedTeacherId);
    if (selectedSubjectId !== 'all') parts.push(subjectFullMap.get(selectedSubjectId) ?? selectedSubjectId);
    if (selectedDay !== 'all') {
      parts.push(institution.config.workingDays[Number(selectedDay)] ?? `Day${Number(selectedDay) + 1}`);
    }
    return parts.length > 0 ? parts.join('_').replace(/[^a-zA-Z0-9_-]+/g, '_') : 'all';
  }, [
    selectedClassId,
    selectedTeacherId,
    selectedSubjectId,
    selectedDay,
    classMap,
    teacherNameMap,
    subjectFullMap,
    institution.config.workingDays,
  ]);

  const visibleDays = useMemo(() => {
    if (selectedDay !== 'all') {
      const idx = Number(selectedDay);
      const name = institution.config.workingDays[idx];
      return name ? [{ idx, name }] : [];
    }
    return institution.config.workingDays.map((name, idx) => ({ idx, name }));
  }, [selectedDay, institution.config.workingDays]);

  const getClassicCellData = (dayIdx: number, periodIdx: number) => {
    const matching = filteredSlots.filter(
      (s) => s.day === dayIdx && periodIdx >= s.startPeriod && periodIdx < s.startPeriod + s.length
    );
    if (matching.length === 0) return null;

    return matching.map((slot) => {
      const subCode = subjectCodeMap.get(slot.subjectId) ?? slot.subjectId;
      const clsLabel = slot.classIds.map((id) => classMap.get(id) ?? id).join(', ') || '-';
      const tchLabel = slot.teacherIds.map((id) => teacherNameMap.get(id) ?? id).join(', ') || '-';

      if (isStaffMode) {
        return {
          id: `${slot.id}_${periodIdx}`,
          topCode: subCode,
          bottomLine: clsLabel,
        };
      }

      if (isClassAndSubjectMode) {
        return {
          id: `${slot.id}_${periodIdx}`,
          topCode: subCode,
          bottomLine: tchLabel,
        };
      }

      if (isSubjectOnlyMode) {
        return {
          id: `${slot.id}_${periodIdx}`,
          topCode: clsLabel,
          bottomLine: tchLabel,
        };
      }

      return {
        id: `${slot.id}_${periodIdx}`,
        topCode: subCode,
        bottomLine: selectedClassId === 'all' ? `${clsLabel} · ${tchLabel}` : tchLabel,
      };
    });
  };

  if (!slots || slots.length === 0) {
    return null;
  }

  const handleDownloadCsv = () => {
    const headers = ['Day', 'Period', 'Class', 'Subject', 'Teacher', 'Room', 'Length', 'Locked'];
    const lines = [
      headers.map(escapeCsv).join(','),
      ...rows.map((r) =>
        [
          r.day,
          r.period,
          r.className,
          r.subject,
          r.teacher,
          r.room,
          String(r.length),
          r.locked,
        ]
          .map(escapeCsv)
          .join(',')
      ),
    ];
    triggerDownload('\uFEFF' + lines.join('\n'), 'text/csv;charset=utf-8;', `timetable_${filterSuffix}.csv`);
  };

  const handleDownloadExcel = () => {
    const tableHtml = `
      <html xmlns:o="urn:schemas-microsoft-com:office:office"
            xmlns:x="urn:schemas-microsoft-com:office:excel"
            xmlns="http://www.w3.org/TR/REC-html40">
        <head>
          <meta charset="utf-8" />
        </head>
        <body>
          <h3>${escapeHtml(bottomLeftLabel)}</h3>
          <table border="1">
            <thead>
              <tr>
                <th>Day</th>
                <th>Period</th>
                <th>Class</th>
                <th>Subject</th>
                <th>Teacher</th>
                <th>Room</th>
                <th>Length</th>
                <th>Locked</th>
              </tr>
            </thead>
            <tbody>
              ${rows
                .map(
                  (r) => `
                <tr>
                  <td>${escapeHtml(r.day)}</td>
                  <td>${escapeHtml(r.period)}</td>
                  <td>${escapeHtml(r.className)}</td>
                  <td>${escapeHtml(r.subject)}</td>
                  <td>${escapeHtml(r.teacher)}</td>
                  <td>${escapeHtml(r.room)}</td>
                  <td>${r.length}</td>
                  <td>${escapeHtml(r.locked)}</td>
                </tr>`
                )
                .join('')}
            </tbody>
          </table>
        </body>
      </html>
    `;
    triggerDownload(tableHtml, 'application/vnd.ms-excel;charset=utf-8;', `timetable_${filterSuffix}.xls`);
  };

  const handleViewOrDownloadPdf = () => {
    const printWin = window.open('', '_blank', 'width=1160,height=800');
    if (!printWin) return;

    const sheetHtml = `
      <div class="sheet-wrap">
        <div class="top-bar">
          <div class="inst-name">${escapeHtml(institution.name)}</div>
          ${topMetaLabel ? `<div class="class-teacher">${escapeHtml(topMetaLabel)}</div>` : ''}
        </div>

        <table class="tt-table">
          <thead>
            <tr>
              <th class="day-col"></th>
              ${teachingPeriods
                .map(
                  (p, idx) => `
                <th class="period-col">
                  <div class="p-num">${idx + 1}</div>
                  <div class="p-time">${escapeHtml(periodRangeMap.get(p.index) ?? formatTimeRange12h(p.startTime, p.endTime))}</div>
                </th>`
                )
                .join('')}
            </tr>
          </thead>
          <tbody>
            ${visibleDays
              .map(
                (d) => `
              <tr>
                <td class="day-cell">${escapeHtml(shortDayCode(d.name))}</td>
                ${teachingPeriods
                  .map((p) => {
                    const items = getClassicCellData(d.idx, p.index);
                    if (!items || items.length === 0) {
                      return `<td class="slot-cell"></td>`;
                    }
                    return `
                      <td class="slot-cell">
                        <div class="slot-stack">
                          ${items
                            .map(
                              (it) => `
                            <div class="slot-item">
                              <div class="slot-code">${escapeHtml(it.topCode)}</div>
                              <div class="slot-main">${escapeHtml(it.bottomLine)}</div>
                            </div>`
                            )
                            .join('')}
                        </div>
                      </td>`;
                  })
                  .join('')}
              </tr>`
              )
              .join('')}
          </tbody>
        </table>

        <div class="footer-bar">
          <div>
            <div class="footer-title">${escapeHtml(bottomLeftLabel)}</div>
            <div class="footer-sub">Timetable generated: ${escapeHtml(generatedDateText)}</div>
          </div>
          <div class="footer-brand">Timetable Grid</div>
        </div>
      </div>
    `;

    const html = `
      <!doctype html>
      <html>
        <head>
          <meta charset="utf-8" />
          <title>${escapeHtml(bottomLeftLabel)} — Timetable</title>
          <style>
            @page {
              size: A4 landscape;
              margin: 10mm;
            }
            * {
              box-sizing: border-box;
            }
            body {
              font-family: Arial, Helvetica, sans-serif;
              margin: 0;
              padding: 16px;
              color: #111827;
              background: #fff;
            }
            .no-print {
              margin-bottom: 12px;
              display: flex;
              align-items: center;
              gap: 10px;
            }
            .print-btn {
              padding: 7px 14px;
              font-size: 13px;
              font-weight: 600;
              background: #111827;
              color: #fff;
              border: none;
              border-radius: 4px;
              cursor: pointer;
            }
            .sheet-wrap {
              width: 100%;
              page-break-inside: avoid;
            }
            .top-bar {
              display: flex;
              justify-content: space-between;
              align-items: flex-end;
              margin-bottom: 6px;
            }
            .inst-name {
              font-size: 13px;
              font-weight: 700;
              text-transform: uppercase;
              letter-spacing: 0.4px;
            }
            .class-teacher {
              font-size: 12px;
              font-weight: 700;
              text-transform: uppercase;
              letter-spacing: 0.3px;
            }
            .tt-table {
              width: 100%;
              border-collapse: collapse;
              table-layout: fixed;
              border: 1.5px solid #111827;
            }
            .day-col {
              width: 44px;
              border: 1.5px solid #111827;
            }
            .period-col {
              border: 1.5px solid #111827;
              padding: 5px 2px;
              text-align: center;
              vertical-align: middle;
            }
            .p-num {
              font-size: 15px;
              font-weight: 700;
              line-height: 1.1;
            }
            .p-time {
              font-size: 8.5px;
              color: #374151;
              margin-top: 2px;
              white-space: nowrap;
            }
            .day-cell {
              border: 1.5px solid #111827;
              font-size: 14px;
              font-weight: 700;
              text-align: center;
              vertical-align: middle;
              height: 76px;
            }
            .slot-cell {
              border: 1.5px solid #111827;
              padding: 4px 5px;
              vertical-align: top;
              height: 76px;
              overflow: hidden;
            }
            .slot-stack {
              display: flex;
              flex-direction: column;
              justify-content: space-between;
              height: 100%;
              gap: 3px;
            }
            .slot-item {
              display: flex;
              flex-direction: column;
              justify-content: space-between;
              flex: 1;
            }
            .slot-item + .slot-item {
              border-top: 1px dashed #cbd5e1;
              padding-top: 2px;
            }
            .slot-code {
              font-size: 9px;
              font-weight: 700;
              text-align: left;
              line-height: 1.1;
              color: #111827;
            }
            .slot-main {
              font-size: 10px;
              font-weight: 700;
              text-align: center;
              line-height: 1.15;
              margin: auto 0;
              text-transform: uppercase;
              word-break: break-word;
              color: #111827;
            }
            .footer-bar {
              display: flex;
              justify-content: space-between;
              align-items: flex-start;
              margin-top: 8px;
            }
            .footer-title {
              font-size: 14px;
              font-weight: 700;
              text-transform: uppercase;
            }
            .footer-sub {
              font-size: 10.5px;
              color: #4b5563;
              margin-top: 2px;
            }
            .footer-brand {
              font-size: 11px;
              color: #6b7280;
              font-style: italic;
            }
            @media print {
              .no-print {
                display: none !important;
              }
              body {
                padding: 0;
              }
            }
          </style>
        </head>
        <body>
          <div class="no-print">
            <button class="print-btn" onclick="window.print()">Print / Save as PDF (A4 Landscape)</button>
            <span style="font-size:12px; color:#4b5563;">Tip: Enable "Background graphics" if needed; A4 Landscape fits on 1 page.</span>
          </div>
          ${sheetHtml}
        </body>
      </html>
    `;
    printWin.document.open();
    printWin.document.write(html);
    printWin.document.close();
    printWin.focus();
  };

  const resetFilters = () => {
    setSelectedSubjectId('all');
    setSelectedTeacherId('all');
    setSelectedDay('all');
    setSelectedClassId('all');
  };

  return (
    <section className="space-y-4 rounded border border-slate-200 bg-white p-4">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 pb-3">
        <div>
          <h2 className="text-lg font-semibold">Filtered View &amp; Export (CSV / Excel / PDF)</h2>
          <p className="text-xs text-slate-600">
            Showing {rows.length} of {slots.length} slots · Filter by Class, Teacher, Subject, or Day
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() =>
              setLayoutMode((prev) => (prev === 'classic-grid' ? 'table' : 'classic-grid'))
            }
            className="rounded border border-slate-300 bg-slate-50 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100"
          >
            {layoutMode === 'classic-grid' ? 'Switch to List Table' : 'Switch to Classic Grid'}
          </button>
          <button
            type="button"
            onClick={() => setShowPreview((prev) => !prev)}
            className="rounded border border-slate-300 bg-slate-50 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100"
          >
            {showPreview ? 'Hide View' : 'Show View'}
          </button>
          <button
            type="button"
            onClick={handleDownloadCsv}
            className="rounded bg-emerald-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-emerald-700"
          >
            Download CSV
          </button>
          <button
            type="button"
            onClick={handleDownloadExcel}
            className="rounded bg-teal-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-teal-700"
          >
            Download Excel (.xls)
          </button>
          <button
            type="button"
            onClick={handleViewOrDownloadPdf}
            className="rounded bg-indigo-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-indigo-700"
          >
            View / Save PDF
          </button>
        </div>
      </div>

      {/* Filters: Class, Teacher, Subject, Day + Class Teacher Name */}
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-6">
        <div>
          <label className="block text-xs font-medium text-slate-600">Class</label>
          <select
            value={selectedClassId}
            onChange={(e) => setSelectedClassId(e.target.value)}
            className="mt-1 w-full rounded border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
          >
            <option value="all">All Classes</option>
            {institution.classes.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
        </div>

        <div>
          <label className="block text-xs font-medium text-slate-600">Teacher</label>
          <select
            value={selectedTeacherId}
            onChange={(e) => setSelectedTeacherId(e.target.value)}
            className="mt-1 w-full rounded border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
          >
            <option value="all">All Teachers</option>
            {institution.teachers.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name} ({t.code})
              </option>
            ))}
          </select>
        </div>

        <div>
          <label className="block text-xs font-medium text-slate-600">Subject</label>
          <select
            value={selectedSubjectId}
            onChange={(e) => setSelectedSubjectId(e.target.value)}
            className="mt-1 w-full rounded border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
          >
            <option value="all">All Subjects</option>
            {institution.subjects.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name} ({s.code})
              </option>
            ))}
          </select>
        </div>

        <div>
          <label className="block text-xs font-medium text-slate-600">Day</label>
          <select
            value={selectedDay}
            onChange={(e) => setSelectedDay(e.target.value)}
            className="mt-1 w-full rounded border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
          >
            <option value="all">All Days</option>
            {institution.config.workingDays.map((dayName, idx) => (
              <option key={dayName} value={String(idx)}>
                {dayName}
              </option>
            ))}
          </select>
        </div>

        <div>
          <label className="block text-xs font-medium text-slate-600">Class Teacher Label</label>
          <input
            type="text"
            value={classTeacherName}
            onChange={(e) => setClassTeacherName(e.target.value)}
            placeholder="e.g. SABIQ HUDAWI"
            className="mt-1 w-full rounded border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
          />
        </div>

        <div className="flex items-end">
          <button
            type="button"
            onClick={resetFilters}
            className="w-full rounded border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
          >
            Clear Filters
          </button>
        </div>
      </div>

      {/* Preview Area */}
      {showPreview && layoutMode === 'classic-grid' && (
        <div className="overflow-x-auto rounded border border-slate-900 bg-white p-4">
          <div className="mb-1.5 flex flex-wrap items-end justify-between gap-2 text-xs font-bold tracking-wide text-slate-900 uppercase">
            <span>{institution.name}</span>
            {topMetaLabel && <span>{topMetaLabel}</span>}
          </div>

          <table className="w-full min-w-[820px] table-fixed border-collapse border border-slate-900 text-slate-900">
            <thead>
              <tr>
                <th className="w-12 border border-slate-900 bg-white px-1 py-1.5 text-center" />
                {teachingPeriods.map((p, idx) => (
                  <th
                    key={p.index}
                    className="border border-slate-900 bg-white px-1 py-1.5 text-center align-middle"
                  >
                    <div className="text-base font-bold leading-tight">{idx + 1}</div>
                    <div className="mt-0.5 text-[10px] font-normal whitespace-nowrap text-slate-600">
                      {periodRangeMap.get(p.index) ?? formatTimeRange12h(p.startTime, p.endTime)}
                    </div>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {visibleDays.map((d) => (
                <tr key={d.idx} className="h-24">
                  <td className="border border-slate-900 bg-white px-1 text-center align-middle text-sm font-bold text-slate-900">
                    {shortDayCode(d.name)}
                  </td>
                  {teachingPeriods.map((p) => {
                    const items = getClassicCellData(d.idx, p.index);
                    return (
                      <td
                        key={`${d.idx}_${p.index}`}
                        className="border border-slate-900 bg-white p-1.5 align-top"
                      >
                        {items && (
                          <div className="flex h-full flex-col justify-between gap-1">
                            {items.map((it) => (
                              <div
                                key={it.id}
                                className="flex flex-1 flex-col justify-between border-b border-dashed border-slate-200 pb-1 last:border-b-0 last:pb-0"
                              >
                                <span className="text-[10px] font-bold leading-none text-slate-800">
                                  {it.topCode}
                                </span>
                                <span className="my-auto text-center text-[11px] font-bold leading-tight break-words text-slate-900 uppercase">
                                  {it.bottomLine}
                                </span>
                                <span className="h-1" />
                              </div>
                            ))}
                          </div>
                        )}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>

          <div className="mt-3 flex flex-wrap items-start justify-between gap-2 text-xs text-slate-900">
            <div>
              <div className="text-sm font-bold uppercase">{bottomLeftLabel}</div>
              <div className="mt-0.5 text-[11px] text-slate-600">
                Timetable generated: {generatedDateText}
              </div>
            </div>
            <div className="text-[11px] italic text-slate-500">Timetable Grid</div>
          </div>
        </div>
      )}

      {showPreview && layoutMode === 'table' && (
        <div className="max-h-80 overflow-auto rounded border border-slate-200">
          <table className="w-full border-collapse text-left text-xs">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50 text-slate-600">
                <th className="p-2">Day</th>
                <th className="p-2">Period</th>
                <th className="p-2">Class</th>
                <th className="p-2">Subject</th>
                <th className="p-2">Teacher</th>
                <th className="p-2">Room</th>
                <th className="p-2">Length</th>
                <th className="p-2">Locked</th>
              </tr>
            </thead>
            <tbody>
              {rows.length === 0 ? (
                <tr>
                  <td colSpan={8} className="p-4 text-center text-slate-500">
                    No matching slots for the selected filter.
                  </td>
                </tr>
              ) : (
                rows.map((r) => (
                  <tr key={r.id} className="border-b border-slate-100">
                    <td className="p-2 font-medium text-slate-800">{r.day}</td>
                    <td className="p-2 text-slate-700">{r.period}</td>
                    <td className="p-2 text-slate-700">{r.className}</td>
                    <td className="p-2 font-medium text-slate-800">{r.subject}</td>
                    <td className="p-2 text-slate-700">{r.teacher}</td>
                    <td className="p-2 text-slate-600">{r.room}</td>
                    <td className="p-2 text-slate-600">{r.length}</td>
                    <td className="p-2 text-slate-600">{r.locked}</td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}