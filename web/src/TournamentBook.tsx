import { getNativeSource, type NativeSource } from './native-source-store.ts';
import { exportDocument } from './document-export.ts';
import { useMemo, useState } from 'react';
import { BottomSheet } from './BottomSheet.tsx';
import {
  bookData,
  matchesFor,
  personKey,
  resolvePerson,
  sideName,
  type Athlete,
  type BookData,
} from './tournament-book.ts';
import { labels, norm, type Grid, type Bout } from './tournament-pdf.ts';
import type { Tournament } from './tournaments.ts';
import { ImportButton } from './TournamentImport.tsx';

const mark = (a: Athlete) => a.q?.status || String(a.q?.total ?? a.draw?.target ?? a.warm?.target ?? '—');
const desc = (p: Athlete) => [p.year, p.rank && 'Разряд ' + p.rank, p.region].filter(Boolean).join(' · ');
const shortGroup = (s: string) =>
  s.replace('Командные соревнования', 'Команды').replace('Бесприцельный лук', 'Баребоу');
const groupTitle = (s: string) =>
  shortGroup(s).replace(' лук ', ' · ').replace(' Мужчины', ' · мужчины').replace(' Женщины', ' · женщины');
const total = (m: Bout, i: number) =>
  m.scores ? [m.scores[i], m.scores[1 - i]].join(' : ') : m.bye ? 'Проход' : (m.time ?? '—');
