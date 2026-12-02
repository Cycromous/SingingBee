import { useEffect, useState } from 'react';
import type { AlignmentDraft, AlignmentProgress } from '../alignment/browserClient';
import { serializeLinesToLrc } from '../alignment/format';

interface AlignmentPanelProps {
  ready: boolean;
  progress: AlignmentProgress | null;
  draft: AlignmentDraft | null;
  error: string | null;
  onGenerate: (language: string) => void;
  onCancel: () => void;
  onApply: () => void;
  onDiscard: () => void;
}

const phases: Record<AlignmentProgress['phase'], string> = {
  preparing: 'Preparing audio',
  downloading: 'Downloading model assets',
  loading: 'Loading model',
  transcribing: 'Transcribing recording',
};

const LANGUAGE_OPTIONS = [
  { code: 'en', label: 'English' },
  { code: 'tl', label: 'Filipino / Tagalog' },
  { code: 'es', label: 'Spanish' },
  { code: 'ja', label: 'Japanese' },
  { code: 'ko', label: 'Korean' },
  { code: 'custom', label: 'Other language…' },
] as const;

export function AlignmentPanel({ ready, progress, draft, error, onGenerate, onCancel, onApply, onDiscard }: AlignmentPanelProps) {
  const [selectedLanguage, setSelectedLanguage] = useState<string>('en');
  const [customLanguage, setCustomLanguage] = useState('');
  const [downloads, setDownloads] = useState<{ draft: AlignmentDraft; json: string; lrc: string } | null>(null);
  const effectiveLanguage = selectedLanguage === 'custom' ? customLanguage.trim().toLowerCase() : selectedLanguage;
  useEffect(() => {
    if (!draft) {
      setDownloads(null);
      return;
    }
    const json = URL.createObjectURL(new Blob([JSON.stringify(draft.document, null, 2)], { type: 'application/json' }));
    const lrc = URL.createObjectURL(new Blob([serializeLinesToLrc(draft.document.lines)], { type: 'text/plain;charset=utf-8' }));
    setDownloads({ draft, json, lrc });
    return () => {
      URL.revokeObjectURL(json);
      URL.revokeObjectURL(lrc);
    };
  }, [draft]);

  const wordTimed = draft?.document.lines.filter((line) => line.words?.length).length ?? 0;
  const percent = progress?.loaded !== undefined && progress.total
    ? Math.min(100, Math.floor(progress.loaded / progress.total * 100))
    : null;

  return (
    <div className="alignment-panel">
      <div className="alignment-panel-header">
        <div>
          <h3 className="alignment-panel-title">Auto-generate timed lyrics</h3>
          <p className="field-hint">
            Transcribe timing directly on your device (first use downloads ~156 MB of model assets).
          </p>
        </div>
      </div>

      <div className="alignment-controls">
        <div className="alignment-language-field">
          <label htmlFor="alignment-language">Language</label>
          <select
            id="alignment-language"
            className="alignment-language-select"
            value={selectedLanguage}
            onChange={(event) => setSelectedLanguage(event.target.value)}
            disabled={!ready || Boolean(progress)}
          >
            {LANGUAGE_OPTIONS.map((opt) => (
              <option key={opt.code} value={opt.code}>
                {opt.label}
              </option>
            ))}
          </select>
        </div>

        {selectedLanguage === 'custom' && (
          <div className="alignment-language-field">
            <label htmlFor="alignment-language-custom">ISO code</label>
            <input
              id="alignment-language-custom"
              className="alignment-language-custom"
              placeholder="e.g. fr, de, id"
              value={customLanguage}
              onChange={(event) => setCustomLanguage(event.target.value)}
              disabled={!ready || Boolean(progress)}
            />
          </div>
        )}

        <div className="alignment-action-slot">
          {progress ? (
            <button type="button" className="btn btn-secondary" onClick={onCancel}>
              Cancel generation
            </button>
          ) : (
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => onGenerate(effectiveLanguage)}
              disabled={!ready || !effectiveLanguage}
            >
              {error ? 'Retry generation' : 'Generate timed lyrics'}
            </button>
          )}
        </div>
      </div>
      {progress && (
        <p role="status" className="field-hint">
          {phases[progress.phase]}
          {progress.backend ? ` · ${progress.backend === 'webgpu' ? 'WebGPU' : 'WASM'}` : ''}
          {progress.asset ? ` · ${progress.asset}` : ''}
          {percent !== null ? ` · ${percent}%` : ''}
        </p>
      )}
      {error && <p role="alert" className="field-error">{error}</p>}
      {draft && (
        <div className="alignment-review">
          <h3>Generated lyric draft</h3>
          <p>{wordTimed} word-timed and {draft.document.lines.length - wordTimed} line-only cues.</p>
          {draft.warnings.length > 0 && (
            <details>
              <summary>Timing warnings ({draft.warnings.length})</summary>
              <ul>{draft.warnings.map((warning, index) => <li key={index}>{warning}</li>)}</ul>
            </details>
          )}
          <p className="field-hint">Check the preview below. Use the audition buttons to hear the lead-in to each onset.</p>
          <div className="inline-actions">
            <button type="button" className="btn btn-primary" onClick={onApply}>Use these lyrics</button>
            <button type="button" className="btn btn-ghost" onClick={onDiscard}>Discard draft</button>
            {downloads?.draft === draft && (
              <>
                <a className="btn btn-ghost" href={downloads.json} download="generated-lyrics.json">Download JSON</a>
                <a className="btn btn-ghost" href={downloads.lrc} download="generated-lyrics.lrc">Download LRC</a>
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
