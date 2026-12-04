import { useCallback, useEffect, useState } from "react";

export function useDashboardRead(read) {
  const [state, setState] = useState({ phase: "loading" });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!read) return;
    let active = true;
    setState({ phase: "loading" });
    Promise.resolve()
      .then(() => active ? read() : undefined)
      .then(
        (value) => { if (active) setState({ phase: "ready", value }); },
        (error) => {
          if (active) setState({ phase: error?.status === 403 ? "restricted" : "error" });
        }
      );
    return () => { active = false; };
  }, [read, attempt]);

  const retry = useCallback(() => setAttempt((value) => value + 1), []);
  return read ? { ...state, retry } : { phase: "hidden" };
}

