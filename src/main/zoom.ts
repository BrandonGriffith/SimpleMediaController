/** Chromium's zoom levels: 0 is normal size, and each step is about 10% with half steps. */
const STEP = 0.5;
const FURTHEST = 4;

interface Key {
  type: string;
  key: string;
  control: boolean;
  alt: boolean;
}

/** The new zoom level if these keys change it, or null. */
export function zoomFor({ type, key, control, alt }: Key, level: number): number | null {
  if (type !== 'keyDown' || !control || alt) return null;
  if (key === '0') return 0;
  if (key === '+' || key === '=') return Math.min(FURTHEST, level + STEP);
  if (key === '-' || key === '_') return Math.max(-FURTHEST, level - STEP);
  return null;
}
