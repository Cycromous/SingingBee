export function formatDurationMs(ms: number): string {
  const safeMs = Math.max(0, Math.round(ms));
  const totalSeconds = Math.floor(safeMs / 1000);
  const mins = Math.floor(totalSeconds / 60);
  const secs = totalSeconds % 60;
  return `${mins}:${String(secs).padStart(2, '0')}`;
}

export function formatTimestampMs(ms: number): string {
  const safeMs = Math.max(0, Math.round(ms));
  const totalSeconds = Math.floor(safeMs / 1000);
  const mins = Math.floor(totalSeconds / 60);
  const secs = totalSeconds % 60;
  const centis = Math.floor((safeMs % 1000) / 10);
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}.${String(centis).padStart(2, '0')}`;
}

export function formatTimestampMillis(ms: number): string {
  const isNegative = ms < 0;
  const safeMs = Math.abs(Math.round(ms));
  const totalSeconds = Math.floor(safeMs / 1000);
  const mins = Math.floor(totalSeconds / 60);
  const secs = totalSeconds % 60;
  const millis = safeMs % 1000;
  const formatted = `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}.${String(millis).padStart(3, '0')}`;
  return isNegative ? `-${formatted}` : formatted;
}

export function formatSignedOffsetMs(offsetMs: number): string {
  if (offsetMs > 0) return `+${offsetMs} ms`;
  if (offsetMs < 0) return `${offsetMs} ms`;
  return '0 ms';
}

export function formatTimingQualityLabel(quality: 'word-timed' | 'line-timed' | 'mixed'): string {
  switch (quality) {
    case 'word-timed':
      return 'Word-timed';
    case 'line-timed':
      return 'Line-timed';
    case 'mixed':
      return 'Mixed timing';
  }
}
