import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  compareManualEndpoints,
  hasCompleteWordTiming,
  isManualEligibleLine,
  MANUAL_OFFSET_OPTIONS,
  ManualEndpoint,
  ManualOffsetMs,
  ManualPlanIssue,
  normalizeManualRange,
} from '../game/planner';
import { LyricLine } from '../songs/types';
import { formatSignedOffsetMs, formatTimestampMillis } from './formatTime';

export interface ManualCommittedBlock {
  readonly id: string;
  readonly start: ManualEndpoint;
  readonly end: ManualEndpoint;
  readonly offsetMs: ManualOffsetMs;
}

export interface ManualSelectionRange {
  readonly start: ManualEndpoint;
  readonly end: ManualEndpoint;
}

export interface CommitBlockResult {
  readonly ok: boolean;
  readonly blockCount?: number;
  readonly firstStopMs?: number;
  readonly issues?: ReadonlyArray<ManualPlanIssue>;
}

export interface ManualBlankPickerProps {
  lines: ReadonlyArray<LyricLine>;
  blocks: ReadonlyArray<ManualCommittedBlock>;
  issues: ReadonlyArray<ManualPlanIssue>;
  onCommitRanges: (ranges: ReadonlyArray<ManualSelectionRange>) => CommitBlockResult;
  onRemoveBlock: (blockId: string) => void;
  onChangeBlockOffset: (blockId: string, offsetMs: ManualOffsetMs) => void;
  onPendingChange?: (hasPending: boolean) => void;
}

interface FocusableEndpointItem {
  readonly key: string;
  readonly endpoint: ManualEndpoint;
}

interface LineCoverageInfo {
  readonly blockIndex: number; // 0-based index into blocks
  readonly blockId: string;
  readonly mode: 'whole-line' | 'word-span';
  readonly startWordIndex: number; // -1 for whole-line
  readonly endWordIndex: number; // -1 for whole-line
  readonly isBlockStart: boolean;
}

function endpointKey(ep: ManualEndpoint): string {
  return ep.kind === 'line' ? `L-${ep.lineIndex}` : `W-${ep.lineIndex}-${ep.wordIndex}`;
}

export function isWholeLineStart(start: ManualEndpoint, end: ManualEndpoint): boolean {
  const norm = normalizeManualRange(start, end);
  if (norm.start.kind === 'line') return true;
  if (norm.start.lineIndex === norm.end.lineIndex && norm.end.kind === 'line') return true;
  return false;
}

function computeRangeMasksForDisplay(
  lines: ReadonlyArray<LyricLine>,
  rawStart: ManualEndpoint,
  rawEnd: ManualEndpoint,
): Array<{
  lineIndex: number;
  mode: 'whole-line' | 'word-span';
  startWordIndex: number;
  endWordIndex: number;
}> {
  const { start, end } = normalizeManualRange(rawStart, rawEnd);
  const masks: Array<{
    lineIndex: number;
    mode: 'whole-line' | 'word-span';
    startWordIndex: number;
    endWordIndex: number;
  }> = [];

  for (let li = start.lineIndex; li <= end.lineIndex; li += 1) {
    const line = lines[li];
    if (!line || !isManualEligibleLine(line)) continue;
    const wordCount = line.words?.length ?? 0;

    if (start.lineIndex === end.lineIndex) {
      if (start.kind === 'line' || end.kind === 'line' || wordCount === 0) {
        masks.push({ lineIndex: li, mode: 'whole-line', startWordIndex: -1, endWordIndex: -1 });
      } else {
        masks.push({
          lineIndex: li,
          mode: 'word-span',
          startWordIndex: start.wordIndex,
          endWordIndex: end.wordIndex,
        });
      }
    } else if (li === start.lineIndex) {
      if (start.kind === 'line' || wordCount === 0) {
        masks.push({ lineIndex: li, mode: 'whole-line', startWordIndex: -1, endWordIndex: -1 });
      } else {
        masks.push({
          lineIndex: li,
          mode: 'word-span',
          startWordIndex: start.wordIndex,
          endWordIndex: wordCount - 1,
        });
      }
    } else if (li === end.lineIndex) {
      if (end.kind === 'line' || wordCount === 0) {
        masks.push({ lineIndex: li, mode: 'whole-line', startWordIndex: -1, endWordIndex: -1 });
      } else {
        masks.push({
          lineIndex: li,
          mode: 'word-span',
          startWordIndex: 0,
          endWordIndex: end.wordIndex,
        });
      }
    } else {
      masks.push({ lineIndex: li, mode: 'whole-line', startWordIndex: -1, endWordIndex: -1 });
    }
  }

  return masks;
}

