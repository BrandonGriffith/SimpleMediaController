import { useVirtualizer } from '@tanstack/react-virtual';
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent, type RefObject } from 'react';
import { MediaRow } from './MediaRow.tsx';
import { linesOf, lineWith, nextIndex, NOTHING, select, type Layout, type Row, type Selection } from './view.ts';

// These match the sizes in styles.css.
const ROW = 52;
const HEADING = 42;
const CAPTION = 56;
const GAP = 12;
const SIDE = 12;
const TOP = 6;
const SMALLEST_TILE = 150;
/** Big pictures are twice the size. */
const SMALLEST_BIG_TILE = 2 * SMALLEST_TILE;

const DRAG_DISTANCE = 5;
const SCROLL_EDGE = 48;
const ARROWS = ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End', 'PageUp', 'PageDown'];

interface MediaListProps {
  scroller: RefObject<HTMLDivElement | null>;
  label: string;
  rows: Row[];
  layout: Layout;
  /** Wide pictures, for a view with only videos. */
  wide: boolean;
  /** Changes when the list starts over, such as for another search. */
  resetKey: string;
  headingOf?: (row: Row) => string;
  whenOf: (row: Row) => string;
  selection: Selection;
  onSelection: (selection: Selection) => void;
  onOpen: (row: Row) => void;
  onFavorite: (row: Row) => void;
  onMenu: (row: Row, x: number, y: number) => void;
  onRemove?: () => void;
  /** Only given when the order can be changed now. */
  onMove?: (moving: ReadonlySet<number>, gap: number) => void;
  onStep?: (step: -1 | 1) => void;
  /** Drags the row's files out of the window. Not while dragging changes the order instead. */
  onDragOut?: (row: Row) => void;
}

interface Drop {
  gap: number;
  left: number;
  top: number;
  width: number;
  height: number;
}

