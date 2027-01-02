import React, { useMemo, useRef, useState } from 'react';
import {
  buildTimetablePdfHtml,
  createTeacherColorMap,
  downloadColorCodedTimetableExcel,
  formatBreakLabel,
  isBreakPeriod,
} from '../professionalTimetableExport';
import type {
  ExportTimetablePayload,
  PdfSectionFilter,
} from '../professionalTimetableExport';

interface PreviewModalProps {
  payload: ExportTimetablePayload;
  onClose: () => void;
}

const backdropStyle: React.CSSProperties = {
  position: 'fixed',
  inset: 0,
  zIndex: 1000,
  background: 'rgba(15, 23, 42, 0.65)',
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  padding: 16,
};

const dialogStyle: React.CSSProperties = {
  width: '96vw',
  maxWidth: 1360,
  height: '92vh',
  background: '#ffffff',
  borderRadius: 12,
  boxShadow: '0 24px 48px rgba(15, 23, 42, 0.3)',
  display: 'flex',
  flexDirection: 'column',
  overflow: 'hidden',
};

const toolbarStyle: React.CSSProperties = {
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: 10,
  padding: '12px 16px',
  borderBottom: '1px solid #e2e8f0',
  background: '#f8fafc',
};

const tabBtnStyle = (active: boolean): React.CSSProperties => ({
  padding: '6px 12px',
  fontSize: 12.5,
  fontWeight: active ? 700 : 500,
  borderRadius: 6,
  border: `1px solid ${active ? '#1e3a8a' : '#cbd5e1'}`,
  background: active ? '#1e3a8a' : '#ffffff',
  color: active ? '#ffffff' : '#0f172a',
  cursor: 'pointer',
  whiteSpace: 'nowrap',
});

const downloadBtnStyle: React.CSSProperties = {
  padding: '7px 14px',
  fontSize: 13,
  fontWeight: 700,
  borderRadius: 6,
  border: 'none',
  background: '#0f766e',
  color: '#ffffff',
  cursor: 'pointer',
};

const closeBtnStyle: React.CSSProperties = {
  padding: '7px 14px',
  fontSize: 13,
  fontWeight: 600,
  borderRadius: 6,
  border: '1px solid #cbd5e1',
  background: '#ffffff',
  color: '#0f172a',
  cursor: 'pointer',
};

export const PdfPreviewModal: React.FC<PreviewModalProps> = ({ payload, onClose }) => {
  const [section, setSection] = useState<PdfSectionFilter>('all');
  const iframeRef = useRef<HTMLIFrameElement | null>(null);

  const html = useMemo(() => buildTimetablePdfHtml(payload, section), [payload, section]);

  const handlePrintOrDownload = () => {
    const win = iframeRef.current?.contentWindow;
    if (win) {
      win.focus();
      win.print();
    }
  };

  return (
    <div style={backdropStyle} role="dialog" aria-modal="true" aria-label="PDF Preview">
      <div style={dialogStyle}>
        <div style={toolbarStyle}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
            <strong style={{ fontSize: 15, color: '#0f172a' }}>PDF Preview</strong>
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
              {(
                [
                  ['all', 'All Pages'],
                  ['class', 'Class-Wise'],
                  ['day', 'Day-Wise'],
                  ['staff', 'Staff-Wise'],
                ] as const
              ).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => setSection(key)}
                  style={tabBtnStyle(section === key)}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>
          <div style={{ display: 'flex', gap: 8 }}>
            <button type="button" onClick={handlePrintOrDownload} style={downloadBtnStyle}>
              Download / Print PDF
            </button>
            <button type="button" onClick={onClose} style={closeBtnStyle}>
              Close
            </button>
          </div>
        </div>
        <iframe
          ref={iframeRef}
          title="Timetable PDF Preview"
          srcDoc={html}
          style={{ flex: 1, width: '100%', border: 'none', background: '#e2e8f0' }}
        />
      </div>
    </div>
  );
};

