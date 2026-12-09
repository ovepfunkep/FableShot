import { ChoicePicker } from './ChoicePicker.tsx';
import { PracticeSwitch } from './TrainingPreferences.tsx';
import type { PracticeUiSettings } from './practice-ui-settings.ts';
import type { TargetSpot } from './target.ts';

export const tripleSpotNames = ['Верхняя', 'Средняя', 'Нижняя'] as const;

export function TripleTargetControls({ value, onChange }: {
  value: PracticeUiSettings; onChange: (patch: Partial<PracticeUiSettings>) => void;
}) {
  const order = value.tripleOrder;
  return <>
    <PracticeSwitch title="Автопереход на «Светофоре»" checked={value.tripleAutoAdvance}
      testId="practice-triple-auto" onChange={tripleAutoAdvance => onChange({ tripleAutoAdvance })} />
    {value.tripleAutoAdvance && <div className="triple-order">
      {order.map((spot, index) => <div key={index}><span>{index + 1}-я</span>
        <ChoicePicker value={String(spot)} label={`Позиция ${index + 1} в порядке мишеней`}
          onChange={value => {
            const chosen = Number(value) as TargetSpot;
            const next = [...order];
            next[order.indexOf(chosen)] = spot;
            next[index] = chosen;
            onChange({ tripleOrder: next });
          }} options={tripleSpotNames.map((label, id) => ({ value: String(id), label }))} />
      </div>)}
    </div>}
  </>;
}
