import { useSearchParams } from "react-router-dom";

// A dashboard shortcut can only select a tab already offered by this register.
export function useRegisterTab(tabs) {
  const [params, setParams] = useSearchParams();
  const tab = tabs.find(item => item.id === params.get("tab")) || tabs[0];
  function select(id) {
    if (!tabs.some(item => item.id === id)) return;
    const updated = new URLSearchParams(params);
    updated.set("tab", id);
    setParams(updated, { replace: true });
  }
  return [tab.id, select];
}
