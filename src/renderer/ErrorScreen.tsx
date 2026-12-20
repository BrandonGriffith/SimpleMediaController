import { Component, type ReactNode } from 'react';

/** Shown in place of the whole page. It can't count on anything else in the app working. */
export function ErrorScreen() {
  return (
    <div className="empty broken" role="alert">
      <h2>Something went wrong showing the library</h2>
      <p>Your library itself is safe. If this keeps happening after reloading, close the app and open it again.</p>
      <button className="primary" autoFocus onClick={() => location.reload()}>Reload</button>
    </div>
  );
}

/** Without this, an error while drawing the page would leave an empty window. */
export class ErrorBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  override state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  override render() {
    return this.state.failed ? <ErrorScreen /> : this.props.children;
  }
}
