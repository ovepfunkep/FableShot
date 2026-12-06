import { useId, useLayoutEffect, useRef, useState } from 'react';
import { BottomSheet } from './BottomSheet.tsx';
import './choice-picker.css';

export function ChoicePicker({ label, value, options, onChange, disabled, variant = 'solid', placeholder = 'Выбрать', testId, selectedLabel }: {
  label: string; value: string; options: readonly { value: string; label: string; disabled?: boolean }[];
  onChange: (value: string) => void; disabled?: boolean; variant?: 'solid' | 'ghost'; placeholder?: string; testId?: string;
  selectedLabel?: string;
}) {
  const [open, setOpen] = useState(false);
  const currentValueId = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const selected = options.find(option => option.value === value);
  const first = options.find(option => !option.disabled);
  const focus = selected?.disabled ? first : selected ?? first;
  const restoreFocus = useRef(false);
  useLayoutEffect(() => {
    if (open) {
      restoreFocus.current = true;
      return;
    }
    // A selection may temporarily disable its trigger while preferences are saved.
    // Wait until it can receive focus, without stealing focus on initial mount.
    if (!restoreFocus.current || disabled || !first) return;
    restoreFocus.current = false;
    const node = trigger.current;
    const active = document.activeElement;
    if (node && (active === document.body || active === document.documentElement || active === node || !active?.isConnected)) {
      node.focus({ preventScroll: true });
    }
  }, [open, disabled, first]);
  function close() {
    setOpen(false);
  }
  return <>
    <button type="button" ref={trigger} className="choice-picker-trigger" data-variant={variant} data-testid={testId} data-choice-value={selected?.value}
      aria-label={label} aria-describedby={currentValueId} aria-haspopup="dialog" aria-expanded={open} disabled={disabled || !first} onClick={() => setOpen(true)}>
      <span id={currentValueId}>{selected ? selectedLabel ?? selected.label : placeholder}</span><ChoiceIndicator />
    </button>
    {open && <BottomSheet className="choice-picker-sheet" title={label} onClose={close}>
      <div className="choice-picker-options" onKeyDown={event => {
        if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
        const buttons = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('button:enabled'));
        const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
        const last = buttons.length - 1;
        const next = event.key === 'Home' ? 0 : event.key === 'End' ? last
          : event.key === 'ArrowDown' ? Math.min(last, index + 1) : Math.max(0, index - 1);
        event.preventDefault();
        buttons[next]?.focus();
      }}>
        {options.map(option => <button type="button" key={option.value} ref={button => {
          // Set the DOM attribute so showModal() can choose the target when the sheet opens.
          if (button) button.autofocus = option === focus;
        }} aria-pressed={option.value === value} data-choice-value={option.value}
          disabled={option.disabled} onClick={() => { close(); onChange(option.value); }}>
          <span>{option.label}</span>{option.value === value && <ChoiceIndicator checked />}
        </button>)}
      </div>
    </BottomSheet>}
  </>;
}

function ChoiceIndicator({ checked = false }: { checked?: boolean }) {
  return <svg className="choice-picker-indicator" aria-hidden="true" viewBox="0 0 24 24" fill="none"
    stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
    <path d={checked ? 'm5 12 4 4L19 6' : 'm6 9 6 6 6-6'} />
  </svg>;
}
