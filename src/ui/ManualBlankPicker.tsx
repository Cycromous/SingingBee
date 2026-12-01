import React, { useMemo } from 'react';
import {
  MANUAL_OFFSET_OPTIONS,
  ManualOffsetMs,
  ManualPlanIssue,
  isManualEligibleLine,
} from '../game/planner';
import { LyricLine } from '../songs/types';
import { formatSignedOffsetMs, formatTimestampMillis } from './formatTime';

export interface ManualBlankPickerProps {
  lines: ReadonlyArray<LyricLine>;
  selectedOffsets: Readonly<Record<number, ManualOffsetMs>>;
  issues: ReadonlyArray<ManualPlanIssue>;
  onToggleLine: (lineIndex: number) => void;
  onChangeOffset: (lineIndex: number, offsetMs: ManualOffsetMs) => void;
}

export const ManualBlankPicker: React.FC<ManualBlankPickerProps> = ({
  lines,
  selectedOffsets,
  issues,
  onToggleLine,
  onChangeOffset,
}) => {
  const eligibleIndices = useMemo(() => {
    const result: number[] = [];
    for (let i = 0; i < lines.length; i += 1) {
      if (isManualEligibleLine(lines[i])) {
        result.push(i);
      }
    }
    return result;
  }, [lines]);

  const issuesByLine = useMemo(() => {
    const map = new Map<number, ManualPlanIssue[]>();
    for (const issue of issues) {
      if (issue.lineIndex === null) continue;
      const list = map.get(issue.lineIndex) ?? [];
      list.push(issue);
      map.set(issue.lineIndex, list);
    }
    return map;
  }, [issues]);

  const generalIssues = useMemo(
    () => issues.filter((issue) => issue.lineIndex === null),
    [issues],
  );

  const selectedCount = Object.keys(selectedOffsets).length;

  return (
    <div className="manual-picker" data-testid="manual-blank-picker">
      <div className="manual-picker-header">
        <p className="manual-picker-hint">
          Host prep: choose exact lines to blank and calibrate each stop (−100 / 0 / +100 ms).
          Lyrics hide automatically when you press Start.
        </p>
        <span className="manual-picker-count" data-testid="manual-selected-count">
          {selectedCount} {selectedCount === 1 ? 'line' : 'lines'} selected
        </span>
      </div>

      <div
        className="manual-picker-list"
        role="group"
        aria-label="Pick lyric lines to blank"
      >
        {eligibleIndices.map((lineIndex) => {
          const line = lines[lineIndex];
          const isSelected = Object.prototype.hasOwnProperty.call(selectedOffsets, lineIndex);
          const offsetMs: ManualOffsetMs = isSelected ? selectedOffsets[lineIndex] : 0;
          const effectiveStopMs = line.startMs + offsetMs;
          const rowIssues = issuesByLine.get(lineIndex) ?? [];
          const hasError = rowIssues.length > 0;
          const checkboxId = `manual-pick-line-${lineIndex}`;

          return (
            <div
              key={lineIndex}
              className={`manual-picker-row${isSelected ? ' manual-picker-row-selected' : ''}${hasError ? ' manual-picker-row-error' : ''}`}
              data-testid={`manual-picker-row-${lineIndex}`}
            >
              <div className="manual-picker-row-main">
                <label className="manual-picker-checkbox-label" htmlFor={checkboxId}>
                  <input
                    id={checkboxId}
                    type="checkbox"
                    checked={isSelected}
                    onChange={() => onToggleLine(lineIndex)}
                    onKeyDown={(e) => {
                      if (!isSelected) return;
                      if (e.key === '-' || e.key === 'ArrowLeft') {
                        e.preventDefault();
                        const nextOffset: ManualOffsetMs = offsetMs === 100 ? 0 : -100;
                        onChangeOffset(lineIndex, nextOffset);
                      } else if (e.key === '+' || e.key === '=' || e.key === 'ArrowRight') {
                        e.preventDefault();
                        const nextOffset: ManualOffsetMs = offsetMs === -100 ? 0 : 100;
                        onChangeOffset(lineIndex, nextOffset);
                      } else if (e.key === '0') {
                        e.preventDefault();
                        onChangeOffset(lineIndex, 0);
                      }
                    }}
                  />
                  <span className="manual-picker-time">
                    {formatTimestampMillis(line.startMs)}
                  </span>
                  <span className="manual-picker-text">{line.text}</span>
                </label>

                {isSelected && (
                  <div className="manual-picker-controls">
                    <div
                      className="manual-offset-group"
                      role="group"
                      aria-label={`Stop offset for line at ${formatTimestampMillis(line.startMs)}`}
                    >
                      {MANUAL_OFFSET_OPTIONS.map((opt) => (
                        <button
                          key={opt}
                          type="button"
                          className={`btn btn-sm manual-offset-btn${offsetMs === opt ? ' manual-offset-btn-active' : ''}`}
                          aria-pressed={offsetMs === opt}
                          data-testid={`offset-btn-${lineIndex}-${opt}`}
                          onMouseDown={(e) => {
                            // Keep keyboard focus on the row checkbox if it is currently focused
                            if (document.activeElement?.id === checkboxId) {
                              e.preventDefault();
                            }
                          }}
                          onClick={() => onChangeOffset(lineIndex, opt)}
                        >
                          {formatSignedOffsetMs(opt)}
                        </button>
                      ))}
                    </div>
                    <span
                      className="manual-picker-effective"
                      data-testid={`effective-stop-${lineIndex}`}
                    >
                      Stop {formatTimestampMillis(effectiveStopMs)} ({formatSignedOffsetMs(offsetMs)})
                    </span>
                  </div>
                )}
              </div>

              {hasError && (
                <div className="manual-picker-row-errors" role="alert">
                  {rowIssues.map((issue, idx) => (
                    <p key={idx} className="field-error">
                      {issue.message}
                    </p>
                  ))}
                </div>
              )}
            </div>
          );
        })}
      </div>

      {generalIssues.length > 0 && (
        <div className="alert alert-warning manual-picker-alert" role="alert">
          {generalIssues.map((issue, idx) => (
            <p key={idx}>{issue.message}</p>
          ))}
        </div>
      )}
    </div>
  );
};
