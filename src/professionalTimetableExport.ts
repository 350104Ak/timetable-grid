import ExcelJS from 'exceljs';

export interface ExportPeriod {
  id: string;
  label: string; // e.g., "P0", "P1", "P2"...
  timeRange?: string; // e.g., "7:45 AM - 8:30 AM"
  isBreak?: boolean;
}

export interface ExportSlot {
  subject: string;
  teacher: string;
}

export interface ExportClassTimetable {
  classId: string;
  className: string;
  classTeacher?: string;
  academicYear?: string;
  // grid[day][periodId] = ExportSlot | null
  grid: Record<string, Record<string, ExportSlot | null>>;
}

export interface ExportTimetablePayload {
  institutionTitle?: string;
  academicYear?: string;
  generatedDate?: string;
  days: string[]; // e.g., ['Sa', 'Su', 'Mo', 'Tu', 'We', 'Th']
  periods: ExportPeriod[];
  classes: ExportClassTimetable[];
}

// 28 perceptually distinct, print-friendly colors ordered so consecutive
// teachers never share a similar hue. All pair crisply with #0F172A dark text.
const PALETTE_ARGB = [
  'FFF9A8A8', // Soft Coral
  'FF93C5FD', // Sky Blue
  'FF86EFAC', // Fresh Mint
  'FFFCD34D', // Warm Gold
  'FFC4B5FD', // Lavender
  'FFFDBA74', // Peach / Apricot
  'FF67E8F9', // Crisp Aqua
  'FFF9A8D4', // Rose Pink
  'FFBEF264', // Fresh Lime
  'FFA5B4FC', // Periwinkle
  'FFE6D5A8', // Warm Sand
  'FF5EEAD4', // Seafoam Teal
  'FFF5B09C', // Salmon / Terracotta
  'FF7DD3FC', // Clear Ice Blue
  'FFD8B4FE', // Orchid
  'FFFDE68A', // Butter Yellow
  'FFA7D7C5', // Eucalyptus
  'FFD8BFD8', // Dusty Mauve
  'FFB0C4DE', // Steel Blue
  'FFF7C5CC', // Blush
  'FFC5E1A5', // Pistachio
  'FF9AB8E8', // Cornflower
  'FFE9C48A', // Warm Ochre
  'FF80CBC4', // Muted Teal
  'FFE6B0D6', // Lilac Pink
  'FFCBD59E', // Olive Sage
  'FFBCC2E0', // Slate Lavender
  'FFCFD8DC', // Cool Pebble
];

function hslToArgb(h: number, s: number, l: number): string {
  s /= 100;
  l /= 100;
  const a = s * Math.min(l, 1 - l);
  const f = (n: number) => {
    const k = (n + h / 30) % 12;
    const color = l - a * Math.max(Math.min(k - 3, 9 - k, 1), -1);
    return Math.round(255 * color)
      .toString(16)
      .padStart(2, '0')
      .toUpperCase();
  };
  return `FF${f(0)}${f(8)}${f(4)}`;
}

export function createTeacherColorMap(payload: ExportTimetablePayload): Record<string, string> {
  const teachers = new Set<string>();
  for (const cls of payload.classes) {
    for (const day of payload.days) {
      for (const per of payload.periods) {
        const slot = cls.grid?.[day]?.[per.id];
        if (slot?.teacher?.trim()) {
          teachers.add(slot.teacher.trim());
        }
      }
    }
  }

  const sorted = Array.from(teachers).sort((a, b) => a.localeCompare(b));
  const map: Record<string, string> = {};
  sorted.forEach((name, idx) => {
    if (idx < PALETTE_ARGB.length) {
      map[name] = PALETTE_ARGB[idx];
    } else {
      const overflow = idx - PALETTE_ARGB.length;
      const hue = Math.round(((overflow + 1) * 137.508) % 360);
      const sat = overflow % 2 === 0 ? 64 : 52;
      const light = overflow % 2 === 0 ? 75 : 83;
      map[name] = hslToArgb(hue, sat, light);
    }
  });
  return map;
}