/**
 * Expands a Shift+Click or mouse-drag range [a, b] into individual endpoint keys
 * so the pending set always stores exact selected items.
 */
function expandRangeToEndpointKeys(
  lines: ReadonlyArray<LyricLine>,
  a: ManualEndpoint,
  b: ManualEndpoint,
): string[] {
  const masks = computeRangeMasksForDisplay(lines, a, b);
  const keys: string[] = [];
  for (const mask of masks) {
    if (mask.mode === 'whole-line') {
      keys.push(endpointKey({ kind: 'line', lineIndex: mask.lineIndex }));
    } else {
      for (let wi = mask.startWordIndex; wi <= mask.endWordIndex; wi += 1) {
        keys.push(endpointKey({ kind: 'word', lineIndex: mask.lineIndex, wordIndex: wi }));
      }
    }
  }
  return keys;
}

/**
 * Groups the individually selected endpoint keys into minimal contiguous ranges.
 * Non-adjacent selections stay independent stops; adjacent selected words/lines
 * merge into a single contiguous phrase/passage block.
 */
function buildRangesFromSelectedKeys(
  lines: ReadonlyArray<LyricLine>,
  selectedKeys: ReadonlySet<string>,
): ManualSelectionRange[] {
  const perLineRuns: Array<{
    lineIndex: number;
    start: ManualEndpoint;
    end: ManualEndpoint;
    startsAtLineBegin: boolean;
    endsAtLineEnd: boolean;
  }> = [];

  for (let li = 0; li < lines.length; li += 1) {
    const line = lines[li];
    if (!isManualEligibleLine(line)) continue;

    if (selectedKeys.has(endpointKey({ kind: 'line', lineIndex: li }))) {
      const ep: ManualEndpoint = { kind: 'line', lineIndex: li };
      perLineRuns.push({
        lineIndex: li,
        start: ep,
        end: ep,
        startsAtLineBegin: true,
        endsAtLineEnd: true,
      });
      continue;
    }

    if (!hasCompleteWordTiming(line)) continue;
    const wordCount = line.words!.length;
    let runStart = -1;

    for (let wi = 0; wi <= wordCount; wi += 1) {
      const isSelected =
        wi < wordCount && selectedKeys.has(endpointKey({ kind: 'word', lineIndex: li, wordIndex: wi }));
      if (isSelected && runStart === -1) {
        runStart = wi;
      } else if (!isSelected && runStart !== -1) {
        const runEnd = wi - 1;
        perLineRuns.push({
          lineIndex: li,
          start: { kind: 'word', lineIndex: li, wordIndex: runStart },
          end: { kind: 'word', lineIndex: li, wordIndex: runEnd },
          startsAtLineBegin: runStart === 0,
          endsAtLineEnd: runEnd === wordCount - 1,
        });
        runStart = -1;
      }
    }
  }

  const merged: Array<{
    start: ManualEndpoint;
    end: ManualEndpoint;
    endLineIndex: number;
    endsAtLineEnd: boolean;
  }> = [];

  for (const run of perLineRuns) {
    const prev = merged[merged.length - 1];
    let canMergeWithPrev = false;

    if (prev && prev.endsAtLineEnd && run.startsAtLineBegin && run.lineIndex > prev.endLineIndex) {
      // Merge across lines only if every line strictly between them is instrumental/empty
      let hasSkippedSungLine = false;
      for (let between = prev.endLineIndex + 1; between < run.lineIndex; between += 1) {
        if (isManualEligibleLine(lines[between])) {
          hasSkippedSungLine = true;
          break;
        }
      }
      canMergeWithPrev = !hasSkippedSungLine;
    }

    if (canMergeWithPrev) {
      prev.end = run.end;
      prev.endLineIndex = run.lineIndex;
      prev.endsAtLineEnd = run.endsAtLineEnd;
    } else {
      merged.push({
        start: run.start,
        end: run.end,
        endLineIndex: run.lineIndex,
        endsAtLineEnd: run.endsAtLineEnd,
      });
    }
  }

  return merged.map(({ start, end }) => ({ start, end }));
}

