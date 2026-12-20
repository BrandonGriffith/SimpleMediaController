import type { FileList } from '../shared/types.ts';
import { useApp } from './app-context.ts';
import { Dialog } from './Dialog.tsx';
import { count } from './view.ts';

function Paths({ list }: { list: FileList }) {
  const more = list.count - list.paths.length;
  return (
    <>
      <ul className="paths">
        {list.paths.map((path) => <li key={path} className="path">{path}</li>)}
      </ul>
      {more > 0 && <p className="hint">And {count(more, 'more')}.</p>}
    </>
  );
}

/** Media files in the folders that aren't in the library, and why. */
export function SkippedDialog() {
  const { state: { unsupported, unreadable }, closeDialog } = useApp();
  return (
    <Dialog
      wide
      title="Skipped files"
      actions={<button type="button" className="primary" data-autofocus onClick={closeDialog}>Done</button>}
    >
      {unreadable.count > 0 && (
        <>
          <p>
            Windows didn’t let the app read these. Another program may be using them, or your account may not have permission to
            open them. They show up once they can be read.
          </p>
          <Paths list={unreadable} />
        </>
      )}
      {unsupported.count > 0 && (
        <>
          <p>
            These are media files, but of a kind most players can’t open, such as copy-protected audiobooks. They aren’t in the
            library.
          </p>
          <Paths list={unsupported} />
        </>
      )}
      <p className="hint">Nothing in these files was changed.</p>
    </Dialog>
  );
}