function MatchLine({
  g,
  m,
  side = 0,
  personal = false,
  visit,
}: {
  g: Grid;
  m: Bout;
  side?: number;
  personal?: boolean;
  visit: (a: string) => void;
}) {
  const names = [sideName(g, m, side), sideName(g, m, 1 - side)];
  const detail = [m.date, m.time, m.targets?.[side] && 'Щит ' + m.targets[side]].filter(Boolean).join(' · ');
  const title = personal ? names[1] || 'Свободный проход' : names.filter(Boolean).join(' / ') || 'Ждём участников';
  const n = m.series?.[side]?.length ?? 0;
  return (
    <details className="cup-bout">
      <summary>
        <span>
          <small>
            {m.round} {personal && g.div.startsWith('Команд') ? ' · команды' : ''}
          </small>
          {title}
        </span>
        <b>{total(m, side)}</b>
      </summary>
      {detail && <small>{detail}</small>}
      {n > 0 && (
        <div className="cup-ends">
          {Array.from({ length: n }, (_, k) => {
            const a = m.series![side][k],
              b = m.series![1 - side]?.[k];
            return (
              <div key={k} className={a > b ? 'won' : a < b ? 'lost' : ''}>
                <small>{k + 1}</small>
                <strong>{a}</strong>
                <span>{b ?? '—'}</span>
              </div>
            );
          })}
        </div>
      )}
      {m.shoot && (
        <p>
          Перестрелка · {m.shoot[side]} / {m.shoot[1 - side]}
        </p>
      )}
      {names.map(
        (name, j) =>
          name &&
          (g.div.startsWith('Команд') ? (
            <p key={j}>{name}</p>
          ) : (
            <button className="text-action" type="button" key={j} onClick={() => visit(name)}>
              {name} {m.targets?.[side ^ j] && ' · щит ' + m.targets[side ^ j]}
            </button>
          )),
      )}
      <small>Стр. {m.pg}</small>
    </details>
  );
}
function PlayerSheet({ a, data, visit }: { a: Athlete; data: BookData; visit: (name: string) => void }) {
  const q = a.q,
    duels = matchesFor(data, a);
  return (
    <>
      <small>{groupTitle(a.div)}</small>
      <h2>{a.name}</h2>
      <p>{desc(a)}</p>
      {[a.warm, a.draw].map(
        (s, i) =>
          s && (
            <div className="cup-row" key={i}>
              <span>
                {i ? 'Квалификация' : 'Пристрелка'}
                <small>Смена {s.shift}</small>
              </span>
              <b>Щит {s.target}</b>
            </div>
          ),
      )}
      {q && (
        <>
          <div className="cup-numbers">
            <span>
              <b>{q.total ?? q.status}</b>Очки
            </span>
            <span>
              <b>{q.seed ?? '—'}</b>Посев
            </span>
            <span>
              <b>{q.place ?? '—'}</b>Итоговое место
            </span>
          </div>
          {q.total != null && (
            <>
              <div className="cup-row">
                <span>
                  Раунд 1<small>Очки / место</small>
                </span>
                <b>{q.a}</b>
              </div>
              <div className="cup-row">
                <span>
                  Раунд 2<small>Очки / место</small>
                </span>
                <b>{q.b}</b>
              </div>
              <small>
                Десятки · {q.ten ?? '—'}　Девятки · {q.nine ?? '—'} {q.tie}
              </small>
              {q.norm && <p>Норматив в протоколе · {q.norm}</p>}
            </>
          )}
          {q.status && (
            <p>
              {q.status === 'DNS'
                ? 'Не вышел на старт'
                : q.status === 'DNF'
                  ? 'Не завершил стрельбу'
                  : 'Дисквалификация'}
            </p>
          )}
          <small>
            Квалификация · стр. {q.page}
            {q.finalPage ? '　Итоги · стр. ' + q.finalPage : ''}
          </small>
        </>
      )}
      {duels.length > 0 && (
        <>
          <h3>Дуэли</h3>
          {duels.map(({ match, side, grid }) => (
            <MatchLine key={grid.div + match.round} m={match} g={grid} side={side} personal visit={visit} />
          ))}
        </>
      )}
    </>
  );
}
export function TournamentBookView({
  event,
  onClose,
  importFiles,
}: {
  event: Tournament;
  onClose: () => void;
  importFiles: (files: File[]) => void;
}) {
  const book = event.book!,
    data = useMemo(() => bookData(book.docs), [book]),
    d = data.sorted[0],
    me = resolvePerson(data.people, book.identity);
  const [tab, setTab] = useState(me ? 0 : 1),
    [division, select] = useState(me?.div || data.divisions[0]),
    [find, setFind] = useState('');
  const [earlier, showEarlier] = useState(false);
  const [detail, show] = useState<Athlete>(),
    [all, allGroups] = useState(false),
    [round, stage] = useState('');
  const group = data.grids.find((g) => g.div === division);
  const teams = division.startsWith('Командные');
  const complete = data.sorted.find((s) => s.kind === 'final' || s.kind === 'qual');
  const assigned = (a: Athlete) => !a.q && !!complete?.qual.some((q) => q.div === a.div);
  const scoped = data.people.filter((a) => (a.div === division || all) && norm(a.name).includes(norm(find)));
  const list = scoped
    .filter((a) => earlier || !assigned(a) || find.trim())
    .sort(
      (a, b) =>
        Number(b.div === division) - Number(a.div === division) ||
        (a.q?.seed ?? a.seed ?? 999) - (b.q?.seed ?? b.seed ?? 999) ||
        a.name.localeCompare(b.name, 'ru'),
    );
  function visit(name: string, div: string) {
    const candidates = data.people.filter((a) => norm(a.name) === norm(name) && a.div === div);
    if (candidates.length === 1) show(candidates[0]);
    else {
      setFind(name);
      allGroups(true);
      show(undefined);
      setTab(1);
    }
  }
  const divisions = [...new Set([...data.divisions, ...data.teams.map((t) => t.div)])];
  return (
    <BottomSheet
      title={tab === 0 ? 'Мой старт' : tab === 3 ? 'Документы' : 'Протокол'}
      onClose={onClose}
      startAtTop
      tag="cup-browser"
    >
      <div className="cup-data">
        <div className="cup-tabs">
          {['Я', 'Участники', 'Сетка', 'Файлы'].map((t, i) => (
            <button type="button" key={t} aria-pressed={tab === i} onClick={() => setTab(i)}>
              {t}
            </button>
          ))}
        </div>
        {tab === 0 &&
          (me ? (
            <>
              <PlayerSheet a={me} data={data} visit={(n) => visit(n, me.div)} />
              <button type="button" className="text-action" onClick={() => importFiles([])}>
                Сменить спортсмена
              </button>
            </>
          ) : (
            <button type="button" className="primary" onClick={() => importFiles([])}>
              Выбрать себя
            </button>
          ))}
        {(tab === 1 || tab === 2) && (
          <select
            aria-label="Дивизион и категория"
            value={division}
            onChange={(e) => {
              select(e.target.value);
              stage('');
              allGroups(false);
              setFind('');
            }}
          >
            {divisions.map((v) => (
              <option key={v} value={v}>
                {groupTitle(v)}
              </option>
            ))}
          </select>
        )}
        {tab === 1 &&
          (teams ? (
            data.teams
              .filter((t) => t.div === division)
              .map((t) => (
                <details key={t.seed} className="cup-bout">
                  <summary>
                    <span>
                      {t.name}
                      <small>
                        Посев {t.seed} · место {t.place ?? '—'}
                      </small>
                    </span>
                    <b>{t.points}</b>
                  </summary>
                  <small>
                    Десятки · {t.ten ?? '—'}　Девятки · {t.nine ?? '—'}
                  </small>
                  {t.members.map((m) => (
                    <button
                      type="button"
                      className="cup-row"
                      key={m.name}
                      onClick={() =>
                        visit(
                          m.name,
                          (division.includes(' КЛ ') ? 'Классический' : 'Блочный') +
                            ' лук ' +
                            division.split(' ').at(-1),
                        )
                      }
                    >
                      {m.name}
                      <b>{m.points}</b>
                    </button>
                  ))}
                </details>
              ))
          ) : (
            <>
              <input
                type="search"
                aria-label="Поиск по фамилии"
                value={find}
                onChange={(e) => setFind(e.target.value)}
                placeholder="Фамилия или имя"
              />
              <label className="cup-check">
                <input type="checkbox" checked={all} onChange={(e) => allGroups(e.target.checked)} />
                Все личные категории
              </label>
              {!find.trim() && scoped.some(assigned) && (
                <label className="cup-check">
                  <input type="checkbox" checked={earlier} onChange={(e) => showEarlier(e.target.checked)} />
                  Показать также заявки без результата
                </label>
              )}
              <small>Участники · {list.length}　Посев / очки / итог</small>
              {!list.length && <p>Нет совпадений</p>}
              <div>
                {list.map((a) => (
                  <button type="button" key={personKey(a)} className="cup-row cup-runner" onClick={() => show(a)}>
                    <b>{a.q?.seed ?? a.seed ?? '—'}</b>
                    <span>
                      {a.name}
                      <small>{all ? groupTitle(a.div) : desc(a)}</small>
                    </span>
                    <strong>{mark(a)}</strong>
                    <b>{a.q?.place ?? '—'}</b>
                  </button>
                ))}
              </div>
            </>
          ))}
        {tab === 2 &&
          (group ? (
            <>
              <div className="cup-rounds">
                {['', ...new Set(group.matches.map((m) => m.round))].map((s) => (
                  <button type="button" key={s} onClick={() => stage(s)} aria-pressed={s === round}>
                    {s || 'Все'}
                  </button>
                ))}
              </div>
              <small>
                Сыграно · {group.matches.filter((m) => !!m.scores).length}　Проходы ·{' '}
                {group.matches.filter((m) => m.bye).length}
              </small>
              {group.matches
                .filter((m) => !round || m.round === round)
                .map((m) => (
                  <MatchLine key={m.round + m.index} g={group} m={m} visit={(n) => visit(n, division)} />
                ))}
            </>
          ) : (
            <p>Сетки этой категории пока нет.</p>
          ))}
        {tab === 3 && (
          <>
            <h2>{d.title}</h2>
            <p>
              {d.from} — {d.to}
              <br />
              {d.venue}
              <br />
              {d.org} · ЕКП {d.ekp}
            </p>
            <ImportButton onFiles={importFiles} caption="Добавить PDF" />
            {data.sorted.map((doc) => (
              <details className="cup-bout" key={doc.hash}>
                <summary>
                  <span>
                    {labels[doc.kind]}
                    <small>{doc.printed}</small>
                  </span>
                  <b>{doc.pages} стр.</b>
                </summary>
                {doc.original ? <OriginalPDF name={doc.name} source={doc.original}/> : <p>{doc.name}</p>}
                {doc.sections.map((s) => (
                  <small key={s.page}>
                    {s.page} · {s.name}
                  </small>
                ))}
                {doc.issues.map((issue, i) => (
                  <p key={i}>{issue}</p>
                ))}
                {!!doc.draw.length && <p>Назначений · {doc.draw.length}</p>}
                {!!doc.qual.length && <p>Квалификация · {doc.qual.length}</p>}
                {doc.extra.map((e) => (
                  <details key={e.page}>
                    <summary>
                      Стр. {e.page} · {e.lines[0]}
                    </summary>
                    {e.lines.slice(1).map((l, i) => (
                      <p key={i}>{l}</p>
                    ))}
                  </details>
                ))}
              </details>
            ))}
          </>
        )}
      </div>
      {detail && (
        <BottomSheet title="Выступление" onClose={() => show(undefined)} startAtTop>
          <div className="cup-data">
            <PlayerSheet a={detail} data={data} visit={(n) => visit(n, detail.div)} />
          </div>
        </BottomSheet>
      )}
    </BottomSheet>
  );
}

function OriginalPDF({name, source}: {name: string; source: NativeSource}) {
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  return <>
    <button type="button" className="text-action" disabled={busy} onClick={async () => {
      setBusy(true);
      setError('');
      try {
        const bytes = await getNativeSource(source.sha256);
        if (bytes.length !== source.bytes) throw Error('Размер оригинала не совпадает.');
        await exportDocument({name: (name.replace(/\.pdf$/i, '').replace(/[^а-яёa-z0-9._ -]/gi, '_').trim().slice(0, 156) || 'FableShot') + '.pdf', mimeType: 'application/pdf', bytes});
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : 'Не удалось открыть PDF.');
      } finally { setBusy(false); }
    }}>{name}</button>
    {error && <p role="alert">{error}</p>}
  </>;
}
