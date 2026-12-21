import { useState } from 'react';
import { SeriesPhotoSwitch, SeriesPhotoView } from './SeriesPhotoView.tsx';
import { BottomSheet } from './BottomSheet.tsx';
import { PracticeSwitch, useTrainingPreferences } from './TrainingPreferences.tsx';
import { bestSeries, galleryItems, galleryStorage, formatPhotoBytes, seriesStanding, galleryEnabled, autoLikeEnabled, autoDeleteEnabled } from './gallery.ts';
import type { GalleryItem } from './gallery.ts';
import type { DiaryEntry } from './persistence.ts';
import { formatAverage } from './preferences.ts';
import type { Series } from './practice.ts';
import { getTargetProfile, summarize, zoneColor, spotOffsets, spotPoint, targetMapMinimum } from './target.ts';
import './gallery.css';

export function PhotoHeart({ liked, onClick, disabled }: { liked: boolean; onClick: () => void; disabled?: boolean }) {
  return <button type="button" className="icon-button gallery-heart" aria-label={liked ? 'Убрать лайк' : 'Сохранить в галерею'}
    aria-pressed={liked} disabled={disabled} onClick={onClick}><svg viewBox="0 0 24 24" width="24" height="24" fill={liked ? 'currentColor' : 'none'} stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round"><path d="M12 21 3.8 12.8A5.2 5.2 0 0 1 11.2 5.5l.8.8.8-.8a5.2 5.2 0 0 1 7.4 7.3Z"/></svg></button>;
}
function TargetPicture({ series }: { series: Series }) {
  const profile = getTargetProfile(series.conditions.targetProfileId);
  if (!profile) return null;
  const extent = targetMapMinimum(profile);
  const width = profile.vertical ? 2.3 : extent * 2;
  const radius = (series.conditions.equipment?.arrows.diameterMm ?? 6) / series.conditions.targetDiameterMm;
  return <svg className="gallery-target" viewBox={` ${-width / 2} ${-extent} ${width} ${extent * 2}`} role="img" aria-label="Мишень серии">
    {spotOffsets(profile).map(offset => <g key={offset}>{[...profile.zones].reverse().map(zone => <circle key={zone.code} cy={offset} r={zone.outerRadius} fill={zoneColor(zone.points)} stroke="#48483d" strokeWidth=".004" />)}</g>)}
    {series.shots.map((shot, i) => {
      const point = shot.point ?? shot.missPoint;
      if (!point) return null;
      const p = spotPoint(point, shot.spot);
      return <circle key={i} cx={p.x} cy={p.y} r={Math.max(radius,.014)} fill="#252727" stroke="#fff" strokeWidth=".006"/>;
    })}
  </svg>;
}
export function PhotoViewSwitch({ photo, onPhoto }: { photo: boolean; onPhoto: (photo: boolean) => void }) {
  return <div className="gallery-segments" aria-label="Вид серии">
    <button type="button" aria-pressed={photo} onClick={() => onPhoto(true)}>Фото</button>
    <button type="button" aria-pressed={!photo} onClick={() => onPhoto(false)}>Мишень</button>
  </div>;
}
type Like = (entryId: string, seriesId: number) => void;
function GalleryCard({ item, entries, best, onLike, onOpen, showPhoto }: { item: GalleryItem; entries: readonly DiaryEntry[]; best?: boolean; onLike?: Like; onOpen?: () => void; showPhoto?: boolean }) {
  const { preferences } = useTrainingPreferences();
  const [photo, setPhoto] = useState(true);
  const [photoView, setPhotoView] = useState<'original' | 'processed'>('processed');
  const viewPhoto = showPhoto ?? photo;
  const result = summarize(item.series.shots);
  const standing = seriesStanding(item, entries);
  const tens = item.series.shots.filter(shot => shot.points === 10).length;
  return <article className={best ? "gallery-card best-series-card" : "gallery-card"} data-testid={best ? 'gallery-best-series' : 'gallery-card'}>
    <header><div><strong>{best ? 'Лучшая серия' : `Раунд ${item.roundNumber} · серия ${item.seriesNumber}`}</strong>
      <small>{best ? `Раунд ${item.roundNumber} · серия ${item.seriesNumber}` : item.entry.localDate ?? new Date(item.entry.startedAt).toLocaleDateString('ru-RU')}</small></div>
      {item.photo && onLike && <PhotoHeart liked={item.photo.liked} onClick={() => onLike(item.entry.id,item.series.id)} />}</header>
    <button className="gallery-picture" type="button" disabled={!onOpen} onClick={onOpen} aria-label="Открыть серию">
      {item.photo && viewPhoto ? <SeriesPhotoView photo={item.photo} shots={item.series.shots} view={best ? photoView : 'processed'} hideScores={preferences.hideScores}/> : <TargetPicture series={item.series}/>}
    </button>
    {item.photo && showPhoto === undefined && (best && item.photo.geometry
      ? <SeriesPhotoSwitch mode={photo ? photoView : 'target'} onMode={mode => {
          setPhoto(mode !== 'target');
          if (mode !== 'target') setPhotoView(mode);
        }}/>
      : <PhotoViewSwitch photo={photo} onPhoto={setPhoto}/>)}
    {best ? <dl className="best-series-values">
      <div><dt>Очки</dt><dd>{result.points}<small>/{result.maximum}</small></dd></div>
      <div><dt>Средний</dt><dd>{formatAverage(result.average,preferences.averageHundredths)}</dd></div>
      <div><dt>За всё время</dt><dd>Топ {standing.rank}<small> из {standing.total}</small></dd></div>
    </dl> : <><div className="gallery-result"><strong>{result.points}<small>/{result.maximum}</small></strong><span>Топ {standing.rank} из {standing.total}</span></div>
    <div className="gallery-detail">Средний {formatAverage(result.average,preferences.averageHundredths)} · Десятки {tens}/{item.series.shots.length}</div>
    <small>{standing.gap ? `До рекорда: ${standing.gap} очк.` : 'Лучший результат'} · {item.series.conditions.distanceMeters} м · {item.series.conditions.targetDiameterMm / 10} см</small></>}
  </article>;
}
export function BestSeriesCard({ entry, entries, onLike, onOpen, showStoredPhoto = true }: { entry: DiaryEntry; entries: readonly DiaryEntry[]; onLike?: Like; onOpen: (seriesId: number) => void; showStoredPhoto?: boolean }) {
  const item = bestSeries(entry);
  return entry.practice.savedAt !== null && item ? <GalleryCard item={showStoredPhoto ? item : { ...item, photo: undefined }} entries={entries} best onLike={onLike} onOpen={entry.deletedAt ? undefined : () => onOpen(item.series.id)}/> : null;
}
export function GalleryScreen({ entries, onLike, onOpen }: { entries: readonly DiaryEntry[]; onLike: Like; onOpen: (entry: DiaryEntry, seriesId: number) => void }) {
  const [filter,setFilter] = useState<'best'|'liked'|'all'>('liked');
  const [photo,setPhoto] = useState(true);
  const items = galleryItems(entries,filter);
  return <div className="gallery-page" data-testid="gallery-screen">
    <div className="gallery-segments" aria-label="Фильтр фотографий">
      {(['best','liked','all'] as const).map(key => <button type="button" key={key} aria-pressed={filter===key} onClick={() => setFilter(key)}>{key==='best'?'Лучшие':key==='liked'?'Лайкнутые':'Все'}</button>)}
    </div>
    <PhotoViewSwitch photo={photo} onPhoto={setPhoto}/>
    {!items.length && <p className="gallery-empty">{filter === 'liked' && galleryItems(entries,'all').length
      ? 'Нет избранных снимков. Открой «Все» и отметь нужные кадры сердечком.'
      : filter === 'best' && galleryItems(entries,'all').length
      ? 'Пока нет сохранённых снимков лучших серий завершённых тренировок.'
      : 'Здесь появятся снимки твоих серий. Сканируй мишень и отмечай любимые кадры сердечком.'}</p>}
    <div className="gallery-list">{items.map(item => <GalleryCard key={item.entry.id+':'+item.series.id} item={item} entries={entries} showPhoto={photo} onLike={onLike} onOpen={() => onOpen(item.entry,item.series.id)}/>)}</div>
  </div>;
}
export function GallerySettings({ entries, onClean }: { entries: readonly DiaryEntry[]; onClean: () => Promise<boolean> }) {
  const { preferences, patch, readable, error: preferencesError } = useTrainingPreferences();
  const [savingSetting,setSavingSetting] = useState(false);
  async function changeSetting(value: Parameters<typeof patch>[0]) {
    setSavingSetting(true);
    try { await patch(value); } finally { setSavingSetting(false); }
  }
  const storage = galleryStorage(entries);
  const [confirm,setConfirm] = useState(false);
  const [busy,setBusy] = useState(false);
  const [error,setError] = useState(false);
  const enabled = galleryEnabled(preferences);
  return <section className="gallery-settings" data-testid="gallery-settings">
    <h3>Фотографии тренировок</h3>
    <div className="gallery-setting"><PracticeSwitch title="Сохранять фотографии" testId="gallery-setting-enabled" checked={enabled} disabled={!readable || savingSetting} onChange={value => void changeSetting({galleryEnabled:value})}/><small>Отключение останавливает сохранение и автоочистку; не влияет на Vision.</small></div>
    <div className="gallery-setting"><PracticeSwitch title="Лайк лучшей серии" testId="gallery-setting-autolike" checked={autoLikeEnabled(preferences)} disabled={!readable || !enabled || savingSetting} onChange={value => void changeSetting({galleryAutoLike:value})}/><small>Автоматически сохранять лучший кадр после тренировки.</small></div>
    <div className="gallery-setting"><PracticeSwitch title="Автоудаление" testId="gallery-setting-autodelete" checked={autoDeleteEnabled(preferences)} disabled={!readable || !enabled || savingSetting} onChange={value => void changeSetting({galleryAutoDelete:value})}/><small>Нелайкнутые фото удаляются через 7 дней после тренировки.</small></div>
    {preferencesError && <p className="preferences-error" role="alert">{preferencesError}</p>}
    {!autoDeleteEnabled(preferences) && <p className="gallery-warning">При хранении всех снимков приложение может занимать сотни мегабайт в год. Резервные копии тоже будут больше.</p>}
    <dl><div><dt>Лайкнутые · {storage.liked}</dt><dd>{formatPhotoBytes(storage.likedBytes)}</dd></div><div><dt>Остальные · {storage.unliked}</dt><dd>{formatPhotoBytes(storage.unlikedBytes)}</dd></div></dl>
    <button type="button" className="gallery-delete" disabled={!storage.unliked} onClick={() => {setError(false);setConfirm(true)}}>Удалить нелайкнутые фото</button>
    {confirm && <BottomSheet title="Удалить нелайкнутые снимки?" onClose={() => {if(!busy)setConfirm(false)}}>
      <p>Будет удалено {storage.unliked} фото ({formatPhotoBytes(storage.unlikedBytes)}). Лайки, очки и координаты останутся.</p>
      <button type="button" className="primary" disabled={busy} onClick={async()=>{setBusy(true);try{if(await onClean())setConfirm(false);else setError(true)}finally{setBusy(false)}}}>Удалить</button>
      {error && <p role="alert">Не удалось удалить фотографии.</p>}
    </BottomSheet>}
  </section>;
}
export function GalleryGuide({ onClose }: { onClose: () => void }) {
  const { preferences } = useTrainingPreferences();
  return <BottomSheet title="Первый кадр в рамочку!" onClose={onClose}>
    <p>Любимые снимки теперь в Галерее. Сердечко защищает кадр от автоудаления.</p>
    <p>{autoDeleteEnabled(preferences) ? 'Остальные снимки хранятся неделю после тренировки.' : 'Автоудаление выключено — остальные снимки тоже сохраняются.'} Лайк можно поставить или убрать в любой момент.</p>
    <p>Автоматический лайк лучшей серии, очистку и сохранение фото можно настроить отдельно в разделе «Данные и резервные копии».</p>
    <button type="button" className="primary" onClick={onClose}>Понятно</button>
  </BottomSheet>;
}
