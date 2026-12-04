type Point = { x: number; y: number };

export function flyScore(layer: HTMLDivElement, index: number, code: string, from: Point, reveal: () => void) {
  if (!layer.isConnected) return reveal();
  const slot = layer.parentElement?.querySelector<HTMLElement>(`[data-shot-slot="${index}"]`);
  const face = slot?.querySelector('.shot-face');
  if (!slot || !face || !slot.hasAttribute('data-score-flying')) return reveal();
  const rect = slot.getBoundingClientRect();
  const to = { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
  const bend = Math.min(110, Math.hypot(to.x - from.x, to.y - from.y) * .32);
  const controlX = Math.max(22, Math.min(innerWidth - 22,
    (from.x + to.x) / 2 + (from.x < innerWidth / 2 ? bend : -bend)));
  const controlY = Math.max(20, Math.min(from.y, to.y) - bend / 2);
  const digit = document.createElement('span');
  digit.className = 'score-flight-digit';
  const appearance = getComputedStyle(face);
  digit.style.backgroundColor = appearance.backgroundColor;
  digit.style.color = appearance.color;
  digit.textContent = code;
  layer.append(digit);
  const frames = Array.from({ length: 31 }, (_, i) => {
    const t = i / 30, u = 1 - t;
    const x = u * u * from.x + 2 * t * u * controlX + t * t * to.x;
    const y = u * u * from.y + 2 * t * u * controlY + t * t * to.y;
    return { transform: `translate(${x}px, ${y}px) translate(-50%, -50%) scale(${1 - .34 * t * t})`,
    };
  });
  const flight = digit.animate(frames, { duration: 1500, easing: 'cubic-bezier(.24,.12,.28,1)' });
  function finish() {
    digit.remove();
    reveal();
  }
  flight.oncancel = finish;
  flight.onfinish = () => {
    finish();
    if (slot.isConnected && layer.isConnected && slot.hasAttribute('data-score-flying'))
      slot.querySelector('.arrow-score')?.animate([{ scale: '1.18' }, { scale: '1' }], { duration: 180, easing: 'ease-out' });
  };
}
