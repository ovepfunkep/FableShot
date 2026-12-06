import { useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { appStorage, FATIGUE_DATA_KEY } from './app-storage.ts';
import { BottomSheet } from './BottomSheet.tsx';
import type { FatigueComparison } from './fatigue-analysis.ts';
import { createFatigueSessionStore, createFatigueStorageAdapter } from './fatigue-session.ts';
import { fatigueIllustrationUrl } from './fatigue-illustration.ts';
import './fatigue.css';

const sessions = createFatigueSessionStore(createFatigueStorageAdapter(appStorage, FATIGUE_DATA_KEY));
export const { recordClose: recordFatigueClose, rememberBreak: rememberFatigueBreak } = sessions;

export function useFatigueSession(id: string | null) {
  return useSyncExternalStore(sessions.subscribe, () => id ? sessions.read(id) : null);
}

const illustrationUrl = fatigueIllustrationUrl;
const number = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 1 });
const title = 'Даже стрелам нужен отдых';

function FatigueIllustration({ src }: { src: string | null }) {
  const [failed, setFailed] = useState(false);
  return src && !failed ? <div className="fatigue-illustration" aria-hidden="true">
    <img src={src} alt="" onError={() => setFailed(true)} />
  </div> : null;
}

export function FatigueNotice({ entryId, event, animations }: { entryId: string; event: FatigueComparison; animations: boolean }) {
  const button = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  useLayoutEffect(() => {
    if (!sessions.takeEntrance(entryId, animations, window.matchMedia('(prefers-reduced-motion: reduce)').matches)) return;
    button.current?.animate?.([{ opacity: 0, transform: 'scale(.82)' }, { opacity: 1, transform: 'scale(1)' }],
      { duration: 220, easing: 'ease-out' });
  }, [entryId, animations]);

  const dismiss = () => { void sessions.dismiss(entryId); };
  const { base, recent, relativeChangePercent } = event;
  return <>
    <button ref={button} className="icon-button fatigue-button" type="button" aria-label="Признаки утомления"
      aria-haspopup="dialog" aria-expanded={open} data-testid="fatigue-indicator" onClick={() => setOpen(true)}>
      <svg width="26" height="26" viewBox="0 0 26 26" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true">
        <rect x="2.5" y="7.5" width="18.5" height="11" rx="2.5" />
        <path d="M23.5 11v4" strokeLinecap="round" />
        <rect x="5.5" y="10.5" width="4" height="5" rx=".8" fill="currentColor" stroke="none" />
      </svg>
    </button>
    {open && <BottomSheet title={title} className="fatigue-sheet" tag="fatigue-notice" onClose={dismiss} handleOnly>
      <FatigueIllustration src={illustrationUrl} />
      <h2 className="fatigue-title">{title}</h2>
      <p>Последние несколько серий твои попадания ложатся заметно менее кучно, чем в начале тренировки.</p>
      <p className="fatigue-comparison" data-testid="fatigue-comparison">
        RMS <strong>{number.format(base.rmsMm)} → {number.format(recent.rmsMm)} мм</strong>
        {relativeChangePercent !== null && <span>+{number.format(relativeChangePercent)} %</span>}
      </p>
      <p>Это может быть признаком усталости. Если становится сложно сохранять технику, лучше немного отдохнуть или завершить тренировку.</p>
      <button type="button" className="primary fatigue-understood" onClick={dismiss}>Понятно</button>
    </BottomSheet>}
  </>;
}
