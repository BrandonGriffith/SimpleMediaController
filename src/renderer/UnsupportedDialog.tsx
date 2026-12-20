import { useApp } from './app-context.ts';
import { Dialog } from './Dialog.tsx';
import { count } from './view.ts';

export function UnsupportedDialog() {
  const { state: { unsupported }, closeDialog } = useApp();
  const more = unsupported.count - unsupported.paths.length;
  return (
    <Dialog
      wide
      title="Skipped files"
      actions={<button type="button" className="primary" data-autofocus onClick={closeDialog}>Done</button>}
    >
      <p>
        These are media files, but of a kind most players can’t open, such as copy-protected audiobooks. They aren’t in the library, and
        they haven’t been changed.
      </p>
      <ul className="paths">
        {unsupported.paths.map((path) => <li key={path} className="path">{path}</li>)}
      </ul>
      {more > 0 && <p className="hint">And {count(more, 'more file')}.</p>}
    </Dialog>
  );
}
