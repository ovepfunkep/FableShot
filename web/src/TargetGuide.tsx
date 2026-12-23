import { useLayoutEffect, useRef, useState } from 'react';
import { BottomSheet } from './ConditionsScreen.tsx';
import { Icon } from './TrainingChrome.tsx';

type GuideStep = {
  title: string;
  image?: string;
  text?: string;
  items?: readonly { action: string; description: string }[];
};

const gestures: GuideStep = {
  title: 'Жесты мишени',
  items: [
    { action: 'Один тап', description: 'Коснись мишени, чтобы записать отметку.' },
    { action: 'Удержание', description: 'Удерживай палец или проведи им по мишени, чтобы открыть лупу. Отпусти для сохранения отметки.' },
    { action: 'Двойной тап + перетаскивание', description: 'Коснись мишени и быстро коснись снова тем же пальцем. На втором касании не отрывай палец, а потяни мишень. Два коротких тапа без перетаскивания записывают две отметки.' },
    { action: 'Два пальца', description: 'Разведи пальцы для приближения, сведи для отдаления. Двигай оба пальца вместе, чтобы сдвинуть мишень.' },
  ],
};
const input: GuideStep = {
  title: 'Отметь попадание', image: 'standard-lens.jpg',
  text: 'Лупа показывает точную отметку и зачтённое кольцо. Скорость наведения и масштаб лупы можно изменить в настройках ввода.',
};
const series: GuideStep = {
  title: 'Проверь серию', image: 'standard-series.jpg',
  items: [
    { action: 'Исправление', description: 'Нажми на ячейку с очками стрелы, чтобы изменить отметку или удалить её. Промах можно записать отдельной кнопкой.' },
    { action: 'Нумерация', description: 'Если включена нумерация стрел, после отметки выбери её номер.' },
    { action: 'Переход', description: 'Нажми «Следующая серия» для продолжения, либо на карточку раунда или серии для выбора нужного этапа.' },
    { action: 'Камера', description: 'Если кнопка камеры доступна, можно отсканировать фото мишени и проверить распознанные отметки.' },
  ],
};
const panels: GuideStep = {
  title: 'Панели и подсказки',
  items: [
    { action: 'Приближение', description: 'Кнопки − и + меняют масштаб от 1× до 8×, нажатие на кратность возвращает общий вид.' },
    { action: 'Плавающая панель', description: 'Перетаскивай панель масштаба за ручку. Тап по ручке открывает настройки лупы. Панель можно скрыть в Настройках → Ввод попаданий; жесты сохранятся.' },
    { action: 'Фокус тренировки', description: 'Тап открывает выбор подсказок, перетаскивание перемещает панель, два пальца меняют её размер. Долгое удержание скрывает фокус; вернуть его можно в условиях тренировки.' },
    { action: 'Быстрая заметка', description: 'Нажми на иконку заметки рядом с мишенью, чтобы добавить замечание к серии.' },
  ],
};
const guides: Record<'standard' | 'triple', readonly GuideStep[]> = {
  standard: [gestures, input, series, panels],
  triple: [
    gestures,
    { title: 'Переключай пятна', image: 'triple-focus.jpg', text: 'Стрелки рядом с мишенью фокусируют верхнее или нижнее пятно. Нажми на кратность масштаба, чтобы вернуться к общему виду.' },
    { title: 'Задай порядок', image: 'triple-order.jpg', text: 'В условиях открой «Дополнительно». Включи автопереход и укажи порядок. Фокус переходит после сохранения стрелы, а новая серия начинается с первого пятна.' },
    input, series, panels,
  ],
};

export function TargetGuide({ kind, onClose }: { kind: keyof typeof guides; onClose: () => void }) {
  const [index, setIndex] = useState(0);
  const steps = guides[kind];
  const step = steps[index];
  const section = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    const dialog = section.current?.closest('dialog');
    if (dialog) dialog.scrollTop = 0;
  }, [index]);
  return <BottomSheet title={kind === 'triple' ? 'Мишень «Светофор»' : 'Работа с мишенью'} tag="target-guide" onClose={onClose} startAtTop>
    <section ref={section} className="target-guide-step" aria-live="polite">
      <h3>{step.title}</h3>
      {step.image && <img src={`${import.meta.env.BASE_URL}guides/${step.image}`} alt={`${step.title} в интерфейсе FableShot`} />}
      {step.text && <p>{step.text}</p>}
      {step.items && <dl className="target-guide-actions">
        {step.items.map(item => <div key={item.action}>
          <dt>{item.action}</dt><dd>{item.description}</dd>
        </div>)}
      </dl>}
    </section>
    <nav className="target-guide-controls" aria-label="Шаги гайда">
      <button type="button" className="icon-button" aria-label="Предыдущий шаг" disabled={!index} onClick={() => setIndex(index - 1)}><Icon name="left" /></button>
      <span>{index + 1} / {steps.length}</span>
      <button type="button" className="primary" onClick={index < steps.length - 1 ? () => setIndex(index + 1) : onClose}>
        {index < steps.length - 1 ? 'Дальше' : 'Готово'}
      </button>
    </nav>
  </BottomSheet>;
}
