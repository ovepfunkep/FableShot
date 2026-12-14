import { useEffect, useState } from 'react';
import { displaySeconds, initialTimer, tickTimer, timerClock, toggleTimer } from './timer.ts';
import { createTimerSound } from './timer-sound.ts';

export function ArenaClubTimer({phase,ends,seconds,onEndChange}:{phase:string;ends:number;seconds:number;onEndChange?:(end:number)=>void}) {
  const settings = {seriesSeconds:seconds,restSeconds:1};
  const [end,setEnd] = useState(1);
  const [timer,setTimer] = useState(() => initialTimer(settings,'Preparation'));
  const [sound] = useState(createTimerSound);
  useEffect(() => () => sound.dispose(),[sound]);
  useEffect(() => {
    if (timer.status !== 'Running') return;
    const interval = window.setInterval(() => setTimer(old => tickTimer(old,Date.now())),200);
    return () => clearInterval(interval);
  },[timer.status]);
  function start(preparation:boolean) {
    const now = Date.now();
    const phase = preparation ? 'Preparation' : 'Series';
    const current = timer.phase === phase ? timer : initialTimer(settings,phase);
    const next = toggleTimer(current,now);
    if (next.status === 'Running') sound.schedule([{at:now,count:preparation ? 2 : 1},{at:next.deadlineMillis!,count:3}]);
    else sound.cancel();
    setTimer(next);
  }
  function reset() { sound.cancel(); setTimer(initialTimer(settings,'Preparation')); }
  return <section className="arena-timer" data-running={timer.status === 'Running'}>
    <h3>{phase} · серия {end} из {ends}</h3>
    <div className="arena-clock"><span>{timer.phase === 'Preparation' ? 'Подготовка' : 'Стрельба'}</span><strong>{timerClock(displaySeconds(timer))}</strong></div>
    <div className="arena-timer-controls">
      <button className="arena-action" onClick={() => start(true)}>{timer.phase === 'Preparation' && timer.status === 'Running' ? 'Пауза' : 'Подготовка'}</button>
      <button className="primary" onClick={() => start(false)}>{timer.phase === 'Series' && timer.status === 'Running' ? 'Пауза' : 'Старт'}</button>
      <button className="arena-action" onClick={reset}>Сброс</button>
      <button className="arena-action" disabled={end >= ends} onClick={() => { reset(); setEnd(end+1); onEndChange?.(end+1); }}>Следующая серия</button>
    </div>
  </section>;
}