function applyThinBorder(cell: ExcelJS.Cell) {
  cell.border = {
    top: { style: 'thin', color: { argb: 'FFCBD5E1' } },
    left: { style: 'thin', color: { argb: 'FFCBD5E1' } },
    bottom: { style: 'thin', color: { argb: 'FFCBD5E1' } },
    right: { style: 'thin', color: { argb: 'FFCBD5E1' } },
  };
}

function styleHeaderCell(cell: ExcelJS.Cell, bgArgb = 'FF0F172A', fgArgb = 'FFFFFFFF') {
  cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: bgArgb } };
  cell.font = { bold: true, size: 10, color: { argb: fgArgb } };
  cell.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true };
  applyThinBorder(cell);
}

function sanitizeSheetName(raw: string): string {
  return raw.replace(/[\\/?*[\]:]/g, ' ').trim().slice(0, 31) || 'Sheet';
}

export function isBreakPeriod(p: ExportPeriod): boolean {
  return Boolean(p.isBreak) || /^break\b/i.test(p.label.trim());
}

export function formatBreakLabel(p: ExportPeriod): string {
  const title = (p.label.trim() || 'Break').toUpperCase();
  return p.timeRange ? `${title}  (${p.timeRange})` : title;
}

function mergeVerticalBreakColumns(
  ws: ExcelJS.Worksheet,
  periods: ExportPeriod[],
  headerRowIdx: number,
  lastDataRowIdx: number,
  firstPeriodCol: number
): void {
  if (lastDataRowIdx < headerRowIdx) return;
  periods.forEach((per, idx) => {
    if (!isBreakPeriod(per)) return;
    const col = firstPeriodCol + idx;
    if (lastDataRowIdx > headerRowIdx) {
      ws.mergeCells(headerRowIdx, col, lastDataRowIdx, col);
    }
    const cell = ws.getCell(headerRowIdx, col);
    cell.value = formatBreakLabel(per);
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFFFFF' } };
    cell.font = { bold: true, size: 8.5, color: { argb: 'FF334155' } };
    cell.alignment = {
      vertical: 'middle',
      horizontal: 'center',
      textRotation: -90,
      wrapText: false,
    };
    cell.border = {
      top: { style: 'thin', color: { argb: 'FFCBD5E1' } },
      left: { style: 'thin', color: { argb: 'FF94A3B8' } },
      bottom: { style: 'thin', color: { argb: 'FFCBD5E1' } },
      right: { style: 'thin', color: { argb: 'FF94A3B8' } },
    };
  });
}

function buildSlotValue(subject?: string, teacher?: string): ExcelJS.CellValue {
  const s = subject?.trim() || '';
  const t = teacher?.trim() || '';
  if (s && t) {
    return {
      richText: [
        { text: `${s}\n`, font: { bold: true, size: 9.5, color: { argb: 'FF0F172A' } } },
        { text: t, font: { bold: false, size: 8.5, color: { argb: 'FF334155' } } },
      ],
    };
  }
  return s || t || '—';
}

function estimateSlotLines(subject?: string, teacher?: string, charsPerLine = 18): number {
  const s = subject?.trim() || '';
  const t = teacher?.trim() || '';
  const sLines = s ? Math.max(1, Math.ceil(s.length / charsPerLine)) : 0;
  const tLines = t ? Math.max(1, Math.ceil(t.length / (charsPerLine + 2))) : 0;
  return Math.max(1, sLines + tLines);
}

function configurePrintSheet(ws: ExcelJS.Worksheet, fitToHeight: number): void {
  ws.views = [{ showGridLines: false }];
  ws.pageSetup = {
    orientation: 'landscape',
    paperSize: 9, // A4
    fitToPage: true,
    fitToWidth: 1,
    fitToHeight,
    horizontalCentered: true,
    margins: {
      left: 0.25,
      right: 0.25,
      top: 0.35,
      bottom: 0.35,
      header: 0.2,
      footer: 0.2,
    },
  };
}