export function MediaList(props: MediaListProps) {
  const { scroller, label, rows, layout, wide, resetKey, headingOf, whenOf, selection, onSelection, onMove } = props;
  const [width, setWidth] = useState(0);
  const tile = layout !== 'list';
  const smallest = layout === 'big' ? SMALLEST_BIG_TILE : SMALLEST_TILE;

  useLayoutEffect(() => {
    const element = scroller.current!;
    const measure = () => setWidth(element.clientWidth);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [scroller]);

  const space = Math.max(0, width - 2 * SIDE);
  const columns = tile ? Math.max(1, Math.floor((space + GAP) / (smallest + GAP))) : 1;
  const tileWidth = (space - GAP * (columns - 1)) / columns;
  const lineHeight = tile ? Math.round(tileWidth * (wide ? 9 / 16 : 1)) + CAPTION + GAP : ROW;

  const lines = useMemo(() => linesOf(rows, columns, headingOf), [rows, columns, headingOf]);
  const virtualizer = useVirtualizer({
    count: width ? lines.length : 0,
    getScrollElement: () => scroller.current,
    estimateSize: (index) => ('rows' in lines[index]! ? lineHeight : HEADING),
    overscan: tile ? 3 : 10,
    paddingStart: TOP,
    paddingEnd: SIDE,
    scrollPaddingStart: TOP,
    scrollPaddingEnd: SIDE,
    useFlushSync: false,
  });
  useLayoutEffect(() => virtualizer.measure(), [virtualizer, lines, lineHeight]);

  const firstReset = useRef(resetKey);
  useLayoutEffect(() => {
    if (firstReset.current !== resetKey) scroller.current!.scrollTop = 0;
    firstReset.current = resetKey;
  }, [scroller, resetKey]);

  const cursor = useMemo(() => rows.findIndex((row) => row.key === selection.cursor), [rows, selection.cursor]);
  // When the current row goes away, the arrow keys carry on from where it was.
  const lastCursor = useRef(-1);
  useEffect(() => {
    if (cursor >= 0) lastCursor.current = cursor;
  }, [cursor]);
  const cursorNow = () => (cursor >= 0 ? cursor : Math.min(lastCursor.current, rows.length - 1));

  const indexOf = (target: EventTarget) => {
    const element = (target as Element).closest<HTMLElement>('[data-index]');
    return element ? Number(element.dataset.index) : -1;
  };

  function openMenu(index: number, x: number, y: number) {
    const row = rows[index];
    if (!row) return;
    if (!selection.keys.has(row.key)) onSelection(select(selection, rows, index));
    scroller.current!.focus({ preventScroll: true });
    props.onMenu(row, x, y);
  }

  // Dragging. The list follows the pointer itself, because a row that scrolls away is removed from the page.

  const press = useRef<{ x: number; y: number; index: number; pointer: number } | null>(null);
  const dragging = useRef<{ keys: ReadonlySet<number>; x: number; y: number; frame: number } | null>(null);
  const ignoreClick = useRef(false);
  const [drop, setDrop] = useState<Drop | null>(null);

  function dropAt(clientX: number, clientY: number): Drop {
    const box = scroller.current!.getBoundingClientRect();
    const y = clientY - box.top + scroller.current!.scrollTop - TOP;
    if (!tile) {
      const gap = Math.max(0, Math.min(rows.length, Math.round(y / ROW)));
      return { gap, left: SIDE, top: TOP + gap * ROW - 1, width: space, height: 2 };
    }
    const line = Math.max(0, Math.min(lines.length - 1, Math.floor(y / lineHeight)));
    const inLine = Math.min(columns, rows.length - line * columns);
    const column = Math.max(0, Math.min(inLine, Math.round((clientX - box.left - SIDE) / (tileWidth + GAP))));
    const left = Math.max(2, SIDE + column * (tileWidth + GAP) - GAP / 2 - 1);
    return { gap: line * columns + column, left, top: TOP + line * lineHeight, width: 2, height: lineHeight - GAP };
  }

  function followPointer() {
    const drag = dragging.current;
    const element = scroller.current;
    if (!drag || !element) return;
    const box = element.getBoundingClientRect();
    const above = box.top + SCROLL_EDGE - drag.y;
    const below = drag.y - (box.bottom - SCROLL_EDGE);
    if (above > 0) element.scrollTop -= Math.min(20, above / 3);
    else if (below > 0) element.scrollTop += Math.min(20, below / 3);
    const next = dropAt(drag.x, drag.y);
    setDrop((now) => (now && now.gap === next.gap && now.top === next.top && now.left === next.left ? now : next));
    drag.frame = requestAnimationFrame(followPointer);
  }

  function stopDragging() {
    if (dragging.current) cancelAnimationFrame(dragging.current.frame);
    dragging.current = null;
    press.current = null;
    setDrop(null);
  }
  useEffect(() => () => cancelAnimationFrame(dragging.current?.frame ?? 0), []);

  function onPointerDown(event: PointerEvent) {
    ignoreClick.current = false;
    const index = indexOf(event.target);
    if (!onMove || event.button !== 0 || event.pointerType === 'touch' || index < 0) return;
    if ((event.target as Element).closest('[data-action]')) return;
    press.current = { x: event.clientX, y: event.clientY, index, pointer: event.pointerId };
  }

  function onPointerMove(event: PointerEvent) {
    if (dragging.current) {
      dragging.current.x = event.clientX;
      dragging.current.y = event.clientY;
      return;
    }
    const start = press.current;
    if (!start || Math.hypot(event.clientX - start.x, event.clientY - start.y) < DRAG_DISTANCE) return;
    const row = rows[start.index];
    if (!row || !(event.buttons & 1)) return void (press.current = null);
    const keys = selection.keys.has(row.key) ? selection.keys : new Set([row.key]);
    if (keys !== selection.keys) onSelection(select(selection, rows, start.index));
    scroller.current!.setPointerCapture(start.pointer);
    ignoreClick.current = true;
    dragging.current = { keys, x: event.clientX, y: event.clientY, frame: 0 };
    followPointer();
  }

  function onPointerUp(event: PointerEvent) {
    const drag = dragging.current;
    if (drag) onMove?.(drag.keys, dropAt(event.clientX, event.clientY).gap);
    stopDragging();
  }

  function onKeyDown(event: KeyboardEvent) {
    const index = cursorNow();
    const row = rows[index];
    const command = event.ctrlKey || event.metaKey;
    if (event.key === 'Escape') {
      if (dragging.current) stopDragging();
      else if (selection.keys.size) onSelection({ ...NOTHING, cursor: selection.cursor });
      else return;
    } else if (event.altKey && (event.key === 'ArrowUp' || event.key === 'ArrowDown')) {
      props.onStep?.(event.key === 'ArrowUp' ? -1 : 1);
    } else if (event.altKey) {
      return;
    } else if (command && event.key.toLowerCase() === 'a') {
      onSelection({ ...selection, keys: new Set(rows.map((each) => each.key)) });
    } else if (event.key === 'Enter') {
      if (row) props.onOpen(row);
    } else if (event.key === ' ') {
      if (row) onSelection(select(selection, rows, index, { toggle: true }));
    } else if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) {
      const box = document.getElementById(`row-${index}`)?.getBoundingClientRect();
      if (box) openMenu(index, box.left + Math.min(60, box.width / 2), Math.min(box.bottom, window.innerHeight) - 12);
    } else if (event.key === 'Delete') {
      props.onRemove?.();
    } else if (event.key.toLowerCase() === 'f' && !command) {
      if (row) props.onFavorite(row);
    } else if (ARROWS.includes(event.key)) {
      const page = Math.floor(scroller.current!.clientHeight / lineHeight) - 1;
      const next = nextIndex(lines, rows.length, index, event.key, page);
      if (next < 0) return;
      onSelection(
        command && !event.shiftKey
          ? { ...selection, cursor: rows[next]!.key }
          : select(selection, rows, next, { extend: event.shiftKey }),
      );
      const line = lineWith(lines, next);
      // Brings a day's heading along with its first row.
      virtualizer.scrollToIndex(line === 1 && !('rows' in lines[0]!) ? 0 : line);
    } else return;
    event.preventDefault();
  }

  const lineProps = { rows, whenOf, selection, cursor, tile, draggable: !onMove && props.onDragOut !== undefined };
  return (
    <div
      ref={scroller}
      className={`media-list ${layout}${drop ? ' dragging' : ''}`}
      role="grid"
      aria-label={label}
      aria-multiselectable="true"
      aria-rowcount={lines.length}
      aria-activedescendant={cursor >= 0 ? `row-${cursor}` : undefined}
      tabIndex={0}
      onClick={(event) => {
        if (ignoreClick.current) return;
        const index = indexOf(event.target);
        const row = rows[index];
        const button = (event.target as Element).closest<HTMLElement>('[data-action]');
        // Rows come and go while scrolling, so the list keeps the focus, not a button in a row.
        scroller.current!.focus({ preventScroll: true });
        if (!row) onSelection(NOTHING);
        else if (button?.dataset.action === 'favorite') props.onFavorite(row);
        else if (button?.dataset.action === 'list') props.onOpen(row);
        else if (button) {
          const box = button.getBoundingClientRect();
          openMenu(index, box.left, box.bottom + 2);
        } else onSelection(select(selection, rows, index, { toggle: event.ctrlKey || event.metaKey, extend: event.shiftKey }));
      }}
      onDoubleClick={(event) => {
        const row = rows[indexOf(event.target)];
        if (!row || event.ctrlKey || event.shiftKey || (event.target as Element).closest('[data-action]')) return;
        props.onOpen(row);
      }}
      onContextMenu={(event) => {
        event.preventDefault();
        openMenu(indexOf(event.target), event.clientX, event.clientY);
      }}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={stopDragging}
      onDragStart={(event) => {
        // Windows does the dragging, with the files themselves.
        event.preventDefault();
        const index = indexOf(event.target);
        const row = rows[index];
        if (!row || !props.onDragOut || onMove) return;
        if (!selection.keys.has(row.key)) onSelection(select(selection, rows, index));
        props.onDragOut(row);
      }}
      onKeyDown={onKeyDown}
    >
      <div className="media-lines" role="presentation" style={{ height: virtualizer.getTotalSize() }}>
        {virtualizer.getVirtualItems().map(({ index, start }) => {
          const line = lines[index];
          if (!line) return null;
          const place = { transform: `translateY(${start}px)` };
          if (!('rows' in line)) {
            return (
              <div key={`day ${line.heading}`} className="day" role="row" aria-rowindex={index + 1} style={place}>
                <h2 role="rowheader">{line.heading}</h2>
              </div>
            );
          }
          if (!tile) {
            return (
              <div key={line.rows[0]!.key} className="line" role="presentation" style={place}>
                <LineRows {...lineProps} start={line.start} count={1} />
              </div>
            );
          }
          return (
            <div
              key={line.rows[0]!.key}
              className={wide ? 'line tiles wide' : 'line tiles'}
              role="row"
              aria-rowindex={index + 1}
              style={{ ...place, gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }}
            >
              <LineRows {...lineProps} start={line.start} count={line.rows.length} />
            </div>
          );
        })}
        {drop && (
          <div className="drop" style={{ left: drop.left, top: drop.top, width: drop.width, height: drop.height }} />
        )}
      </div>
    </div>
  );
}

interface LineRowsProps {
  rows: Row[];
  start: number;
  count: number;
  whenOf: (row: Row) => string;
  selection: Selection;
  cursor: number;
  tile: boolean;
  draggable: boolean;
}

function LineRows({ rows, start, count, whenOf, selection, cursor, tile, draggable }: LineRowsProps) {
  return rows.slice(start, start + count).map((row, offset) => (
    <MediaRow
      key={row.key}
      row={row}
      index={start + offset}
      selected={selection.keys.has(row.key)}
      current={cursor === start + offset}
      when={whenOf(row)}
      tile={tile}
      draggable={draggable}
    />
  ));
}
