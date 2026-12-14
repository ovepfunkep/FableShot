import { useState } from 'react';
import type { ComponentProps, ReactNode } from 'react';
import qrCode from 'qrcode-generator';
import { BottomSheet } from './BottomSheet.tsx';
import { Icon } from './TrainingChrome.tsx';
import './settings-screen.css';

export const settingsSections = [
  { id: 'appearance', title: 'Внешний вид', icon: 'spark' },
  { id: 'training', title: 'Ввод попаданий', icon: 'target' },
  { id: 'motion', title: 'Анимации и отклик', icon: 'motion' },
  { id: 'notifications', title: 'Уведомления и подсказки', icon: 'bell' },
  { id: 'statistics', title: 'Статистика', icon: 'stats' },
  { id: 'behavior', title: 'Поведение приложения', icon: 'settings' },
  { id: 'data', title: 'Данные и резервные копии', icon: 'download' },
  { id: 'help', title: 'Помощь', icon: 'help' },
] as const;

export type SettingsSection = typeof settingsSections[number]['id'] | 'about';

export function settingsParent(section: SettingsSection | null): SettingsSection | null {
  return section === 'about' ? 'help' : null;
}
const paths = {
  spark: 'm12 2 2.5 7.5L22 12l-7.5 2.5L12 22l-2.5-7.5L2 12l7.5-2.5L12 2Z',
  motion: 'M2 12h4l3-7 5 14 3-7h5',
  download: 'M12 3v12m-5-5 5 5 5-5M4 15v6h16v-6',
  qr: 'M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h3v3h-3zM21 14v3h-2M14 21h3m4-2v2h-2',
  copy: 'M8 8h13v13H8zM16 8V3H3v13h5',
  about: 'M12 3a9 9 0 1 1 0 18 9 9 0 0 1 0-18Zm0 8v6m0-10h.01',
  archive: 'M3 4h18v5H3zM5 9v11h14V9m-9 4h4',
  book: 'M12 6v15M3 4h4a5 5 0 0 1 5 2 5 5 0 0 1 5-2h4v14h-4a6 6 0 0 0-5 3 6 6 0 0 0-5-3H3Z',
  code: 'm8 6-6 6 6 6m8-12 6 6-6 6m-3-15-2 18',
  send: 'm3 10 18-6-5 16-4-6-4 3 1-6m3 3 5-6',
  heart: 'M12 21 4 13a5 5 0 1 1 8-6 5 5 0 1 1 8 6Z',
  external: 'M13 4h7v7m0-7-9 9m6 0v7H4V7h7',
  bell: 'M18 8a6 6 0 0 0-12 0c0 5-2 6-2 8h16c0-2-2-3-2-8m-8 12a2 2 0 0 0 4 0',
} as const;
type CustomIcon = keyof typeof paths;
type SettingsIcon = CustomIcon | ComponentProps<typeof Icon>['name'];

function isCustomIcon(name: SettingsIcon): name is CustomIcon { return Object.hasOwn(paths, name); }

function SectionGlyph({ name }: { name: SettingsIcon }) {
  if (!isCustomIcon(name)) return <Icon name={name} />;
  return <svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" strokeWidth="1.8"
    strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={paths[name]} /></svg>;
}

export function SettingsAction({ icon, children, tone, ...props }: {
  icon: SettingsIcon;
  children: ReactNode;
  tone?: 'danger';
} & ({ href: string } | Pick<ComponentProps<'button'>, 'onClick' | 'disabled' | 'aria-haspopup'> & { 'data-testid'?: string })) {
  const content = <>
    <span className="settings-glyph"><SectionGlyph name={icon} /></span>
    <span className="settings-action-label">{children}</span>
    {!tone && <SectionGlyph name={'href' in props ? 'external' : 'right'} />}
  </>;
  if ('href' in props) return <a className="settings-entry" href={props.href} target="_blank" rel="noreferrer">{content}</a>;
  return <button type="button" className="settings-entry" data-tone={tone} {...props}>{content}</button>;
}

export function SettingsScreen({ section, onSection, onBack, appearance, motion, training, statistics, behavior, data, notifications, help, about, children }: {
  section: SettingsSection | null;
  onSection: (section: SettingsSection | null) => void;
  onBack: () => void;
  appearance: ReactNode;
  motion: ReactNode;
  training: ReactNode;
  statistics: ReactNode;
  data: ReactNode;
  notifications: ReactNode;
  behavior: ReactNode;
  help: ReactNode;
  about?: ReactNode;
  children?: ReactNode;
}) {
  const [shareOpen, setShareOpen] = useState(false);
  const title = section === 'about' ? 'О приложении' : settingsSections.find(item => item.id === section)?.title;
  const content = { appearance, motion, training, statistics, behavior, data, notifications, help, about };
  return <main className="conditions-page settings-page" data-testid="settings-screen" data-section={section ?? 'root'}>
    <header className="topbar">
      <button type="button" className="icon-button" aria-label="Назад" onClick={() => section ? onSection(settingsParent(section)) : onBack()}><Icon name="back" /></button>
      <h1>{title ?? 'Настройки'}</h1>
    </header>
    <div className="conditions-content settings-content" key={section ?? 'root'}>
      {section ? content[section] : <>
        <SettingsAction icon="qr" data-testid="settings-share-app" aria-haspopup="dialog" onClick={() => setShareOpen(true)}>Поделиться ссылкой на установку</SettingsAction>
        <nav className="settings-entries" aria-label="Разделы настроек">
          {settingsSections.map(item => <SettingsAction key={item.id} icon={item.icon} data-testid={`settings-${item.id}`}
            onClick={() => onSection(item.id)}>{item.title}</SettingsAction>)}
        </nav>
      </>}
    </div>
    {children}
    {section === null && shareOpen && <DownloadAppSheet onClose={() => setShareOpen(false)} />}
  </main>;
}

const downloadPage = 'https://github.com/ovepfunkep/FableShot/releases/latest';

function DownloadAppSheet({ onClose }: { onClose: () => void }) {
  const [copyStatus, setCopyStatus] = useState<'idle' | 'copied' | 'failed'>('idle');
  async function copyLink() {
    try {
      await navigator.clipboard.writeText(downloadPage);
      setCopyStatus('copied');
    } catch {
      setCopyStatus('failed');
    }
  }
  const [qr] = useState(() => {
    const code = qrCode(0, 'M');
    code.addData(downloadPage);
    code.make();
    return code.createDataURL(6, 24);
  });
  return <BottomSheet title="Поделиться ссылкой на установку" tag="settings-download-qr" onClose={onClose}
    headerAction={<button type="button" className="icon-button settings-install-copy"
      aria-label="Копировать ссылку" title="Копировать ссылку" data-testid="settings-copy-install-link"
      onClick={() => void copyLink()}>
      {copyStatus === 'copied' ? <Icon name="check" /> : <SectionGlyph name="copy" />}
    </button>}>
    <div className="settings-download-qr">
      <img src={qr} alt="QR-код страницы загрузки FableShot" />
      <span className={copyStatus === 'failed' ? 'settings-copy-error' : 'settings-copy-status'} role="status">
        {copyStatus === 'copied' ? 'Ссылка скопирована' : copyStatus === 'failed' ? 'Не удалось скопировать ссылку. Попробуйте ещё раз.' : ''}
      </span>
    </div>
  </BottomSheet>;
}