export async function downloadColorCodedTimetableExcel(
  payload: ExportTimetablePayload,
  fileName = 'Timetable_Color_Coded.xlsx'
): Promise<void> {
  const wb = new ExcelJS.Workbook();
  const teacherColors = createTeacherColorMap(payload);
  const genDate = payload.generatedDate || new Date().toLocaleDateString();
  const acadYear = payload.academicYear || '';

  const periodCols = payload.periods.map((p) =>
    p.timeRange ? `${p.label}\n(${p.timeRange})` : p.label
  );

  // Compute compact width for the Cls column based on class names
  const maxClassLen = payload.classes.reduce(
    (max, cls) => Math.max(max, (cls.className || '').trim().length),
    3
  );
  const clsColWidth = Math.min(11, Math.max(7, maxClassLen + 3));

  // 1. CLASS-WISE SHEETS
  const usedNames = new Set<string>();
  const uniqueSheet = (base: string) => {
    let name = sanitizeSheetName(base);
    let i = 2;
    while (usedNames.has(name)) {
      const suffix = ` (${i++})`;
      name = sanitizeSheetName(`${base.slice(0, 31 - suffix.length)}${suffix}`);
    }
    usedNames.add(name);
    return name;
  };

  for (const cls of payload.classes) {
    const ws = wb.addWorksheet(uniqueSheet(cls.className));
    configurePrintSheet(ws, 1);

    const lastCol = Math.max(2, periodCols.length + 1);
    ws.mergeCells(1, 1, 1, lastCol);
    const titleCell = ws.getCell(1, 1);
    titleCell.value = `${cls.className} — Class Timetable`;
    titleCell.font = { bold: true, size: 14, color: { argb: 'FF0F172A' } };
    titleCell.alignment = { vertical: 'middle', horizontal: 'left' };
    ws.getRow(1).height = 26;

    const metaRow = ws.addRow([
      `Class Teacher: ${cls.classTeacher || '—'}`,
      `Academic Year: ${cls.academicYear || acadYear || '—'}`,
      `Generated: ${genDate}`,
    ]);
    metaRow.font = { size: 9.5, italic: true, color: { argb: 'FF475569' } };
    metaRow.height = 18;

    const spacer = ws.addRow([]);
    spacer.height = 6;

    const headerRow = ws.addRow(['Day', ...periodCols]);
    const headerRowIdx = headerRow.number;
    headerRow.height = 38;
    headerRow.eachCell((cell) => styleHeaderCell(cell));

    let lastDataRowIdx = headerRowIdx;
    for (const day of payload.days) {
      const rowValues: ExcelJS.CellValue[] = [day];
      const cellTeachers: Array<string | undefined> = [undefined];
      let maxLines = 2;

      for (const per of payload.periods) {
        if (isBreakPeriod(per)) {
          rowValues.push('');
          cellTeachers.push(undefined);
          continue;
        }
        const slot = cls.grid?.[day]?.[per.id];
        if (slot && (slot.subject || slot.teacher)) {
          rowValues.push(buildSlotValue(slot.subject, slot.teacher));
          cellTeachers.push(slot.teacher?.trim());
          maxLines = Math.max(maxLines, estimateSlotLines(slot.subject, slot.teacher, 18));
        } else {
          rowValues.push('—');
          cellTeachers.push(undefined);
        }
      }

      const r = ws.addRow(rowValues);
      lastDataRowIdx = r.number;
      r.height = Math.max(36, maxLines * 13 + 10);

      r.eachCell((cell, colNumber) => {
        applyThinBorder(cell);
        if (colNumber === 1) {
          cell.font = { bold: true, size: 10, color: { argb: 'FF0F172A' } };
          cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF1F5F9' } };
          cell.alignment = { vertical: 'middle', horizontal: 'center' };
        } else {
          const tName = cellTeachers[colNumber - 1];
          const fillArgb = tName && teacherColors[tName] ? teacherColors[tName] : 'FFFFFFFF';
          cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: fillArgb } };
          cell.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true };
          if (!tName) {
            cell.font = { size: 9, color: { argb: 'FF94A3B8' } };
          }
        }
      });
    }

    mergeVerticalBreakColumns(ws, payload.periods, headerRowIdx, lastDataRowIdx, 2);

    ws.columns.forEach((col, idx) => {
      if (idx === 0) {
        col.width = 12;
      } else {
        const per = payload.periods[idx - 1];
        col.width = per && isBreakPeriod(per) ? 5.5 : 19;
      }
    });
  }

  // 2. DAY-WISE MASTER SHEET
  const dayWs = wb.addWorksheet(uniqueSheet('Day-Wise Master'));
  configurePrintSheet(dayWs, 0);
  let cursorRow = 1;

  for (const day of payload.days) {
    const lastCol = Math.max(2, periodCols.length + 1);
    dayWs.mergeCells(cursorRow, 1, cursorRow, lastCol);
    const dTitle = dayWs.getCell(cursorRow, 1);
    dTitle.value = day;
    dTitle.font = { bold: true, size: 11, color: { argb: 'FF0F172A' } };
    dTitle.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFE2E8F0' } };
    dTitle.alignment = { vertical: 'middle', horizontal: 'left', indent: 1 };
    dTitle.border = {
      top: { style: 'thin', color: { argb: 'FF94A3B8' } },
      left: { style: 'thin', color: { argb: 'FF94A3B8' } },
      bottom: { style: 'thin', color: { argb: 'FF94A3B8' } },
      right: { style: 'thin', color: { argb: 'FF94A3B8' } },
    };
    dayWs.getRow(cursorRow).height = 22;
    cursorRow += 1;

    const hRow = dayWs.getRow(cursorRow);
    const dayHeaderRowIdx = cursorRow;
    hRow.values = ['Cls', ...periodCols];
    hRow.height = 38;
    hRow.eachCell((c) => styleHeaderCell(c, 'FF1E3A8A', 'FFFFFFFF'));
    cursorRow += 1;

    for (const cls of payload.classes) {
      const vals: ExcelJS.CellValue[] = [cls.className];
      const tList: Array<string | undefined> = [undefined];
      let maxLines = 2;

      for (const per of payload.periods) {
        if (isBreakPeriod(per)) {
          vals.push('');
          tList.push(undefined);
          continue;
        }
        const slot = cls.grid?.[day]?.[per.id];
        if (slot && (slot.subject || slot.teacher)) {
          vals.push(buildSlotValue(slot.subject, slot.teacher));
          tList.push(slot.teacher?.trim());
          maxLines = Math.max(maxLines, estimateSlotLines(slot.subject, slot.teacher, 18));
        } else {
          vals.push('—');
          tList.push(undefined);
        }
      }

      const row = dayWs.getRow(cursorRow);
      row.values = vals;
      row.height = Math.max(36, maxLines * 13 + 10);
      row.eachCell((cell, colNumber) => {
        applyThinBorder(cell);
        if (colNumber === 1) {
          cell.font = { bold: true, size: 9.5, color: { argb: 'FF0F172A' } };
          cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF1F5F9' } };
          cell.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true };
        } else {
          const tName = tList[colNumber - 1];
          const fillArgb = tName && teacherColors[tName] ? teacherColors[tName] : 'FFFFFFFF';
          cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: fillArgb } };
          cell.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true };
          if (!tName) {
            cell.font = { size: 9, color: { argb: 'FF94A3B8' } };
          }
        }
      });
      cursorRow += 1;
    }
    mergeVerticalBreakColumns(dayWs, payload.periods, dayHeaderRowIdx, cursorRow - 1, 2);
    dayWs.getRow(cursorRow).height = 10;
    cursorRow += 1;
  }

  dayWs.columns.forEach((col, idx) => {
    if (idx === 0) {
      col.width = clsColWidth;
    } else {
      const per = payload.periods[idx - 1];
      col.width = per && isBreakPeriod(per) ? 5.5 : 19;
    }
  });

  // 3. STAFF-WISE SHEET
  const staffWs = wb.addWorksheet(uniqueSheet('Staff-Wise'));
  configurePrintSheet(staffWs, 0);
  let sRow = 1;

  for (const [teacherName, colorArgb] of Object.entries(teacherColors)) {
    const lastCol = Math.max(3, periodCols.length + 2);
    staffWs.mergeCells(sRow, 1, sRow, lastCol);
    const sTitle = staffWs.getCell(sRow, 1);
    sTitle.value = `Teacher: ${teacherName}`;
    sTitle.font = { bold: true, size: 11.5, color: { argb: 'FF0F172A' } };
    sTitle.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: colorArgb } };
    sTitle.alignment = { vertical: 'middle', horizontal: 'left', indent: 1 };
    sTitle.border = {
      top: { style: 'thin', color: { argb: 'FF94A3B8' } },
      left: { style: 'thin', color: { argb: 'FF94A3B8' } },
      bottom: { style: 'thin', color: { argb: 'FF94A3B8' } },
      right: { style: 'thin', color: { argb: 'FF94A3B8' } },
    };
    staffWs.getRow(sRow).height = 24;
    sRow += 1;

    const sHeader = staffWs.getRow(sRow);
    const staffHeaderRowIdx = sRow;
    sHeader.values = ['Day', ...periodCols, 'Total'];
    sHeader.height = 38;
    sHeader.eachCell((c) => styleHeaderCell(c, 'FF0F172A', 'FFFFFFFF'));
    sRow += 1;

    let weeklyTotal = 0;

    for (const day of payload.days) {
      let dayCount = 0;
      let maxLines = 1;
      const rowCells: Array<string | number> = [day];

      for (const per of payload.periods) {
        if (isBreakPeriod(per)) {
          rowCells.push('');
          continue;
        }
        const matches: string[] = [];
        for (const cls of payload.classes) {
          const slot = cls.grid?.[day]?.[per.id];
          if (slot && slot.teacher?.trim() === teacherName) {
            matches.push(`${cls.className} — ${slot.subject || 'Period'}`);
            dayCount += 1;
          }
        }
        if (matches.length > 0) {
          maxLines = Math.max(maxLines, matches.length);
          rowCells.push(matches.join('\n'));
        } else {
          rowCells.push('—');
        }
      }

      weeklyTotal += dayCount;
      rowCells.push(dayCount);

      const r = staffWs.getRow(sRow);
      r.values = rowCells;
      r.height = Math.max(28, maxLines * 14 + 10);
      r.eachCell((cell, colNumber) => {
        applyThinBorder(cell);
        const isPeriodCol = colNumber > 1 && colNumber <= payload.periods.length + 1;
        const per = isPeriodCol ? payload.periods[colNumber - 2] : undefined;
        const hasAssignment = isPeriodCol && !(per && isBreakPeriod(per)) && String(cell.value) !== '—';

        if (colNumber === 1 || colNumber === payload.periods.length + 2) {
          cell.font = { bold: true, size: 9.5, color: { argb: 'FF0F172A' } };
          cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF1F5F9' } };
          cell.alignment = { vertical: 'middle', horizontal: 'center' };
        } else if (hasAssignment) {
          cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: colorArgb } };
          cell.font = { bold: true, size: 9, color: { argb: 'FF0F172A' } };
          cell.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true };
        } else {
          cell.font = { size: 9, color: { argb: 'FF94A3B8' } };
          cell.alignment = { vertical: 'middle', horizontal: 'center' };
        }
      });
      sRow += 1;
    }

    mergeVerticalBreakColumns(staffWs, payload.periods, staffHeaderRowIdx, sRow - 1, 2);

    const totalRow = staffWs.getRow(sRow);
    totalRow.values = ['Weekly Total', ...payload.periods.map(() => ''), weeklyTotal];
    totalRow.height = 22;
    totalRow.eachCell((c, colNumber) => {
      applyThinBorder(c);
      c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF1F5F9' } };
      c.font = { bold: true, size: 9.5, color: { argb: 'FF0F172A' } };
      c.alignment = {
        vertical: 'middle',
        horizontal: colNumber === 1 ? 'center' : 'center',
      };
    });
    staffWs.getRow(sRow + 1).height = 10;
    sRow += 2;
  }

  staffWs.columns.forEach((col, idx) => {
    if (idx === 0) {
      col.width = 13;
    } else if (idx === payload.periods.length + 1) {
      col.width = 8;
    } else {
      const per = payload.periods[idx - 1];
      col.width = per && isBreakPeriod(per) ? 5.5 : 18;
    }
  });

  const buffer = await wb.xlsx.writeBuffer();
  const blob = new Blob([buffer], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName.endsWith('.xlsx') ? fileName : `${fileName}.xlsx`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

export type PdfSectionFilter = 'all' | 'class' | 'day' | 'staff';

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function shortDayLabel(day: string): string {
  const clean = day.trim();
  if (clean.length <= 2) return clean;
  return clean.slice(0, 2).replace(/^(.)(.*)$/, (_, a: string, b: string) => a.toUpperCase() + b.toLowerCase());
}

function collectTeacherNames(payload: ExportTimetablePayload): string[] {
  const names = new Set<string>();
  for (const cls of payload.classes) {
    for (const day of payload.days) {
      for (const per of payload.periods) {
        if (isBreakPeriod(per)) continue;
        const slot = cls.grid?.[day]?.[per.id];
        if (slot?.teacher?.trim()) names.add(slot.teacher.trim());
      }
    }
  }
  return Array.from(names).sort((a, b) => a.localeCompare(b));
}

export function buildTimetablePdfHtml(
  payload: ExportTimetablePayload,
  sectionFilter: PdfSectionFilter = 'all'
): string {
  const genDate = escapeHtml(payload.generatedDate || new Date().toLocaleDateString());
  const rightFooter = escapeHtml(payload.institutionTitle || 'Timetable Generator');

  const buildPeriodHeader = (cornerLabel: string, rowCount: number) => {
    const ths = payload.periods
      .map((p) => {
        if (isBreakPeriod(p)) {
          return `<th class="break-strip" rowspan="${rowCount + 1}"><span>${escapeHtml(formatBreakLabel(p))}</span></th>`;
        }
        const label = p.label.replace(/^P(?=\d+$)/i, '');
        return `<th>
          <div class="per-num">${escapeHtml(label)}</div>
          ${p.timeRange ? `<div class="per-time">${escapeHtml(p.timeRange)}</div>` : ''}
        </th>`;
      })
      .join('');
    return `<tr class="header-row"><th class="corner-cell">${escapeHtml(cornerLabel)}</th>${ths}</tr>`;
  };

  // 1. CLASS-WISE PAGES (matching TIME_TABLE_CLASS model PDF)
  const classPagesHtml = payload.classes
    .map((cls) => {
      const rows = payload.days
        .map((day) => {
          const tds = payload.periods
            .map((per) => {
              if (isBreakPeriod(per)) return '';
              const slot = cls.grid?.[day]?.[per.id];
              if (!slot || (!slot.subject && !slot.teacher)) {
                return `<td class="cell-blank"></td>`;
              }
              return `<td class="class-cell">
                <div class="cell-subj">${escapeHtml(slot.subject || '')}</div>
                <div class="cell-tchr">${escapeHtml(slot.teacher?.trim() || '')}</div>
              </td>`;
            })
            .join('');
          return `<tr><td class="day-cell">${escapeHtml(shortDayLabel(day))}</td>${tds}</tr>`;
        })
        .join('');

      return `
        <section class="page-block">
          <h1 class="sheet-title">${escapeHtml((cls.className || 'Class').toUpperCase())}</h1>
          <div class="above-meta">Class teacher : ${escapeHtml(cls.classTeacher || '—')}</div>
          <table class="tt-table">
            <tbody>
              ${buildPeriodHeader('', payload.days.length)}
              ${rows}
            </tbody>
          </table>
          <div class="sheet-footer">
            <span>Timetable generated: ${genDate}</span>
            <span>${rightFooter}</span>
          </div>
        </section>
      `;
    })
    .join('');

  // 2. DAY-WISE PAGES (one crisp page per working day)
  const dayPagesHtml = payload.days
    .map((day) => {
      const rows = payload.classes
        .map((cls) => {
          const tds = payload.periods
            .map((per) => {
              if (isBreakPeriod(per)) return '';
              const slot = cls.grid?.[day]?.[per.id];
              if (!slot || (!slot.subject && !slot.teacher)) {
                return `<td class="cell-blank"></td>`;
              }
              return `<td class="class-cell">
                <div class="cell-subj cell-subj-compact">${escapeHtml(slot.subject || '')}</div>
                <div class="cell-tchr">${escapeHtml(slot.teacher?.trim() || '')}</div>
              </td>`;
            })
            .join('');
          return `<tr><td class="cls-cell">${escapeHtml(cls.className)}</td>${tds}</tr>`;
        })
        .join('');

      return `
        <section class="page-block">
          <h1 class="sheet-title">${escapeHtml(day.toUpperCase())}</h1>
          <div class="above-meta">&nbsp;</div>
          <table class="tt-table tt-table-day">
            <tbody>
              ${buildPeriodHeader('Cls', payload.classes.length)}
              ${rows}
            </tbody>
          </table>
          <div class="sheet-footer">
            <span>Timetable generated: ${genDate}</span>
            <span>${rightFooter}</span>
          </div>
        </section>
      `;
    })
    .join('');

  // 3. STAFF-WISE PAGES (matching TIME_TABLE_STAFF model PDF)
  const staffPagesHtml = collectTeacherNames(payload)
    .map((teacherName) => {
      const rows = payload.days
        .map((day) => {
          const tds = payload.periods
            .map((per) => {
              if (isBreakPeriod(per)) return '';
              const matches: Array<{ cls: string; subj: string }> = [];
              for (const cls of payload.classes) {
                const slot = cls.grid?.[day]?.[per.id];
                if (slot && slot.teacher?.trim() === teacherName) {
                  matches.push({ cls: cls.className, subj: slot.subject || '' });
                }
              }
              if (matches.length === 0) {
                return `<td class="cell-blank"></td>`;
              }
              if (matches.length === 1) {
                return `<td class="staff-cell">
                  <div class="staff-subj">${escapeHtml(matches[0].subj)}</div>
                  <div class="staff-cls">${escapeHtml(matches[0].cls)}</div>
                </td>`;
              }
              return `<td class="staff-cell staff-multi">
                ${matches
                  .map(
                    (m) =>
                      `<div class="staff-pair"><span class="staff-subj-inline">${escapeHtml(m.subj)}</span> <strong>${escapeHtml(m.cls)}</strong></div>`
                  )
                  .join('')}
              </td>`;
            })
            .join('');
          return `<tr><td class="day-cell">${escapeHtml(shortDayLabel(day))}</td>${tds}</tr>`;
        })
        .join('');

      return `
        <section class="page-block">
          <h1 class="sheet-title">Teacher ${escapeHtml(teacherName.toUpperCase())}</h1>
          <div class="above-meta">&nbsp;</div>
          <table class="tt-table">
            <tbody>
              ${buildPeriodHeader('', payload.days.length)}
              ${rows}
            </tbody>
          </table>
          <div class="sheet-footer">
            <span>Timetable generated: ${genDate}</span>
            <span>${rightFooter}</span>
          </div>
        </section>
      `;
    })
    .join('');

  const bodyHtml =
    sectionFilter === 'class'
      ? classPagesHtml
      : sectionFilter === 'day'
        ? dayPagesHtml
        : sectionFilter === 'staff'
          ? staffPagesHtml
          : `${classPagesHtml}${dayPagesHtml}${staffPagesHtml}`;

  return `<!DOCTYPE html>
<html>
  <head>
    <meta charset="UTF-8" />
    <title>${escapeHtml(payload.institutionTitle || 'Timetable')}</title>
    <style>
      @page { size: A4 landscape; margin: 10mm 10mm 9mm 10mm; }
      * { box-sizing: border-box; }
      body {
        font-family: Arial, "Segoe UI", Helvetica, sans-serif;
        color: #000000;
        background: #ffffff;
        margin: 0;
        padding: 0;
      }
      .page-block {
        page-break-after: always;
        break-after: page;
        display: flex;
        flex-direction: column;
        justify-content: space-between;
        min-height: 186mm;
        padding: 4mm 0 0 0;
      }
      .page-block:last-child {
        page-break-after: auto;
        break-after: auto;
      }
      .sheet-title {
        margin: 0 0 4px 0;
        font-size: 26px;
        font-weight: 500;
        letter-spacing: 0.03em;
        text-align: center;
        color: #000000;
      }
      .above-meta {
        font-size: 11px;
        text-align: right;
        margin: 0 0 3px 0;
        color: #000000;
        min-height: 15px;
      }
      .tt-table {
        width: 100%;
        flex: 1 1 auto;
        border-collapse: collapse;
        table-layout: fixed;
        border: 2px solid #000000;
      }
      .tt-table th,
      .tt-table td {
        border: 1px solid #000000;
        padding: 0;
        text-align: center;
        vertical-align: middle;
        background: #ffffff;
      }
      .corner-cell {
        width: 58px;
        font-size: 12px;
        font-weight: 700;
      }
      .tt-table-day .corner-cell {
        width: 48px;
      }
      .tt-table tr.header-row th {
        height: 46px;
        padding: 4px 2px;
      }
      .per-num {
        font-size: 16px;
        font-weight: 500;
        line-height: 1.15;
      }
      .per-time {
        font-size: 8.5px;
        font-weight: 400;
        margin-top: 2px;
        color: #111111;
      }
      th.break-strip {
        width: 22px;
        background: #ffffff;
        color: #111111;
        padding: 4px 1px;
        font-size: 8px;
        font-weight: 700;
        letter-spacing: 0.04em;
        border-left: 1px solid #000000;
        border-right: 1px solid #000000;
      }
      th.break-strip span {
        display: inline-block;
        writing-mode: vertical-rl;
        white-space: nowrap;
      }
      .day-cell {
        font-size: 24px;
        font-weight: 400;
        width: 58px;
      }
      .cls-cell {
        font-size: 13px;
        font-weight: 700;
        width: 48px;
        padding: 2px;
      }
      .tt-table tbody tr:not(.header-row) {
        height: 76px;
      }
      .tt-table-day tbody tr:not(.header-row) {
        height: 52px;
      }
      .class-cell {
        position: relative;
        vertical-align: middle;
        padding: 4px 4px 16px 4px !important;
      }
      .cell-subj {
        font-size: 17px;
        font-weight: 500;
        line-height: 1.1;
        word-break: break-word;
      }
      .cell-subj-compact {
        font-size: 12.5px;
        font-weight: 600;
      }
      .cell-tchr {
        position: absolute;
        right: 4px;
        bottom: 3px;
        left: 4px;
        text-align: right;
        font-size: 7.5px;
        line-height: 1.1;
        color: #111111;
        word-break: break-word;
      }
      .staff-cell {
        position: relative;
        vertical-align: middle;
        padding: 15px 4px 4px 4px !important;
      }
      .staff-subj {
        position: absolute;
        top: 3px;
        left: 4px;
        right: 4px;
        text-align: left;
        font-size: 8px;
        line-height: 1.1;
        color: #111111;
      }
      .staff-cls {
        font-size: 16px;
        font-weight: 500;
        line-height: 1.1;
        word-break: break-word;
      }
      .staff-multi {
        padding: 3px !important;
      }
      .staff-pair {
        font-size: 9px;
        line-height: 1.25;
      }
      .staff-subj-inline {
        font-size: 8px;
        color: #333333;
      }
      .cell-blank {
        background: #ffffff;
      }
      .sheet-footer {
        display: flex;
        justify-content: space-between;
        font-size: 9.5px;
        color: #000000;
        margin-top: 4px;
      }
      @media screen {
        body {
          background: #e2e8f0;
          padding: 16px;
        }
        .page-block {
          background: #ffffff;
          max-width: 277mm;
          margin: 0 auto 20px auto;
          padding: 10mm 10mm 8mm 10mm;
          box-shadow: 0 4px 16px rgba(15, 23, 42, 0.14);
        }
      }
      @media print {
        body {
          background: #ffffff;
          padding: 0;
        }
        .page-block {
          box-shadow: none;
          margin: 0;
          padding: 0;
        }
      }
    </style>
  </head>
  <body>
    ${bodyHtml}
  </body>
</html>`;
}

export function exportTimetableToPdfView(payload: ExportTimetablePayload): void {
  const win = window.open('', '_blank', 'width=1200,height=800');
  if (!win) return;
  win.document.open();
  win.document.write(buildTimetablePdfHtml(payload, 'all'));
  win.document.close();
  win.onload = () => {
    win.print();
  };
}