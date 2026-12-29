import React from "react";
import Button from "./ui/Button.jsx";

// After a release, an open tab can ask for a page file that no longer exists.
const OLD_VERSION = /dynamically imported module|Importing a module script failed|module script|ChunkLoadError/i;

export function isOldVersionError(error) {
  return OLD_VERSION.test(`${error?.name || ""} ${error?.message || ""}`);
}

/** Shows a message instead of a blank screen when a page cannot be drawn. */
export default class AppErrorBoundary extends React.Component {
  constructor(props) {
    super(props);
    this.state = { error: null };
  }

  static getDerivedStateFromError(error) {
    return { error };
  }

  componentDidCatch(error, info) {
    console.error("ORAC page error:", error, info?.componentStack);
  }

  componentDidUpdate(previous) {
    // Opening another page clears the message.
    if (this.state.error && previous.resetKey !== this.props.resetKey) this.setState({ error: null });
  }

  render() {
    const { error } = this.state;
    if (!error) return this.props.children;
    const updated = isOldVersionError(error);
    return (
      <div role="alert" data-evidence="page-crash-state" className="mx-auto my-12 max-w-xl rounded-xl border border-orac-border-default bg-orac-surface p-6">
        <h1 className="text-2xl font-bold text-orac-text-primary">
          {updated ? "ORAC was updated" : "This page could not be shown"}
        </h1>
        <p className="mt-3 text-base text-orac-text-secondary">
          {updated
            ? "Reload to open the new version. Anything you already saved is safe."
            : "This is a fault in ORAC, not something you did. Anything you already saved is safe. Reload the page, and if it happens again, tell the ORAC administrator which page you were on."}
        </p>
        <div className="mt-5 flex flex-wrap gap-3">
          <Button variant="primary" onClick={() => window.location.reload()}>Reload</Button>
          {!updated && <Button onClick={() => window.location.assign("/")}>Go to Home</Button>}
        </div>
      </div>
    );
  }
}