export const ExcelPreviewModal: React.FC<PreviewModalProps> = ({ payload, onClose }) => {
  const [activeSheet, setActiveSheet] = useState<string>('DAY_WISE');
  const [downloading, setDownloading] = useState(false);

  const teacherColors = useMemo(() => createTeacherColorMap(payload), [payload]);
  const toCssHex = (argb?: string) => (argb ? `#${argb.slice(2)}` : '#ffffff');

  const handleDownload = async () => {
    setDownloading(true);
    try {
      await downloadColorCodedTimetableExcel(payload, 'Timetable_Color_Coded.xlsx');
    } finally {
      setDownloading(false);
    }
  };

  const renderBreakCell = (per: ExportTimetablePayload['periods'][number], rowSpan: number) => (
    <th
      key={`brk_${per.id}`}
      rowSpan={rowSpan}
      style={{
        width: 28,
        minWidth: 28,
        background: '#ffffff',
        color: '#334155',
        border: '1px solid #94a3b8',
        padding: '4px 2px',
        fontSize: 9,
        fontWeight: 700,
        letterSpacing: '0.04em',
        verticalAlign: 'middle',
        textAlign: 'center',
      }}
    >
      <span style={{ display: 'inline-block', writingMode: 'vertical-rl', whiteSpace: 'nowrap' }}>
        {formatBreakLabel(per)}
      </span>
    </th>
  );

  const selectedClass = payload.classes.find((c) => c.classId === activeSheet);

  return (
    <div style={backdropStyle} role="dialog" aria-modal="true" aria-label="Excel Preview">
      <div style={dialogStyle}>
        <div style={toolbarStyle}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
            <strong style={{ fontSize: 15, color: '#0f172a' }}>Excel Preview</strong>
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
              <button
                type="button"
                onClick={() => setActiveSheet('DAY_WISE')}
                style={tabBtnStyle(activeSheet === 'DAY_WISE')}
              >
                Day-Wise Master
              </button>
              <button
                type="button"
                onClick={() => setActiveSheet('STAFF_WISE')}
                style={tabBtnStyle(activeSheet === 'STAFF_WISE')}
              >
                Staff-Wise
              </button>
              {payload.classes.map((cls) => (
                <button
                  key={cls.classId}
                  type="button"
                  onClick={() => setActiveSheet(cls.classId)}
                  style={tabBtnStyle(activeSheet === cls.classId)}
                >
                  {cls.className}
                </button>
              ))}
            </div>
          </div>
          <div style={{ display: 'flex', gap: 8 }}>
            <button
              type="button"
              onClick={handleDownload}
              disabled={downloading}
              style={downloadBtnStyle}
            >
              {downloading ? 'Preparing…' : 'Download Excel (.xlsx)'}
            </button>
            <button type="button" onClick={onClose} style={closeBtnStyle}>
              Close
            </button>
          </div>
        </div>

        <div style={{ flex: 1, overflow: 'auto', padding: 16, background: '#f8fafc' }}>
          {activeSheet === 'DAY_WISE' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>
              {payload.days.map((day) => (
                <div key={day} style={{ overflowX: 'auto' }}>
                  <div
                    style={{
                      background: '#e2e8f0',
                      color: '#0f172a',
                      fontWeight: 700,
                      fontSize: 13,
                      padding: '6px 10px',
                      border: '1px solid #94a3b8',
                      borderBottom: 'none',
                    }}
                  >
                    {day}
                  </div>
                  <table
                    style={{
                      width: '100%',
                      borderCollapse: 'collapse',
                      tableLayout: 'auto',
                      background: '#ffffff',
                    }}
                  >
                    <thead>
                      <tr>
                        <th
                          style={{
                            background: '#1e3a8a',
                            color: '#ffffff',
                            border: '1px solid #cbd5e1',
                            padding: '6px 4px',
                            fontSize: 11,
                            width: 56,
                          }}
                        >
                          Cls
                        </th>
                        {payload.periods.map((per) =>
                          isBreakPeriod(per) ? (
                            renderBreakCell(per, payload.classes.length + 1)
                          ) : (
                            <th
                              key={per.id}
                              style={{
                                background: '#1e3a8a',
                                color: '#ffffff',
                                border: '1px solid #cbd5e1',
                                padding: '6px 4px',
                                fontSize: 10.5,
                                minWidth: 108,
                              }}
                            >
                              <div>{per.label}</div>
                              {per.timeRange && (
                                <div style={{ fontSize: 9, fontWeight: 400, marginTop: 2 }}>
                                  ({per.timeRange})
                                </div>
                              )}
                            </th>
                          )
                        )}
                      </tr>
                    </thead>
                    <tbody>
                      {payload.classes.map((cls) => (
                        <tr key={cls.classId}>
                          <td
                            style={{
                              background: '#f1f5f9',
                              color: '#0f172a',
                              fontWeight: 700,
                              fontSize: 11,
                              textAlign: 'center',
                              border: '1px solid #cbd5e1',
                              padding: '6px 4px',
                            }}
                          >
                            {cls.className}
                          </td>
                          {payload.periods.map((per) => {
                            if (isBreakPeriod(per)) return null;
                            const slot = cls.grid?.[day]?.[per.id];
                            if (!slot || (!slot.subject && !slot.teacher)) {
                              return (
                                <td
                                  key={per.id}
                                  style={{
                                    border: '1px solid #cbd5e1',
                                    textAlign: 'center',
                                    color: '#94a3b8',
                                    fontSize: 11,
                                    padding: '6px 4px',
                                  }}
                                >
                                  —
                                </td>
                              );
                            }
                            const tName = slot.teacher?.trim() || '';
                            const bg = tName ? toCssHex(teacherColors[tName]) : '#ffffff';
                            return (
                              <td
                                key={per.id}
                                style={{
                                  background: bg,
                                  border: '1px solid #cbd5e1',
                                  textAlign: 'center',
                                  verticalAlign: 'middle',
                                  padding: '6px 4px',
                                  color: '#0f172a',
                                }}
                              >
                                <div style={{ fontWeight: 700, fontSize: 11 }}>{slot.subject}</div>
                                <div style={{ fontSize: 9.5, color: '#334155', marginTop: 2 }}>
                                  {tName}
                                </div>
                              </td>
                            );
                          })}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ))}
            </div>
          )}

          {activeSheet === 'STAFF_WISE' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>
              {Object.entries(teacherColors).map(([teacherName, colorArgb]) => {
                const bg = toCssHex(colorArgb);
                let weeklyTotal = 0;
                return (
                  <div key={teacherName} style={{ overflowX: 'auto' }}>
                    <div
                      style={{
                        background: bg,
                        color: '#0f172a',
                        fontWeight: 700,
                        fontSize: 13,
                        padding: '6px 10px',
                        border: '1px solid #94a3b8',
                        borderBottom: 'none',
                      }}
                    >
                      Teacher: {teacherName}
                    </div>
                    <table
                      style={{
                        width: '100%',
                        borderCollapse: 'collapse',
                        background: '#ffffff',
                      }}
                    >
                      <thead>
                        <tr>
                          <th
                            style={{
                              background: '#0f172a',
                              color: '#ffffff',
                              border: '1px solid #cbd5e1',
                              padding: '6px 4px',
                              fontSize: 11,
                              width: 96,
                            }}
                          >
                            Day
                          </th>
                          {payload.periods.map((per) =>
                            isBreakPeriod(per) ? (
                              renderBreakCell(per, payload.days.length + 1)
                            ) : (
                              <th
                                key={per.id}
                                style={{
                                  background: '#0f172a',
                                  color: '#ffffff',
                                  border: '1px solid #cbd5e1',
                                  padding: '6px 4px',
                                  fontSize: 10.5,
                                  minWidth: 100,
                                }}
                              >
                                <div>{per.label}</div>
                                {per.timeRange && (
                                  <div style={{ fontSize: 9, fontWeight: 400, marginTop: 2 }}>
                                    ({per.timeRange})
                                  </div>
                                )}
                              </th>
                            )
                          )}
                          <th
                            style={{
                              background: '#0f172a',
                              color: '#ffffff',
                              border: '1px solid #cbd5e1',
                              padding: '6px 4px',
                              fontSize: 11,
                              width: 60,
                            }}
                          >
                            Total
                          </th>
                        </tr>
                      </thead>
                      <tbody>
                        {payload.days.map((day) => {
                          let dayCount = 0;
                          const cells = payload.periods.map((per) => {
                            if (isBreakPeriod(per)) return null;
                            const matches: string[] = [];
                            for (const cls of payload.classes) {
                              const slot = cls.grid?.[day]?.[per.id];
                              if (slot && slot.teacher?.trim() === teacherName) {
                                matches.push(`${cls.className} — ${slot.subject || 'Period'}`);
                                dayCount += 1;
                              }
                            }
                            return (
                              <td
                                key={per.id}
                                style={{
                                  background: matches.length > 0 ? bg : '#ffffff',
                                  border: '1px solid #cbd5e1',
                                  textAlign: 'center',
                                  verticalAlign: 'middle',
                                  padding: '6px 4px',
                                  fontSize: 10.5,
                                  fontWeight: matches.length > 0 ? 700 : 400,
                                  color: matches.length > 0 ? '#0f172a' : '#94a3b8',
                                }}
                              >
                                {matches.length > 0
                                  ? matches.map((m, idx) => <div key={idx}>{m}</div>)
                                  : '—'}
                              </td>
                            );
                          });
                          weeklyTotal += dayCount;
                          return (
                            <tr key={day}>
                              <td
                                style={{
                                  background: '#f1f5f9',
                                  fontWeight: 700,
                                  fontSize: 11,
                                  textAlign: 'center',
                                  border: '1px solid #cbd5e1',
                                  padding: '6px 4px',
                                }}
                              >
                                {day}
                              </td>
                              {cells}
                              <td
                                style={{
                                  background: '#f1f5f9',
                                  fontWeight: 700,
                                  fontSize: 11,
                                  textAlign: 'center',
                                  border: '1px solid #cbd5e1',
                                  padding: '6px 4px',
                                }}
                              >
                                {dayCount}
                              </td>
                            </tr>
                          );
                        })}
                        <tr>
                          <td
                            colSpan={payload.periods.length + 1}
                            style={{
                              background: '#f1f5f9',
                              fontWeight: 700,
                              fontSize: 11,
                              textAlign: 'left',
                              border: '1px solid #cbd5e1',
                              padding: '6px 10px',
                            }}
                          >
                            Weekly Total
                          </td>
                          <td
                            style={{
                              background: '#f1f5f9',
                              fontWeight: 700,
                              fontSize: 11,
                              textAlign: 'center',
                              border: '1px solid #cbd5e1',
                              padding: '6px 4px',
                            }}
                          >
                            {weeklyTotal}
                          </td>
                        </tr>
                      </tbody>
                    </table>
                  </div>
                );
              })}
            </div>
          )}

          {selectedClass && (
            <div style={{ overflowX: 'auto' }}>
              <div style={{ marginBottom: 8 }}>
                <div style={{ fontSize: 18, fontWeight: 800, color: '#0f172a' }}>
                  {selectedClass.className} — Class Timetable
                </div>
                <div style={{ fontSize: 12, color: '#475569' }}>
                  Class Teacher: {selectedClass.classTeacher || '—'} · Academic Year:{' '}
                  {selectedClass.academicYear || payload.academicYear || '—'}
                </div>
              </div>
              <table
                style={{
                  width: '100%',
                  borderCollapse: 'collapse',
                  background: '#ffffff',
                }}
              >
                <thead>
                  <tr>
                    <th
                      style={{
                        background: '#0f172a',
                        color: '#ffffff',
                        border: '1px solid #cbd5e1',
                        padding: '6px 4px',
                        fontSize: 11,
                        width: 96,
                      }}
                    >
                      Day
                    </th>
                    {payload.periods.map((per) =>
                      isBreakPeriod(per) ? (
                        renderBreakCell(per, payload.days.length + 1)
                      ) : (
                        <th
                          key={per.id}
                          style={{
                            background: '#0f172a',
                            color: '#ffffff',
                            border: '1px solid #cbd5e1',
                            padding: '6px 4px',
                            fontSize: 10.5,
                            minWidth: 108,
                          }}
                        >
                          <div>{per.label}</div>
                          {per.timeRange && (
                            <div style={{ fontSize: 9, fontWeight: 400, marginTop: 2 }}>
                              ({per.timeRange})
                            </div>
                          )}
                        </th>
                      )
                    )}
                  </tr>
                </thead>
                <tbody>
                  {payload.days.map((day) => (
                    <tr key={day}>
                      <td
                        style={{
                          background: '#f1f5f9',
                          fontWeight: 700,
                          fontSize: 11,
                          textAlign: 'center',
                          border: '1px solid #cbd5e1',
                          padding: '6px 4px',
                        }}
                      >
                        {day}
                      </td>
                      {payload.periods.map((per) => {
                        if (isBreakPeriod(per)) return null;
                        const slot = selectedClass.grid?.[day]?.[per.id];
                        if (!slot || (!slot.subject && !slot.teacher)) {
                          return (
                            <td
                              key={per.id}
                              style={{
                                border: '1px solid #cbd5e1',
                                textAlign: 'center',
                                color: '#94a3b8',
                                fontSize: 11,
                                padding: '6px 4px',
                              }}
                            >
                              —
                            </td>
                          );
                        }
                        const tName = slot.teacher?.trim() || '';
                        const bg = tName ? toCssHex(teacherColors[tName]) : '#ffffff';
                        return (
                          <td
                            key={per.id}
                            style={{
                              background: bg,
                              border: '1px solid #cbd5e1',
                              textAlign: 'center',
                              verticalAlign: 'middle',
                              padding: '6px 4px',
                              color: '#0f172a',
                            }}
                          >
                            <div style={{ fontWeight: 700, fontSize: 11 }}>{slot.subject}</div>
                            <div style={{ fontSize: 9.5, color: '#334155', marginTop: 2 }}>
                              {tName}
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
        </div>
      </div>
    </div>
  );
};
