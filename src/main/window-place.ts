export interface Area {
  x: number;
  y: number;
  width: number;
  height: number;
}
export interface WindowPlace extends Area {
  maximized: boolean;
}

/** Enough of the title bar to grab. */
const REACHABLE_WIDTH = 100;
const REACHABLE_HEIGHT = 30;

/**
 * Reads the saved place. Answers null if there is none, if it can't be understood,
 * or if the window would open off screen, such as after a monitor was unplugged.
 */
export function readPlace(saved: string | null | undefined, screens: readonly Area[]): WindowPlace | null {
  let place: Partial<WindowPlace> | null;
  try {
    place = JSON.parse(saved || 'null') as Partial<WindowPlace> | null;
  } catch {
    return null;
  }
  if (!place) return null;
  const { x, y, width, height } = place;
  if (![x, y, width, height].every(Number.isSafeInteger)) return null;
  const area = { x: x!, y: y!, width: width!, height: height! };
  const reachable = screens.some((screen) => {
    const across = Math.min(area.x + area.width, screen.x + screen.width) - Math.max(area.x, screen.x);
    return across >= REACHABLE_WIDTH && area.y >= screen.y && area.y + REACHABLE_HEIGHT <= screen.y + screen.height;
  });
  return reachable ? { ...area, maximized: place.maximized === true } : null;
}
