import { useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { useApp } from './app-context.ts';
import { Icon } from './Icons.tsx';

export function Banner({ kind, onDismiss, children }: { kind: 'notice' | 'problem'; onDismiss: () => void; children: ReactNode }) {
  return (
    <div className={`banner ${kind}`} role={kind === 'problem' ? 'alert' : 'status'}>
      <p>{children}</p>
      <button type="button" className="plain" aria-label="Dismiss message" title="Dismiss" onClick={onDismiss}>
        <Icon name="close" />
      </button>
    </div>
  );
}

interface DialogProps {
  title: string;
  wide?: boolean;
  onSubmit?: () => void;
  children: ReactNode;
  actions: ReactNode;
}

export function Dialog({ title, wide, onSubmit, children, actions }: DialogProps) {
  const { problem, dismissProblem, closeDialog } = useApp();
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();

  useLayoutEffect(() => {
    const element = dialog.current!;
    element.showModal();
    element.querySelector<HTMLElement>('[data-autofocus]')?.focus();
    // Closing it before it is removed is what gives the focus back.
    return () => element.close();
  }, []);

  return (
    <dialog
      ref={dialog}
      className={wide ? 'wide' : undefined}
      aria-labelledby={titleId}
      onCancel={(event) => {
        // A file picker or search box inside sends cancel events of its own.
        if (event.target !== event.currentTarget) return;
        event.preventDefault();
        closeDialog();
      }}
    >
      <form
        onSubmit={(event) => {
          event.preventDefault();
          onSubmit?.();
        }}
      >
        <h2 id={titleId}>{title}</h2>
        {/* The page behind a dialog can't be reached, so its message is repeated here. */}
        {problem && <Banner kind="problem" onDismiss={dismissProblem}>{problem}</Banner>}
        <div className="dialog-body">{children}</div>
        <div className="dialog-actions">{actions}</div>
      </form>
    </dialog>
  );
}

interface ConfirmProps {
  title: string;
  children: ReactNode;
  confirm: string;
  onConfirm: () => void;
}

export function Confirm({ title, children, confirm, onConfirm }: ConfirmProps) {
  const { closeDialog } = useApp();
  return (
    <Dialog
      title={title}
      actions={
        <>
          <button type="button" data-autofocus onClick={closeDialog}>Cancel</button>
          <button
            type="button"
            className="danger"
            onClick={() => {
              closeDialog();
              onConfirm();
            }}
          >
            {confirm}
          </button>
        </>
      }
    >
      {children}
    </Dialog>
  );
}

interface NameDialogProps {
  title: string;
  name?: string;
  /** What is being named. */
  label?: string;
  confirm: string;
  /** Answers whether it worked. If not, the dialog stays open with what was typed. */
  onName: (name: string) => Promise<boolean>;
}

export function NameDialog({ title, name: startName = '', label = 'Playlist name', confirm, onName }: NameDialogProps) {
  const { closeDialog } = useApp();
  const [name, setName] = useState(startName);
  const [busy, setBusy] = useState(false);
  const ready = name.trim() !== '' && !busy;

  async function submit() {
    if (!ready) return;
    setBusy(true);
    if (await onName(name.trim())) closeDialog();
    else setBusy(false);
  }

  return (
    <Dialog
      title={title}
      onSubmit={submit}
      actions={
        <>
          <button type="button" onClick={closeDialog}>Cancel</button>
          <button type="submit" className="primary" disabled={!ready}>{confirm}</button>
        </>
      }
    >
      <label className="field">
        {label}
        <input
          data-autofocus
          type="text"
          maxLength={100}
          spellCheck={false}
          value={name}
          onFocus={(event) => event.target.select()}
          onChange={(event) => setName(event.target.value)}
        />
      </label>
    </Dialog>
  );
}
