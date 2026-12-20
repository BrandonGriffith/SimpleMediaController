import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';
import { createPortal } from 'react-dom';
import { Icon } from './Icons.tsx';

/** Null draws a line between groups. */
export type MenuEntry = {
  label: string;
  action?: () => void;
  items?: MenuEntry[];
  shortcut?: string;
  disabled?: boolean;
  danger?: boolean;
} | null;

export interface MenuRequest {
  label: string;
  entries: MenuEntry[];
  x: number;
  y: number;
}

const EDGE = 8;
const SUBMENU_CLOSE_MS = 250;

export function Menu({ label, entries, x, y, onClose }: MenuRequest & { onClose: () => void }) {
  // Read while rendering: by the time effects run, the menu itself has the focus.
  const [before] = useState(() => document.activeElement);
  useLayoutEffect(() => () => (before as HTMLElement | null)?.focus({ preventScroll: true }), [before]);
  useEffect(() => {
    window.addEventListener('resize', onClose);
    window.addEventListener('blur', onClose);
    return () => {
      window.removeEventListener('resize', onClose);
      window.removeEventListener('blur', onClose);
    };
  }, [onClose]);

  return createPortal(
    <div
      className="menu-backdrop"
      onPointerDown={(event) => event.target === event.currentTarget && onClose()}
      onContextMenu={(event) => {
        event.preventDefault();
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <MenuList label={label} entries={entries} place={{ left: x, right: x, top: y }} takeFocus onClose={onClose} />
    </div>,
    document.body,
  );
}

interface MenuListProps {
  label: string;
  entries: MenuEntry[];
  place: { left: number; right: number; top: number };
  takeFocus: boolean;
  onClose: () => void;
  /** Only in a submenu. */
  onBack?: () => void;
  onEnter?: () => void;
}

function MenuList({ label, entries, place, takeFocus, onClose, onBack, onEnter }: MenuListProps) {
  const list = useRef<HTMLDivElement>(null);
  const closing = useRef(0);
  const [open, setOpen] = useState<{ index: number; place: MenuListProps['place']; takeFocus: boolean } | null>(null);
  const buttons = () => [...list.current!.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')];

  useLayoutEffect(() => {
    const menu = list.current!;
    const { width, height } = menu.getBoundingClientRect();
    const fitsRight = place.right + width <= window.innerWidth - EDGE;
    menu.style.left = `${Math.max(EDGE, fitsRight ? place.right : place.left - width)}px`;
    menu.style.top = `${Math.max(EDGE, Math.min(place.top, window.innerHeight - height - EDGE))}px`;
    if (takeFocus) buttons()[0]?.focus();
    return () => clearTimeout(closing.current);
  }, []);

  function openSubmenu(index: number, button: HTMLElement, focus: boolean) {
    const { left, right, top } = button.getBoundingClientRect();
    setOpen({ index, place: { left, right, top: top - 5 }, takeFocus: focus });
  }

  function onKeyDown(event: KeyboardEvent) {
    event.stopPropagation();
    const all = buttons();
    const at = all.indexOf(document.activeElement as HTMLButtonElement);
    const focus = (index: number) => all.at(index % all.length)?.focus();
    if (event.key === 'ArrowDown') focus(at + 1);
    else if (event.key === 'ArrowUp') focus(at <= 0 ? -1 : at - 1);
    else if (event.key === 'Home') focus(0);
    else if (event.key === 'End') focus(-1);
    else if (event.key === 'ArrowRight') {
      const index = Number(all[at]?.dataset.index);
      if (entries[index]?.items) openSubmenu(index, all[at]!, true);
    } else if (event.key === 'ArrowLeft') onBack?.();
    else if (event.key === 'Escape') (onBack ?? onClose)();
    else if (event.key === 'Tab') onClose();
    else if (event.key.length === 1 && event.key !== ' ') {
      const starts = (button: HTMLElement) => button.textContent!.toLowerCase().startsWith(event.key.toLowerCase());
      [...all.slice(at + 1), ...all.slice(0, at + 1)].find(starts)?.focus();
    } else return;
    event.preventDefault();
  }

  const submenu = open && entries[open.index];
  return (
    <>
      <div className="menu" role="menu" aria-label={label} ref={list} onKeyDown={onKeyDown} onPointerEnter={onEnter}>
        {entries.map((entry, index) =>
          entry === null ? (
            <div key={index} role="separator" />
          ) : (
            <button
              key={index}
              role="menuitem"
              tabIndex={-1}
              data-index={index}
              className={entry.danger ? 'danger' : undefined}
              disabled={entry.disabled}
              aria-haspopup={entry.items && 'menu'}
              aria-expanded={entry.items && open?.index === index}
              onPointerMove={(event) => {
                if (document.activeElement !== event.currentTarget) event.currentTarget.focus({ preventScroll: true });
              }}
              onPointerEnter={(event) => {
                clearTimeout(closing.current);
                if (entry.items) openSubmenu(index, event.currentTarget, false);
                // Leaves time to move diagonally into the submenu.
                else if (open) closing.current = window.setTimeout(() => setOpen(null), SUBMENU_CLOSE_MS);
              }}
              onClick={(event) => {
                if (entry.items) return openSubmenu(index, event.currentTarget, true);
                onClose();
                entry.action?.();
              }}
            >
              <span>{entry.label}</span>
              {entry.shortcut && <kbd aria-hidden="true">{entry.shortcut}</kbd>}
              {entry.items && <Icon name="right" />}
            </button>
          ),
        )}
      </div>
      {open && submenu?.items && (
        <MenuList
          key={`${open.index}${open.takeFocus}`}
          label={submenu.label}
          entries={submenu.items}
          place={open.place}
          takeFocus={open.takeFocus}
          onClose={onClose}
          onEnter={() => clearTimeout(closing.current)}
          onBack={() => {
            setOpen(null);
            list.current?.querySelector<HTMLElement>(`[data-index="${open.index}"]`)?.focus();
          }}
        />
      )}
    </>
  );
}
