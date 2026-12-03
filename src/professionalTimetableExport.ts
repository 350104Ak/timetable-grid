import ExcelJS from 'exceljs';

export interface ExportPeriod {
  id: string;
  label: string; // e.g., "P0", "P1", "P2"...
  timeRange?: string; // e.g., "7:45 AM - 8:30 AM"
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

const PALETTE_ARGB = [
  'FFFECDD3', 'FFFED7AA', 'FFBAE6FD', 'FFE0E7FF', 'FFDBEAFE',
  'FFF3E8FF', 'FFCCFBF1', 'FFFCE7F3', 'FFFFE4E6', 'FFFEF9C3',
  'FFDCFCE7', 'FFFEF3C7', 'FFEDE9FE', 'FFFFEDD5', 'FFE2E8F0',
  'FFFAE8FF', 'FFCFFAFE', 'FFECFCCB', 'FFD1FAE5', 'FFE9D5FF',
  'FFFDE68A', 'FFBFDBFE', 'FFBBF7D0', 'FFFBCFE8',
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
      const hue = Math.round((idx * 137.508) % 360);
      map[name] = hslToArgb(hue, 72, 88);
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

    ws.mergeCells(1, 1, 1, Math.max(2, periodCols.length + 1));
    const titleCell = ws.getCell(1, 1);
    titleCell.value = `${cls.className} — Class Timetable`;
    titleCell.font = { bold: true, size: 14, color: { argb: 'FF0F172A' } };
    titleCell.alignment = { vertical: 'middle', horizontal: 'left' };

    const metaRow = ws.addRow([
      `Class Teacher: ${cls.classTeacher || '—'}`,
      `Academic Year: ${cls.academicYear || acadYear || '—'}`,
      `Generated: ${genDate}`,
    ]);
    metaRow.font = { size: 10, italic: true, color: { argb: 'FF475569' } };

    ws.addRow([]);
    const headerRow = ws.addRow(['Day', ...periodCols]);
    headerRow.height = 28;
    headerRow.eachCell((cell) => styleHeaderCell(cell));

    for (const day of payload.days) {
      const rowValues: string[] = [day];
      const cellTeachers: Array<string | undefined> = [undefined];

      for (const per of payload.periods) {
        const slot = cls.grid?.[day]?.[per.id];
        if (slot && (slot.subject || slot.teacher)) {
          const text = [slot.subject, slot.teacher].filter(Boolean).join('\n');
          rowValues.push(text);
          cellTeachers.push(slot.teacher?.trim());
        } else {
          rowValues.push('—');
          cellTeachers.push(undefined);
        }
      }

      const r = ws.addRow(rowValues);
      r.height = 34;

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
          cell.font = { size: 9, bold: Boolean(tName), color: { argb: 'FF0F172A' } };
          cell.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true };
        }
      });
    }

    ws.columns.forEach((col, idx) => {
      col.width = idx === 0 ? 12 : 18;
    });
  }

  // 2. DAY-WISE MASTER SHEET
  const dayWs = wb.addWorksheet(uniqueSheet('Day-Wise Master'));
  let cursorRow = 1;

  for (const day of payload.days) {
    dayWs.mergeCells(cursorRow, 1, cursorRow, Math.max(2, periodCols.length + 1));
    const dTitle = dayWs.getCell(cursorRow, 1);
    dTitle.value = `Day: ${day} (${acadYear || 'Timetable'})`;
    dTitle.font = { bold: true, size: 12, color: { argb: 'FF1E293B' } };
    cursorRow += 1;

    const hRow = dayWs.getRow(cursorRow);
    hRow.values = ['Class', ...periodCols];
    hRow.height = 26;
    hRow.eachCell((c) => styleHeaderCell(c, 'FF1E3A8A', 'FFFFFFFF'));
    cursorRow += 1;

    for (const cls of payload.classes) {
      const vals: string[] = [cls.className];
      const tList: Array<string | undefined> = [undefined];

      for (const per of payload.periods) {
        const slot = cls.grid?.[day]?.[per.id];
        if (slot && (slot.subject || slot.teacher)) {
          vals.push([slot.subject, slot.teacher].filter(Boolean).join(' / '));
          tList.push(slot.teacher?.trim());
        } else {
          vals.push('—');
          tList.push(undefined);
        }
      }

      const row = dayWs.getRow(cursorRow);
      row.values = vals;
      row.height = 28;
      row.eachCell((cell, colNumber) => {
        applyThinBorder(cell);
        if (colNumber === 1) {
          cell.font = { bold: true, size: 9, color: { argb: 'FF0F172A' } };
          cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF8FAFC' } };
          cell.alignment = { vertical: 'middle', horizontal: 'left', wrapText: true };
        } else {
          const tName = tList[colNumber - 1];
          const fillArgb = tName && teacherColors[tName] ? teacherColors[tName] : 'FFFFFFFF';
          cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: fillArgb } };
          cell.font = { size: 9, color: { argb: 'FF0F172A' } };
          cell.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true };
        }
      });
      cursorRow += 1;
    }
    cursorRow += 1;
  }

  dayWs.columns.forEach((col, idx) => {
    col.width = idx === 0 ? 24 : 18;
  });

  // 3. STAFF-WISE SHEET
  const staffWs = wb.addWorksheet(uniqueSheet('Staff-Wise'));
  let sRow = 1;

  for (const [teacherName, colorArgb] of Object.entries(teacherColors)) {
    staffWs.mergeCells(sRow, 1, sRow, Math.max(3, periodCols.length + 2));
    const sTitle = staffWs.getCell(sRow, 1);
    sTitle.value = `Teacher: ${teacherName}`;
    sTitle.font = { bold: true, size: 12, color: { argb: 'FF0F172A' } };
    sTitle.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: colorArgb } };
    sRow += 1;

    const sHeader = staffWs.getRow(sRow);
    sHeader.values = ['Day', ...periodCols, 'Total'];
    sHeader.height = 26;
    sHeader.eachCell((c) => styleHeaderCell(c, 'FF0F172A', 'FFFFFFFF'));
    sRow += 1;

    let weeklyTotal = 0;

    for (const day of payload.days) {
      let dayCount = 0;
      const rowCells: Array<string | number> = [day];

      for (const per of payload.periods) {
        const matches: string[] = [];
        for (const cls of payload.classes) {
          const slot = cls.grid?.[day]?.[per.id];
          if (slot && slot.teacher?.trim() === teacherName) {
            matches.push(`${cls.className} — ${slot.subject || 'Period'}`);
            dayCount += 1;
          }
        }
        rowCells.push(matches.length > 0 ? matches.join('\n') : '—');
      }

      weeklyTotal += dayCount;
      rowCells.push(dayCount);

      const r = staffWs.getRow(sRow);
      r.values = rowCells;
      r.height = 30;
      r.eachCell((cell, colNumber) => {
        applyThinBorder(cell);
        const isPeriodCol = colNumber > 1 && colNumber <= payload.periods.length + 1;
        const hasAssignment = isPeriodCol && String(cell.value) !== '—';

        if (colNumber === 1 || colNumber === payload.periods.length + 2) {
          cell.font = { bold: true, size: 10, color: { argb: 'FF0F172A' } };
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

    const totalRow = staffWs.getRow(sRow);
    totalRow.values = ['Weekly Total', ...payload.periods.map(() => ''), weeklyTotal];
    totalRow.font = { bold: true, size: 10 };
    totalRow.eachCell((c) => {
      applyThinBorder(c);
      c.alignment = { vertical: 'middle', horizontal: 'center' };
    });
    sRow += 2;
  }

  staffWs.columns.forEach((col, idx) => {
    col.width = idx === 0 ? 14 : 18;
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

export function exportTimetableToPdfView(payload: ExportTimetablePayload): void {
  const win = window.open('', '_blank', 'width=1200,height=800');
  if (!win) return;

  const teacherColors = createTeacherColorMap(payload);
  const toCssHex = (argb: string) => `#${argb.slice(2)}`;
  const genDate = payload.generatedDate || new Date().toLocaleDateString();

  const periodThs = payload.periods
    .map(
      (p) =>
        `<th>${p.label}${p.timeRange ? `<div class="sub-time">${p.timeRange}</div>` : ''}</th>`
    )
    .join('');

  const classSectionsHtml = payload.classes
    .map((cls) => {
      const bodyRows = payload.days
        .map((day) => {
          const tds = payload.periods
            .map((per) => {
              const slot = cls.grid?.[day]?.[per.id];
              if (!slot || (!slot.subject && !slot.teacher)) {
                return `<td class="empty">—</td>`;
              }
              const tName = slot.teacher?.trim() || '';
              const bg = tName && teacherColors[tName] ? toCssHex(teacherColors[tName]) : '#ffffff';
              return `<td style="background:${bg}">
                <div class="subj">${slot.subject || ''}</div>
                <div class="tchr">${tName}</div>
              </td>`;
            })
            .join('');
          return `<tr><td class="day-cell">${day}</td>${tds}</tr>`;
        })
        .join('');

      return `
        <section class="page-block">
          <div class="doc-header">
            <div>
              <h2>${cls.className}</h2>
              <div class="meta">Class Teacher: <strong>${cls.classTeacher || '—'}</strong> · Academic Year: <strong>${cls.academicYear || payload.academicYear || '—'}</strong></div>
            </div>
            <div class="meta">Generated: ${genDate}</div>
          </div>
          <table>
            <thead>
              <tr><th>Day</th>${periodThs}</tr>
            </thead>
            <tbody>${bodyRows}</tbody>
          </table>
        </section>
      `;
    })
    .join('');

  win.document.write(`
    <!DOCTYPE html>
    <html>
      <head>
        <title>${payload.institutionTitle || 'Timetable'}</title>
        <style>
          @page { size: A4 landscape; margin: 12mm; }
          body { font-family: "Segoe UI", Arial, sans-serif; color: #0f172a; margin: 0; }
          .page-block { page-break-after: always; }
          .page-block:last-child { page-break-after: auto; }
          .doc-header { display: flex; justify-content: space-between; align-items: flex-end; border-bottom: 2px solid #0f172a; padding-bottom: 8px; margin-bottom: 12px; }
          h2 { margin: 0; font-size: 18px; }
          .meta { font-size: 11px; color: #475569; margin-top: 3px; }
          table { width: 100%; border-collapse: collapse; table-layout: fixed; }
          th, td { border: 1px solid #cbd5e1; padding: 6px 4px; text-align: center; vertical-align: middle; }
          th { background: #0f172a; color: #fff; font-size: 10px; }
          .sub-time { font-size: 8px; font-weight: 400; color: #e2e8f0; margin-top: 2px; }
          .day-cell { background: #f1f5f9; font-weight: 700; font-size: 11px; width: 52px; }
          .subj { font-weight: 700; font-size: 10px; }
          .tchr { font-size: 8px; color: #334155; margin-top: 2px; }
          .empty { color: #94a3b8; font-size: 10px; }
        </style>
      </head>
      <body>
        ${classSectionsHtml}
        <script>window.onload = function () { window.print(); };</script>
      </body>
    </html>
  `);
  win.document.close();
}