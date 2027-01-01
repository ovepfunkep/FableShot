import { stageSource } from './native-source-store.ts';
import { useMemo, useRef, useState } from 'react';
import { BottomSheet } from './BottomSheet.tsx';
import { Icon } from './TrainingChrome.tsx';
import { emptyTournamentStart, isTournament, tournamentTitle, type Tournament } from './tournaments.ts';
import { isoDate, labels, norm, readTournamentPDF, type TournamentPDF } from './tournament-pdf.ts';
import { attachBook, bookData, personKey, resolvePerson, sourceOrder, type Identity } from './tournament-book.ts';

export function ImportButton({
  onFiles,
  caption = 'Импорт PDF',
}: {
  onFiles: (files: File[]) => void;
  caption?: string;
}) {
  const ref = useRef<HTMLInputElement>(null);
  return (
    <>
      <button type="button" className="cup-import" onClick={() => ref.current?.click()}>
        <Icon name="download" />
        {caption}
      </button>
      <input
        hidden
        ref={ref}
        type="file"
        multiple
        accept=".pdf,application/pdf"
        aria-label="PDF соревнования"
        onChange={(e) => {
          const files = Array.from(e.currentTarget.files ?? []);
          e.currentTarget.value = '';
          if (files.length) onFiles(files);
        }}
      />
    </>
  );
}
export function FileReview({
  identity,
  files,
  events,
  draft,
  inForm,
  onClose,
  onApply,
}: {
  identity?: Identity;
  inForm?: boolean;
  files: File[];
  events: readonly Tournament[];
  draft?: Tournament;
  onClose: () => void;
  onApply: (t: Tournament) => Promise<boolean>;
}) {
  const [parsed, setParsed] = useState<TournamentPDF[]>([]);
  const [read, setRead] = useState(0),
    [saving, setSaving] = useState(false),
    [error, setError] = useState('');
  const [forced, setForced] = useState<string>(),
    [who, setWho] = useState<Identity>(),
    [query, setQuery] = useState('');
  const [start, setStart] = useState<string>(),
    [ignore, setIgnore] = useState(false),
    [override, changeKind] = useState<Record<string, 'warm' | 'draw'>>({});
  const [lookup, setLookup] = useState(!files.length);
  const [empty] = useState(() => emptyTournamentStart());
  const [uid] = useState(() => crypto.randomUUID());
  const [failures, setFailures] = useState<string[]>([]);
  useRead(files, setParsed, setRead, setFailures);
  const sources = useMemo(
    () => parsed.map((d) => (override[d.hash] ? { ...d, kind: override[d.hash] } : d)),
    [parsed, override],
  );
  const doc = sources[0] ?? (!files.length ? draft?.book?.docs[0] : undefined);
  const stored = events.find((t) => t.book?.docs[0].key === doc?.key && !!t.book);
  const base = draft ?? stored ?? events.find((t) => t.id === forced);
  const different =
    !!(base?.book && base.book.docs[0].key !== doc?.key) || !!(draft && stored && stored.id !== draft.id);
  const choices = events.filter((t) => !t.book);
  const previous = base?.book;
  const docs = useMemo(
    () => [...new Map([...sources, ...(previous?.docs || [])].map((d) => [d.hash, d])).values()].sort(sourceOrder),
    [sources, previous],
  );
  const data = useMemo(() => bookData(docs), [docs]);
  const last = events
    .map((t) => t.book)
    .filter((b) => b?.identity && b.picked)
    .sort((a, b) => b!.picked! - a!.picked!)[0];
  const remembered = previous?.identity ?? identity ?? last?.identity;
  const me = ignore ? undefined : resolvePerson(data.people, who ?? remembered, !previous?.identity && !who);
  const candidates = useMemo(
    () =>
      data.people.filter((p) => norm(p.name).includes(norm(query))).sort((a, b) => a.name.localeCompare(b.name, 'ru')),
    [data, query],
  );
  const selected =
    start ??
    base?.starts.find((s) => s.id === previous?.start)?.id ??
    (base?.starts.length === 1 ? base.starts[0]?.id : !base ? empty.id : undefined);
  const added = docs.length - (previous?.docs.length || 0);
  const busy = read < files.length;
  const mixed = sources.some((d) => d.key !== doc?.key);
  const backfill = sources.some(s => previous?.docs.some(d => d.hash === s.hash && !d.original));
  const duplicate = !backfill && !added && !who && !!previous && !!previous.identity && !!files.length;
  const [adjustDates, setAdjustDates] = useState(
    !!draft &&
      !events.some((e) => e.id === draft.id) &&
      !draft.to &&
      draft.from === new Intl.DateTimeFormat('sv-SE').format(new Date()),
  );
  async function save() {
    if (!doc || busy || saving || different || mixed) return;
    setSaving(true);
    setError('');
    try {
      const item: Tournament = base ?? {
        id: uid,
        title: '',
        from: isoDate(doc.from),
        to: isoDate(doc.to),
        venue: '',
        note: '',
        protocol: '',
        starts: [{ ...empty, status: 'planned' }],
      };
      const target = selected === 'new' ? empty.id : selected;
      const prepared = attachBook(
        {
          ...item,
          ...(adjustDates ? { from: isoDate(doc.from), to: isoDate(doc.to) } : {}),
          starts: selected === 'new' ? [...item.starts, empty] : item.starts,
        },
        sources.length ? sources : docs,
        me ?? previous?.identity,
        target,
        who && !ignore ? Date.now() : previous?.picked,
      );
      if (!isTournament(prepared))
        throw Error('Проверьте даты, число участников и выбранный старт. Ничего не изменено.');
      if (await onApply(prepared)) onClose();
      else setError('Не удалось сохранить турнир. Проверьте свободное место.');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Не удалось применить документы');
    } finally {
      setSaving(false);
    }
  }
  return (
    <BottomSheet
      title={busy ? 'Читаю PDF' : base ? 'Обновить турнир' : 'Импорт турнира'}
      onClose={onClose}
      onDismissRequest={() => !saving}
      startAtTop
      tag="cup-file-review"
    >
      <div className="cup-data">
        {busy ? (
          <>
            <p role="status">
              {read + 1} из {files.length} · {files[read]?.name}
            </p>
            <progress max={files.length} value={read} />
          </>
        ) : (
          <>
            {!!failures.length && (
              <div role="alert">
                {failures.map((s, i) => (
                  <p key={i}>{s}</p>
                ))}
              </div>
            )}
            {doc && (
              <>
                <small>
                  {doc.from} — {doc.to} · ЕКП {doc.ekp}
                </small>
                <h2>{doc.title}</h2>
                <p>{doc.venue}</p>
                {base?.title && base.title !== doc.title && <p>В дневнике · {base.title}</p>}
                {different || mixed ? (
                  <p role="alert">
                    У документов разные номера ЕКП или даты, либо этот протокол уже есть в другом турнире. Откройте
                    нужный турнир отдельно.
                  </p>
                ) : (
                  <>
                    {!draft && !stored && !!choices.length && (
                      <label>
                        Куда добавить
                        <select
                          value={forced ?? ''}
                          onChange={(e) => {
                            setForced(e.target.value);
                            setStart(undefined);
                            setAdjustDates(false);
                          }}
                        >
                          <option value="">Создать турнир</option>
                          {choices.map((t) => (
                            <option key={t.id} value={t.id}>
                              {tournamentTitle(t)} · {t.from}
                            </option>
                          ))}
                        </select>
                      </label>
                    )}
                    {base && !previous && (base.from !== isoDate(doc.from) || base.to !== isoDate(doc.to)) && (
                      <label className="cup-check">
                        <input
                          type="checkbox"
                          checked={adjustDates}
                          onChange={(e) => setAdjustDates(e.target.checked)}
                        />
                        Использовать даты из протокола вместо {base.from}
                      </label>
                    )}
                    <div className="cup-numbers">
                      <span>
                        <b>{data.people.length}</b>Спортсмены
                      </span>
                      <span>
                        <b>{data.people.filter((a) => a.q).length}</b>Квалификация
                      </span>
                      <span>
                        <b>{data.grids.reduce((n, g) => n + g.matches.filter((m) => !!m.scores).length, 0)}</b>Сыграно
                      </span>
                    </div>
                    {!!files.length && (
                      <details open={sources.some((s) => s.kind === 'draw' || s.kind === 'warm') && sources.length < 4}>
                        <summary>
                          Файлы · {files.length}　Новые · {added}
                        </summary>
                        {sources.map((s, i) => (
                          <div className="cup-source" key={i}>
                            <b>{labels[s.kind]}</b>
                            <small>
                              {s.name} · {s.printed}
                            </small>
                            {previous?.docs.some((x) => x.hash === s.hash) ||
                            sources.some((x, k) => k < i && x.hash === s.hash) ? (
                              <small>Уже добавлен</small>
                            ) : s.kind === 'draw' || s.kind === 'warm' ? (
                              <select
                                aria-label={'Назначение ' + s.name}
                                value={s.kind}
                                onChange={(e) =>
                                  changeKind({ ...override, [s.hash]: e.target.value as 'draw' | 'warm' })
                                }
                              >
                                <option value="draw">Основная стрельба</option>
                                <option value="warm">Пристрелка</option>
                              </select>
                            ) : null}
                            {s.issues.map((v, k) => (
                              <small key={k}>{v}</small>
                            ))}
                          </div>
                        ))}
                      </details>
                    )}
                    {backfill && <p role="status">Сохраним недостающие оригиналы без повторных записей.</p>}
                    {duplicate && <p role="status">Такая редакция уже загружена. Повторных записей не будет.</p>}
                    {me && !lookup ? (
                      <button
                        type="button"
                        className="cup-row"
                        onClick={() => {
                          setLookup(true);
                          setQuery('');
                        }}
                      >
                        <span>
                          <b>{me.name}</b>
                          <small>
                            {me.div} · {me.year ?? 'год не указан'}
                          </small>
                        </span>
                        Изменить
                      </button>
                    ) : !ignore ? (
                      <>
                        <label>
                          Найти себя
                          <input
                            type="search"
                            placeholder="Фамилия или имя"
                            value={query}
                            onChange={(e) => setQuery(e.target.value)}
                          />
                        </label>
                        <div className="cup-picks">
                          {candidates.map((p) => (
                            <button
                              type="button"
                              key={personKey(p)}
                              className="cup-row"
                              onClick={() => {
                                setWho(p);
                                setLookup(false);
                              }}
                            >
                              <span>
                                {p.name}
                                <small>{[p.div, p.year, p.region].filter(Boolean).join(' · ')}</small>
                              </span>
                            </button>
                          ))}
                          {!candidates.length && <p>Нет совпадений</p>}
                        </div>
                        {!previous?.identity ? (
                          <button
                            type="button"
                            className="text-action"
                            onClick={() => {
                              setIgnore(true);
                              setLookup(false);
                            }}
                          >
                            Только протокол, без привязки
                          </button>
                        ) : (
                          !me &&
                          added > 0 && (
                            <button
                              type="button"
                              className="text-action"
                              onClick={() => {
                                setIgnore(true);
                                setLookup(false);
                              }}
                            >
                              Обновить без смены спортсмена
                            </button>
                          )
                        )}
                      </>
                    ) : (
                      <button type="button" className="text-action" onClick={() => setIgnore(false)}>
                        Выбрать себя
                      </button>
                    )}
                    {me && !lookup && (
                      <>
                        <small>
                          {who ? 'Запомню выбор для следующих турниров.' : 'Выбрано по предыдущему протоколу.'}
                        </small>
                        {!!base && !base.starts.some((s) => s.id === previous?.start) && (
                          <label>
                            Мой старт
                            <select value={selected ?? ''} onChange={(e) => setStart(e.target.value)}>
                              <option disabled value="">
                                Выберите старт
                              </option>
                              {base.starts.map((s, i) => (
                                <option key={s.id} value={s.id}>
                                  {s.category || 'Старт ' + (i + 1)}
                                </option>
                              ))}
                              <option value="new">Новый старт</option>
                            </select>
                          </label>
                        )}
                        {base && (
                          <small>
                            Сохраню ручные результаты, заметки и привязки к тренировкам. Более ранние редакции останутся
                            в документах.
                          </small>
                        )}
                      </>
                    )}
                    {error && <p role="alert">{error}</p>}
                    <button
                      type="button"
                      className="primary"
                      disabled={saving || lookup || (!ignore && (!me || !selected)) || duplicate}
                      onClick={() => void save()}
                    >
                      {saving ? 'Сохраняю…' : inForm ? 'Внести в форму' : base ? 'Обновить турнир' : 'Сохранить турнир'}
                    </button>
                  </>
                )}
              </>
            )}
          </>
        )}
      </div>
    </BottomSheet>
  );
}
import { useEffect } from 'react';
function useRead(
  files: File[],
  done: (d: TournamentPDF[]) => void,
  progress: (i: number) => void,
  failed: (s: string[]) => void,
) {
  useEffect(() => {
    let active = true;
    async function run() {
      const result: TournamentPDF[] = [],
        errors: string[] = [];
      if (files.length > 40) {
        failed(['Выберите не более 40 документов за раз.']);
        progress(files.length);
        return;
      }
      for (const [i, file] of files.entries()) {
        if (!active) return;
        try {
          const parsed = await readTournamentPDF(file);
          result.push({...parsed, original: stageSource(file, parsed.hash)});
        } catch (e) {
          errors.push(
            file.name +
              ' · ' +
              (e instanceof Error && /[а-я]/i.test(e.message) ? e.message : 'PDF повреждён или защищён паролем'),
          );
        }
        if (active && i + 1 < files.length) progress(i + 1);
      }
      if (active) {
        failed(errors);
        done(result);
        progress(files.length);
      }
    }
    void Promise.resolve().then(run);
    return () => {
      active = false;
    };
  }, [files, done, progress, failed]);
}
