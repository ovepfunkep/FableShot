import { useEffect, useEffectEvent, useId, useRef, useState } from 'react';
import {
  ACCENT_PRESETS, DEFAULT_THEME_MODE, accentForeground,
  isThemeAccent, resolveThemeAccent,
} from './web-theme.ts';
import type { ThemeMode, ThemePreferences } from './web-theme.ts';
import { useResolvedTheme } from './use-web-theme.ts';

const legacySwatchTestIds: Partial<Record<(typeof ACCENT_PRESETS)[number]['id'], string>> = {
  lime: 'style-sport', lavender: 'style-pop', ice: 'style-minimal',
};

export function WebThemeSettings({ value, onChange, disabled = false, mode = value.themeMode ?? DEFAULT_THEME_MODE, onModeChange }: {
  value: ThemePreferences;
  onChange: (patch: ThemePreferences) => void | Promise<boolean>;
  disabled?: boolean;
  mode?: ThemeMode;
  onModeChange?: (mode: ThemeMode, origin?: HTMLElement) => void;
}) {
  const id = useId();
  const savedAccent = resolveThemeAccent(value);
  const [draft, setDraft] = useState<{ value: string; saved: string } | null>(null);
  const hex = draft?.saved === savedAccent ? draft.value : savedAccent;
  const validHex = isThemeAccent(hex);
  const [pendingAccent, setPendingAccent] = useState<string>();
  const accent = pendingAccent ?? (validHex ? hex.toLowerCase() : savedAccent);
  const preset = ACCENT_PRESETS.find(item => item.hex === accent);
  const appearance = useResolvedTheme(mode);
  const themeLabel = appearance === 'dark' ? 'Тёмная' : 'Светлая';
  const [accentOpen, setAccentOpen] = useState(false);
  const [hexOpen, setHexOpen] = useState(false);
  const [hexDraft, setHexDraft] = useState<string | null>(null);
  const hexButton = useRef<HTMLButtonElement>(null);
  const hexField = useRef<HTMLInputElement>(null);
  const editorHex = hexDraft ?? accent;
  const editorHexValid = isThemeAccent(editorHex);
  useEffect(() => {
    if (!accentOpen || !hexOpen) return;
    hexField.current?.focus();
    hexField.current?.select();
  }, [accentOpen, hexOpen]);

  function editHex(text: string) {
    setHexDraft(text);
    if (isThemeAccent(text)) changeAccent(text);
  }
  const picker = useRef<HTMLInputElement>(null);
  const accentRevision = useRef(0);

  function changeAccent(color: string) {
    if (!isThemeAccent(color) || disabled) return;
    const next = color.toLowerCase();
    setDraft({ value: next, saved: savedAccent });
    const revision = ++accentRevision.current;
    const completion = onChange({ themeAccent: next });
    if (completion) {
      setPendingAccent(next);
      void completion.then(saved => {
        if (revision !== accentRevision.current) return;
        setPendingAccent(undefined);
        if (!saved) { setDraft(null); setHexDraft(null); }
      });
    }
  }

  // Preview native picker input while dragging, and persist the final native change once.
  const commitPicker = useEffectEvent((event: Event) => changeAccent((event.target as HTMLInputElement).value));
  useEffect(() => {
    const input = picker.current;
    const commit = (event: Event) => commitPicker(event);
    input?.addEventListener('change', commit);
    return () => input?.removeEventListener('change', commit);
  }, [accentOpen]);

  const swatches = <div className="web-theme-swatches" role="group" aria-label="Готовые цвета">
    {ACCENT_PRESETS.map(item => <label className="web-theme-swatch-option" key={item.id}>
      <input type="radio" name={id + '-accent'} value={item.hex} checked={accent === item.hex} aria-label={item.name}
        data-testid={legacySwatchTestIds[item.id] ?? 'accent-' + item.id} onChange={() => { setHexDraft(null); changeAccent(item.hex); }} />
      <span className="web-theme-swatch" style={{ backgroundColor: item.hex, color: accentForeground(item.hex) }} aria-hidden="true">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
          <path d="m5 12 4 4L19 6" />
        </svg>
      </span>
    </label>)}
  </div>;

  const colorInput = <input ref={picker} type="color" value={accent} onChange={event => {
    setHexDraft(null);
    setDraft({ value: event.currentTarget.value, saved: savedAccent });
  }} />;

  return <section className="web-theme-settings" aria-label="Оформление" data-testid="web-theme-settings">
      <fieldset className="web-theme-controls" disabled={disabled}>
        <legend className="sr-only">Тема</legend>
        <div className="web-theme-row">
          <span><strong>Тема</strong><small>{themeLabel}</small></span>
          <button type="button" role="switch" aria-label="Тёмная тема" aria-checked={appearance === 'dark'}
            className="web-theme-toggle" data-testid="appearance-toggle"
            onClick={event => onModeChange?.(appearance === 'dark' ? 'light' : 'dark', event.currentTarget)}>
            <span className="web-theme-toggle-thumb">
              <svg className="web-theme-sun" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true">
                <circle cx="12" cy="12" r="4" />
                <path d="M12 2v2m0 16v2M2 12h2m16 0h2M4.93 4.93l1.42 1.42m11.3 11.3 1.42 1.42m0-14.14-1.42 1.42m-11.3 11.3-1.42 1.42" />
              </svg>
              <svg className="web-theme-moon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" aria-hidden="true">
                <path d="M20.7 14.15A9 9 0 0 1 9.85 3.3 9 9 0 1 0 20.7 14.15Z" />
              </svg>
            </span>
          </button>
        </div>
      </fieldset>
      <fieldset className="web-theme-controls" disabled={disabled}>
        <legend className="sr-only">Цвет акцента</legend>
        <button type="button" className="web-theme-row web-theme-editor" data-testid="accent-editor"
          aria-expanded={accentOpen} aria-controls={accentOpen ? id + '-accent-panel' : undefined}
          onClick={() => {
            if (accentOpen) { setHexOpen(false); setHexDraft(null); }
            setAccentOpen(!accentOpen);
          }}>
          <strong>Цвет акцента</strong>
          <span className="web-theme-current-accent">
            <span className="web-theme-swatch" style={{ backgroundColor: accent }} aria-hidden="true" />
            <small>{preset?.name ?? 'Свой цвет'}</small>
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="m6 9 6 6 6-6" />
            </svg>
          </span>
        </button>
        {accentOpen && <div className="web-theme-accent-panel" id={id + '-accent-panel'}>
          {swatches}
          <div className="web-theme-accent-tools">
            <label className="web-theme-rainbow">
              <span className="sr-only">Свой цвет</span>{colorInput}
            </label>
            <button type="button" ref={hexButton} className="web-theme-hex-toggle" aria-label="Ввести HEX"
              aria-expanded={hexOpen} aria-controls={hexOpen ? id + '-hex-field' : undefined}
              onClick={() => { setHexOpen(!hexOpen); setHexDraft(null); }}># HEX</button>
            {hexOpen && <input id={id + '-hex-field'} className="web-theme-hex-field" ref={hexField} type="text"
              value={editorHex} aria-label="HEX" autoComplete="off" autoCapitalize="off" spellCheck={false}
              aria-invalid={!editorHexValid} aria-describedby={!editorHexValid ? id + '-hex-error' : undefined}
              onChange={event => editHex(event.currentTarget.value)}
              onPaste={event => {
                const pasted = event.clipboardData.getData('text').trim();
                event.preventDefault();
                editHex(/^[0-9a-f]{6}$/i.test(pasted) ? '#' + pasted : pasted);
              }}
              onKeyDown={event => {
                if (event.key !== 'Escape') return;
                event.stopPropagation();
                setHexDraft(null);
                setHexOpen(false);
                hexButton.current?.focus();
              }} />}
          </div>
          {hexOpen && !editorHexValid && <p id={id + '-hex-error'} className="web-theme-hex-error">Введи цвет в формате #RRGGBB.</p>}
        </div>}
      </fieldset>
  </section>;
}
