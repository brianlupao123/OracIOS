import React, { useEffect, useState } from "react";

// ORAC's server sleeps when nobody uses it, so the first visit after a quiet spell takes longer.
export const SLOW_START_MS = 6000;

export default function StartupScreen() {
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    const timer = window.setTimeout(() => setSlow(true), SLOW_START_MS);
    return () => window.clearTimeout(timer);
  }, []);

  return (
    <div role="status" className="flex min-h-screen flex-col items-center justify-center gap-4 bg-orac-canvas p-6 text-center">
      <span aria-hidden="true" className="h-10 w-10 animate-spin rounded-full border-4 border-orac-border-default border-t-orac-accent" />
      <p className="text-base font-semibold text-orac-text-primary">Opening ORAC</p>
      {slow && (
        <p className="max-w-sm text-base text-orac-text-secondary">
          The server is starting up after a quiet spell. This can take up to half a minute.
        </p>
      )}
    </div>
  );
}