function summarizeRange(
  lines: ReadonlyArray<LyricLine>,
  rawStart: ManualEndpoint,
  rawEnd: ManualEndpoint,
  offsetMs: ManualOffsetMs = 0,
): { label: string; stopMs: number; lineCount: number } {
  const masks = computeRangeMasksForDisplay(lines, rawStart, rawEnd);
  if (masks.length === 0) {
    return { label: '', stopMs: 0, lineCount: 0 };
  }

  const first = masks[0];
  const firstLine = lines[first.lineIndex];
  const stopMs =
    first.mode === 'word-span' && firstLine.words?.[first.startWordIndex]
      ? firstLine.words[first.startWordIndex].startMs
      : firstLine.startMs + offsetMs;

  if (masks.length === 1) {
    if (first.mode === 'whole-line') {
      return { label: firstLine.text, stopMs, lineCount: 1 };
    }
    const words = firstLine.words!;
    const from = words[first.startWordIndex].from;
    const to = words[first.endWordIndex].to;
    return { label: firstLine.text.slice(from, to), stopMs, lineCount: 1 };
  }

  const last = masks[masks.length - 1];
  const lastLine = lines[last.lineIndex];
  const startSnippet =
    first.mode === 'word-span' && firstLine.words?.[first.startWordIndex]
      ? firstLine.text.slice(
          firstLine.words[first.startWordIndex].from,
          firstLine.words[first.startWordIndex].to,
        )
      : firstLine.text.slice(0, 24).trim();
  const endSnippet =
    last.mode === 'word-span' && lastLine.words?.[last.endWordIndex]
      ? lastLine.text.slice(
          lastLine.words[last.endWordIndex].from,
          lastLine.words[last.endWordIndex].to,
        )
      : lastLine.text.slice(0, 24).trim();

  return {
    label: `${startSnippet} … ${endSnippet} (${masks.length} lines)`,
    stopMs,
    lineCount: masks.length,
  };
}

