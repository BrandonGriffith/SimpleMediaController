import { useEffect, useState } from 'react';

const NOTE_MS = 4000;
const UNDO_MS = 10_000;
const TEXT_BOX = 'input:not([type="checkbox"], [type="radio"]), textarea, [contenteditable]';

interface NoteProps {
  message: string;
  undo?: () => void;
  onClose: () => void;
}

/** A short message that goes away by itself, but not while someone is on its Undo button. */
export function Note({ message, undo, onClose }: NoteProps) {
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const held = hovered || focused;

  useEffect(() => {
    if (held) return;
    const timer = setTimeout(onClose, undo ? UNDO_MS : NOTE_MS);
    return () => clearTimeout(timer);
  }, [held, undo, onClose]);

  useEffect(() => {
    if (!undo) return;
    const onKey = (event: KeyboardEvent) => {
      if (!event.ctrlKey || event.altKey || event.shiftKey || event.key.toLowerCase() !== 'z') return;
      // A text box has an undo of its own.
      if ((event.target as Element).closest?.(TEXT_BOX) || document.querySelector('dialog[open], .menu')) return;
      event.preventDefault();
      takeBack(undo, onClose);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [undo, onClose]);

  return (
    <div
      className={undo ? 'note-box with-undo' : 'note-box'}
      onPointerEnter={() => setHovered(true)}
      onPointerLeave={() => setHovered(false)}
    >
      <span>{message}</span>
      {undo && (
        <button
          className="link"
          title="Undo (Ctrl+Z)"
          aria-keyshortcuts="Control+Z"
          onFocus={() => setFocused(true)}
          onBlur={() => setFocused(false)}
          onClick={() => takeBack(undo, onClose)}
        >
          Undo
        </button>
      )}
    </div>
  );
}

function takeBack(undo: () => void, onClose: () => void) {
  // The button is about to go away, so the focus goes back to the list, or the search box if the list is empty.
  if (document.activeElement?.closest('.note')) {
    const next = document.querySelector<HTMLElement>('.media-list') ?? document.querySelector<HTMLElement>('.search input');
    next?.focus({ preventScroll: true });
  }
  onClose();
  undo();
}
