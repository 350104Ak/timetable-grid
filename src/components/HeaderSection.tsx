import React from 'react';

interface HeaderSectionProps {
  isRunning: boolean;
  confirmResetOpen: boolean;
  onGenerate: () => void;
  onCancel: () => void;
  onOpenReset: () => void;
  onConfirmReset: () => void;
  onCancelReset: () => void;
}

export default function HeaderSection({
  isRunning,
  confirmResetOpen,
  onGenerate,
  onCancel,
  onOpenReset,
  onConfirmReset,
  onCancelReset,
}: HeaderSectionProps): React.ReactElement {
  return (
    <>
      <header className="generator-section">
        <div
          className="section-header-bar"
          style={{ borderBottom: 'none', marginBottom: 0, paddingBottom: 0 }}
        >
          <div>
            <h1 style={{ margin: 0, fontSize: 24, fontWeight: 800 }}>Timetable Generator</h1>
          </div>
          <div className="tab-row">
            {isRunning ? (
              <button type="button" onClick={onCancel} className="btn-remove-item">
                Stop
              </button>
            ) : (
              <button type="button" onClick={onGenerate} className="btn-generate">
                Generate
              </button>
            )}
            <button type="button" onClick={onOpenReset} className="btn-tab">
              Reset
            </button>
          </div>
        </div>
      </header>

      {confirmResetOpen && (
        <div className="confirm-reset-box" role="alertdialog" aria-label="Confirm Reset">
          <span>
            Are you sure you want to clear all entered details? This action cannot be undone.
          </span>
          <div className="tab-row">
            <button type="button" onClick={onConfirmReset} className="btn-mode active-remove">
              Confirm Reset
            </button>
            <button type="button" onClick={onCancelReset} className="btn-tab">
              Cancel
            </button>
          </div>
        </div>
      )}
    </>
  );
}