export const ManualBlankPicker: React.FC<ManualBlankPickerProps> = ({
  lines,
  blocks,
  issues,
  onCommitRanges,
  onRemoveBlock,
  onChangeBlockOffset,
  onPendingChange,
}) => {
  const [selectedKeys, setSelectedKeys] = useState<ReadonlySet<string>>(() => new Set());
  const [lastAnchor, setLastAnchor] = useState<ManualEndpoint | null>(null);
  const [commitErrorIssues, setCommitErrorIssues] = useState<ReadonlyArray<ManualPlanIssue>>([]);
  const [announcement, setAnnouncement] = useState<string>('');

  const buttonRefs = useRef<Map<string, HTMLButtonElement>>(new Map());
  const dragAnchorRef = useRef<ManualEndpoint | null>(null);
  const dragBaseKeysRef = useRef<ReadonlySet<string>>(new Set());
  const didDragMoveRef = useRef(false);
  const suppressNextClickRef = useRef(false);

  const hasPending = selectedKeys.size > 0;

  useEffect(() => {
    onPendingChange?.(hasPending);
  }, [hasPending, onPendingChange]);

  useEffect(() => {
    const onPointerUp = () => {
      if (!dragAnchorRef.current) return;
      dragAnchorRef.current = null;
      if (didDragMoveRef.current) {
        suppressNextClickRef.current = true;
        window.setTimeout(() => {
          suppressNextClickRef.current = false;
        }, 0);
      }
      didDragMoveRef.current = false;
    };
    window.addEventListener('pointerup', onPointerUp);
    window.addEventListener('pointercancel', onPointerUp);
    return () => {
      window.removeEventListener('pointerup', onPointerUp);
      window.removeEventListener('pointercancel', onPointerUp);
    };
  }, []);

  // Flat ordered list of all focusable endpoints for roving tabindex + arrow navigation
  const focusableEndpoints: FocusableEndpointItem[] = useMemo(() => {
    const list: FocusableEndpointItem[] = [];
    for (let li = 0; li < lines.length; li += 1) {
      const line = lines[li];
      if (!isManualEligibleLine(line)) continue;
      const lineEp: ManualEndpoint = { kind: 'line', lineIndex: li };
      list.push({ key: endpointKey(lineEp), endpoint: lineEp });
      if (hasCompleteWordTiming(line)) {
        for (let wi = 0; wi < line.words!.length; wi += 1) {
          const wordEp: ManualEndpoint = { kind: 'word', lineIndex: li, wordIndex: wi };
          list.push({ key: endpointKey(wordEp), endpoint: wordEp });
        }
      }
    }
    return list;
  }, [lines]);

  const [focusedKey, setFocusedKey] = useState<string>(() => focusableEndpoints[0]?.key ?? '');

  useEffect(() => {
    if (
      focusableEndpoints.length > 0 &&
      !focusableEndpoints.some((item) => item.key === focusedKey)
    ) {
      setFocusedKey(focusableEndpoints[0].key);
    }
  }, [focusableEndpoints, focusedKey]);

  const focusEndpointByKey = useCallback((key: string) => {
    setFocusedKey(key);
    const el = buttonRefs.current.get(key);
    el?.focus();
  }, []);

  // Build committed block coverage indexed by lineIndex
  const committedByLine = useMemo(() => {
    const map = new Map<number, LineCoverageInfo[]>();
    blocks.forEach((block, blockIndex) => {
      const masks = computeRangeMasksForDisplay(lines, block.start, block.end);
      masks.forEach((mask, maskIdx) => {
        const list = map.get(mask.lineIndex) ?? [];
        list.push({
          blockIndex,
          blockId: block.id,
          mode: mask.mode,
          startWordIndex: mask.startWordIndex,
          endWordIndex: mask.endWordIndex,
          isBlockStart: maskIdx === 0,
        });
        map.set(mask.lineIndex, list);
      });
    });
    return map;
  }, [lines, blocks]);

  const pendingRanges = useMemo(
    () => buildRangesFromSelectedKeys(lines, selectedKeys),
    [lines, selectedKeys],
  );

  const pendingSummaries = useMemo(
    () => pendingRanges.map((r) => summarizeRange(lines, r.start, r.end, 0)),
    [lines, pendingRanges],
  );

  const allDisplayedIssues = useMemo(
    () => [...commitErrorIssues, ...issues],
    [commitErrorIssues, issues],
  );

  const issuesByLine = useMemo(() => {
    const map = new Map<number, ManualPlanIssue[]>();
    for (const issue of allDisplayedIssues) {
      if (issue.lineIndex === null) continue;
      const list = map.get(issue.lineIndex) ?? [];
      list.push(issue);
      map.set(issue.lineIndex, list);
    }
    return map;
  }, [allDisplayedIssues]);

  const generalIssues = useMemo(
    () =>
      allDisplayedIssues.filter(
        (issue) => issue.lineIndex === null && issue.code !== 'empty-selection',
      ),
    [allDisplayedIssues],
  );

  const handleToggleEndpoint = useCallback(
    (ep: ManualEndpoint, shiftKey = false) => {
      setCommitErrorIssues([]);
      setFocusedKey(endpointKey(ep));

      if (shiftKey && lastAnchor) {
        const rangeKeys = expandRangeToEndpointKeys(lines, lastAnchor, ep);
        setSelectedKeys((prev) => {
          const next = new Set(prev);
          for (const k of rangeKeys) {
            next.add(k);
          }
          return next;
        });
        return;
      }

      const key = endpointKey(ep);
      setSelectedKeys((prev) => {
        const next = new Set(prev);
        if (ep.kind === 'line') {
          if (next.has(key)) {
            next.delete(key);
          } else {
            // Clear individual word keys on this same line when selecting the whole line
            for (const existingKey of Array.from(next)) {
              if (existingKey.startsWith(`W-${ep.lineIndex}-`)) {
                next.delete(existingKey);
              }
            }
            next.add(key);
          }
        } else {
          // Clicking an individual word clears whole-line selection on that line if set
          const wholeKey = endpointKey({ kind: 'line', lineIndex: ep.lineIndex });
          if (next.has(wholeKey)) {
            next.delete(wholeKey);
          }
          if (next.has(key)) {
            next.delete(key);
          } else {
            next.add(key);
          }
        }
        return next;
      });
      setLastAnchor(ep);
    },
    [lastAnchor, lines],
  );

  const handleCancelPending = useCallback(() => {
    setSelectedKeys(new Set());
    setLastAnchor(null);
    setCommitErrorIssues([]);
    setAnnouncement('Selection canceled.');
  }, []);

  const handleCommitPending = useCallback(() => {
    if (pendingRanges.length === 0) return;
    const result = onCommitRanges(pendingRanges);
    if (result.ok) {
      setSelectedKeys(new Set());
      setLastAnchor(null);
      setCommitErrorIssues([]);
      const count = pendingRanges.length;
      const firstLabel = pendingSummaries[0]?.label ?? '';
      const stopStr = formatTimestampMillis(
        result.firstStopMs ?? pendingSummaries[0]?.stopMs ?? 0,
      );
      setAnnouncement(
        count === 1
          ? `Saved block: ${firstLabel}, stop at ${stopStr}.`
          : `Saved ${count} blocks starting at ${stopStr}.`,
      );
    } else {
      const errs = result.issues ?? [];
      setCommitErrorIssues(errs);
      const firstMsg = errs[0]?.message ?? 'Selection conflicts with an existing block.';
      const conflictLine = errs[0]?.lineIndex;
      setAnnouncement(
        conflictLine !== null && conflictLine !== undefined
          ? `Could not save block (line ${conflictLine + 1}): ${firstMsg}`
          : `Could not save block: ${firstMsg}`,
      );
    }
  }, [pendingRanges, pendingSummaries, onCommitRanges]);

  const handleRemoveCommitted = useCallback(
    (blockId: string, blockNumber: number) => {
      onRemoveBlock(blockId);
      setCommitErrorIssues([]);
      setAnnouncement(`Removed block ${blockNumber}.`);
    },
    [onRemoveBlock],
  );

  const handleEndpointKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLButtonElement>, ep: ManualEndpoint) => {
      const currentKey = endpointKey(ep);
      const currentIdx = focusableEndpoints.findIndex((item) => item.key === currentKey);
      if (currentIdx === -1) return;

      if (e.key === 'Escape') {
        if (hasPending) {
          e.preventDefault();
          handleCancelPending();
        }
        return;
      }

      if (e.key === 'ArrowRight') {
        e.preventDefault();
        const next = focusableEndpoints[Math.min(focusableEndpoints.length - 1, currentIdx + 1)];
        if (next) focusEndpointByKey(next.key);
        return;
      }

      if (e.key === 'ArrowLeft') {
        e.preventDefault();
        const prev = focusableEndpoints[Math.max(0, currentIdx - 1)];
        if (prev) focusEndpointByKey(prev.key);
        return;
      }

      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        const dir = e.key === 'ArrowDown' ? 1 : -1;
        let targetLineIdx = ep.lineIndex + dir;
        while (
          targetLineIdx >= 0 &&
          targetLineIdx < lines.length &&
          !isManualEligibleLine(lines[targetLineIdx])
        ) {
          targetLineIdx += dir;
        }
        if (targetLineIdx < 0 || targetLineIdx >= lines.length) return;

        const targetLine = lines[targetLineIdx];
        if (ep.kind === 'line' || !hasCompleteWordTiming(targetLine)) {
          focusEndpointByKey(endpointKey({ kind: 'line', lineIndex: targetLineIdx }));
        } else {
          const clampedWord = Math.min(ep.wordIndex, targetLine.words!.length - 1);
          focusEndpointByKey(
            endpointKey({ kind: 'word', lineIndex: targetLineIdx, wordIndex: clampedWord }),
          );
        }
        return;
      }

      if (e.key === 'Home') {
        e.preventDefault();
        focusEndpointByKey(endpointKey({ kind: 'line', lineIndex: ep.lineIndex }));
        return;
      }

      if (e.key === 'End') {
        e.preventDefault();
        const line = lines[ep.lineIndex];
        if (hasCompleteWordTiming(line)) {
          focusEndpointByKey(
            endpointKey({
              kind: 'word',
              lineIndex: ep.lineIndex,
              wordIndex: line.words!.length - 1,
            }),
          );
        } else {
          focusEndpointByKey(endpointKey({ kind: 'line', lineIndex: ep.lineIndex }));
        }
      }
    },
    [focusableEndpoints, focusEndpointByKey, handleCancelPending, hasPending, lines],
  );

  const registerButtonRef = useCallback((key: string, el: HTMLButtonElement | null) => {
    if (el) {
      buttonRefs.current.set(key, el);
    } else {
      buttonRefs.current.delete(key);
    }
  }, []);

  return (
    <div className="manual-picker" data-testid="manual-blank-picker">
      <div className="manual-picker-header">
        <p className="manual-picker-hint">
          Click individual words or lines to pick them one by one (Shift+click or drag for a
          passage), then press <strong>Block selection</strong>.
        </p>
        <span className="manual-picker-count" data-testid="manual-selected-count">
          {blocks.length} {blocks.length === 1 ? 'block' : 'blocks'} saved
        </span>
      </div>

      {/* Live region for screen readers */}
      <div className="sr-only" role="status" aria-live="polite" data-testid="picker-live-status">
        {announcement}
      </div>

      {/* Selection action bar */}
      <div
        className={`sheet-action-bar${hasPending ? ' sheet-action-bar-active' : ''}`}
        data-testid="sheet-selection-bar"
      >
        <div className="sheet-action-summary">
          {hasPending && pendingSummaries.length > 0 ? (
            pendingSummaries.length === 1 ? (
              <>
                <span className="sheet-pending-label">Selected:</span>{' '}
                <strong data-testid="pending-selection-text">“{pendingSummaries[0].label}”</strong>{' '}
                <span className="sheet-pending-stop" data-testid="pending-selection-stop">
                  · Stop {formatTimestampMillis(pendingSummaries[0].stopMs)}
                </span>
              </>
            ) : (
              <>
                <span className="sheet-pending-label">Selected:</span>{' '}
                <strong data-testid="pending-selection-text">
                  {pendingSummaries.length} separate stops
                </strong>{' '}
                <span className="sheet-pending-stop" data-testid="pending-selection-stop">
                  · First stop {formatTimestampMillis(pendingSummaries[0].stopMs)}
                </span>
              </>
            )
          ) : (
            <span className="sheet-action-idle">
              Click any word or line box below to highlight what you want to block.
            </span>
          )}
        </div>
        <div className="sheet-action-buttons">
          <button
            type="button"
            className="btn btn-primary btn-sm"
            data-testid="block-selection-btn"
            disabled={!hasPending}
            onClick={handleCommitPending}
          >
            Block selection
          </button>
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            data-testid="cancel-selection-btn"
            disabled={!hasPending}
            onClick={handleCancelPending}
          >
            Cancel
          </button>
        </div>
      </div>

      {commitErrorIssues.length > 0 && (
        <div
          className="alert alert-error manual-picker-alert"
          role="alert"
          data-testid="picker-commit-error"
        >
          {commitErrorIssues.map((issue, idx) => (
            <p key={idx}>
              {issue.lineIndex !== null ? `Line ${issue.lineIndex + 1}: ` : ''}
              {issue.message}
            </p>
          ))}
        </div>
      )}

      {/* Full lyric sheet — each lyric occurrence in its own styled card box */}
      <div
        className="lyric-sheet"
        role="region"
        aria-label="Full song lyric sheet"
        data-testid="lyric-sheet"
      >
        {lines.map((line, lineIndex) => {
          const eligible = isManualEligibleLine(line);
          const wordTimed = hasCompleteWordTiming(line);
          const rowCommitted = committedByLine.get(lineIndex) ?? [];
          const rowIssues = issuesByLine.get(lineIndex) ?? [];
          const hasError = rowIssues.length > 0;

          const wholeLineCommitted = rowCommitted.find((c) => c.mode === 'whole-line');
          const lineKey = endpointKey({ kind: 'line', lineIndex });
          const wholeLinePending = selectedKeys.has(lineKey);

          if (!eligible) {
            return (
              <div
                key={lineIndex}
                className="sheet-row sheet-row-instrumental"
                data-testid={`sheet-row-${lineIndex}`}
                data-line-index={lineIndex}
              >
                <span className="sheet-line-rail sheet-line-rail-disabled" aria-hidden="true" />
                <div className="sheet-line-body">
                  <span className="sheet-instrumental-text">{line.text}</span>
                </div>
              </div>
            );
          }

          const lineEp: ManualEndpoint = { kind: 'line', lineIndex };
          const lineToneClass = wholeLineCommitted
            ? ` sheet-committed-tone-${wholeLineCommitted.blockIndex % 2}`
            : '';

          return (
            <div
              key={lineIndex}
              className={`sheet-row${wholeLineCommitted ? ` sheet-row-whole-committed${lineToneClass}` : ''}${wholeLinePending ? ' sheet-row-whole-pending' : ''}${hasError ? ' sheet-row-error' : ''}`}
              data-testid={`sheet-row-${lineIndex}`}
              data-line-index={lineIndex}
            >
              <button
                ref={(el) => registerButtonRef(lineKey, el)}
                type="button"
                tabIndex={focusedKey === lineKey ? 0 : -1}
                className={`sheet-margin-btn${wholeLinePending ? ' sheet-margin-btn-pending' : ''}${wholeLineCommitted ? ` sheet-margin-btn-committed${lineToneClass}` : ''}`}
                data-testid={`sheet-line-select-${lineIndex}`}
                title="Select whole line"
                aria-pressed={Boolean(wholeLinePending || wholeLineCommitted)}
                aria-label={
                  wholeLineCommitted
                    ? `Whole line ${lineIndex + 1}, in block ${wholeLineCommitted.blockIndex + 1}`
                    : `Select whole line ${lineIndex + 1}`
                }
                onFocus={() => setFocusedKey(lineKey)}
                onKeyDown={(e) => handleEndpointKeyDown(e, lineEp)}
                onClick={(e) => handleToggleEndpoint(lineEp, e.shiftKey)}
              >
                {wholeLineCommitted && wholeLineCommitted.isBlockStart ? (
                  <span
                    className="sheet-block-badge"
                    data-testid={`sheet-block-badge-${wholeLineCommitted.blockIndex + 1}`}
                  >
                    #{wholeLineCommitted.blockIndex + 1}
                  </span>
                ) : (
                  <span className="sheet-line-dot" aria-hidden="true" />
                )}
              </button>

              <div className="sheet-line-body">
                {wordTimed ? (
                  <div className="sheet-line-words" data-testid={`sheet-line-words-${lineIndex}`}>
                    {(() => {
                      const words = line.words!;
                      const nodes: React.ReactNode[] = [];
                      let cursor = 0;

                      words.forEach((w, wordIndex) => {
                        if (w.from > cursor) {
                          nodes.push(
                            <React.Fragment key={`sep-${wordIndex}`}>
                              {line.text.slice(cursor, w.from)}
                            </React.Fragment>,
                          );
                        }

                        const wordEp: ManualEndpoint = {
                          kind: 'word',
                          lineIndex,
                          wordIndex,
                        };
                        const wKey = endpointKey(wordEp);
                        const wordText = line.text.slice(w.from, w.to);

                        const committedMatch =
                          wholeLineCommitted ??
                          rowCommitted.find(
                            (c) =>
                              c.mode === 'word-span' &&
                              wordIndex >= c.startWordIndex &&
                              wordIndex <= c.endWordIndex,
                          );

                        const isWordPending = wholeLinePending || selectedKeys.has(wKey);

                        const isFirstWordOfBlock =
                          committedMatch !== undefined &&
                          committedMatch.mode === 'word-span' &&
                          committedMatch.isBlockStart &&
                          wordIndex === committedMatch.startWordIndex;

                        const wordClasses = ['sheet-word'];
                        if (committedMatch) {
                          wordClasses.push('sheet-word-committed');
                          wordClasses.push(`sheet-committed-tone-${committedMatch.blockIndex % 2}`);
                        }
                        if (isWordPending) {
                          wordClasses.push('sheet-word-pending');
                        }

                        nodes.push(
                          <button
                            key={`w-${wordIndex}`}
                            ref={(el) => registerButtonRef(wKey, el)}
                            type="button"
                            tabIndex={focusedKey === wKey ? 0 : -1}
                            className={wordClasses.join(' ')}
                            data-testid={`sheet-word-${lineIndex}-${wordIndex}`}
                            data-committed-block={
                              committedMatch ? String(committedMatch.blockIndex + 1) : undefined
                            }
                            data-pending={isWordPending ? 'true' : undefined}
                            aria-pressed={Boolean(isWordPending || committedMatch)}
                            aria-label={
                              committedMatch
                                ? `${wordText}, line ${lineIndex + 1}, in block ${committedMatch.blockIndex + 1}`
                                : `${wordText}, line ${lineIndex + 1}`
                            }
                            onFocus={() => setFocusedKey(wKey)}
                            onKeyDown={(e) => handleEndpointKeyDown(e, wordEp)}
                            onPointerDown={(e) => {
                              if (e.pointerType === 'mouse' && e.button === 0 && !e.shiftKey) {
                                dragAnchorRef.current = wordEp;
                                dragBaseKeysRef.current = new Set(selectedKeys);
                                didDragMoveRef.current = false;
                              }
                            }}
                            onPointerEnter={(e) => {
                              if (
                                dragAnchorRef.current &&
                                e.pointerType === 'mouse' &&
                                compareManualEndpoints(dragAnchorRef.current, wordEp) !== 0
                              ) {
                                didDragMoveRef.current = true;
                                const draggedKeys = expandRangeToEndpointKeys(
                                  lines,
                                  dragAnchorRef.current,
                                  wordEp,
                                );
                                const next = new Set(dragBaseKeysRef.current);
                                for (const k of draggedKeys) {
                                  next.add(k);
                                }
                                setSelectedKeys(next);
                                setLastAnchor(dragAnchorRef.current);
                              }
                            }}
                            onClick={(e) => {
                              if (suppressNextClickRef.current) {
                                suppressNextClickRef.current = false;
                                return;
                              }
                              handleToggleEndpoint(wordEp, e.shiftKey);
                            }}
                          >
                            {isFirstWordOfBlock && (
                              <span
                                className="sheet-block-badge sheet-block-badge-inline"
                                aria-hidden="true"
                                data-testid={`sheet-block-badge-${committedMatch.blockIndex + 1}`}
                              >
                                #{committedMatch.blockIndex + 1}
                              </span>
                            )}
                            {wordText}
                          </button>,
                        );

                        cursor = w.to;
                      });

                      if (cursor < line.text.length) {
                        nodes.push(
                          <React.Fragment key="sep-tail">
                            {line.text.slice(cursor)}
                          </React.Fragment>,
                        );
                      }

                      return nodes;
                    })()}
                  </div>
                ) : (
                  <div className="sheet-line-only-block">
                    <span
                      className={`sheet-line-plain-text sheet-line-plain-clickable${wholeLineCommitted ? ` sheet-plain-committed sheet-committed-tone-${wholeLineCommitted.blockIndex % 2}` : ''}${wholeLinePending ? ' sheet-plain-pending' : ''}`}
                      data-testid={`sheet-line-text-${lineIndex}`}
                      onClick={(e) => handleToggleEndpoint(lineEp, e.shiftKey)}
                    >
                      {line.text}
                    </span>
                    <span className="sheet-line-only-note">
                      Whole line only · this cue has line timing
                    </span>
                  </div>
                )}

                {hasError && (
                  <div className="sheet-row-errors" role="alert">
                    {rowIssues.map((issue, idx) => (
                      <p key={idx} className="field-error">
                        {issue.message}
                      </p>
                    ))}
                  </div>
                )}
              </div>
            </div>
          );
        })}
      </div>

      {/* Committed blocks list with stop times, optional whole-line offset controls, and Remove */}
      {blocks.length > 0 && (
        <div
          className="committed-blocks-list"
          role="list"
          aria-label="Saved blank blocks"
          data-testid="committed-blocks-list"
        >
          {blocks.map((block, idx) => {
            const blockNumber = idx + 1;
            const summary = summarizeRange(lines, block.start, block.end, block.offsetMs);
            const supportsOffset = isWholeLineStart(block.start, block.end);
            const norm = normalizeManualRange(block.start, block.end);

            return (
              <div
                key={block.id}
                role="listitem"
                className={`committed-block-card sheet-committed-tone-${idx % 2}`}
                data-testid={`committed-block-${blockNumber}`}
                data-anchor-line={norm.start.lineIndex}
              >
                <div className="committed-block-info">
                  <span className="sheet-block-badge">#{blockNumber}</span>
                  <span className="committed-block-text">“{summary.label}”</span>
                  <span
                    className="committed-block-stop"
                    data-testid={`committed-block-stop-${blockNumber}`}
                  >
                    Stop {formatTimestampMillis(summary.stopMs)}
                    {supportsOffset ? ` (${formatSignedOffsetMs(block.offsetMs)})` : ''}
                  </span>
                </div>

                <div className="committed-block-actions">
                  {supportsOffset && (
                    <div
                      className="manual-offset-group"
                      role="group"
                      aria-label={`Stop offset for block ${blockNumber}`}
                    >
                      {MANUAL_OFFSET_OPTIONS.map((opt) => (
                        <button
                          key={opt}
                          type="button"
                          className={`btn btn-sm manual-offset-btn${block.offsetMs === opt ? ' manual-offset-btn-active' : ''}`}
                          aria-pressed={block.offsetMs === opt}
                          data-testid={`offset-btn-${blockNumber}-${opt}`}
                          onClick={() => onChangeBlockOffset(block.id, opt)}
                        >
                          {formatSignedOffsetMs(opt)}
                        </button>
                      ))}
                    </div>
                  )}

                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    aria-label={`Remove block ${blockNumber}: ${summary.label}`}
                    data-testid={`remove-block-${blockNumber}`}
                    onClick={() => handleRemoveCommitted(block.id, blockNumber)}
                  >
                    Remove
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}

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
