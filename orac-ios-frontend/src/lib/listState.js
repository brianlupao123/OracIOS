// Batch 4.4: one rule for list pages. A failed load is never shown as "empty", and the empty state
// offers a next step only to a role that can act (or none).
export function listState({ loading, error, count }) {
  if (loading) return "loading";
  if (error) return "failure";
  return count > 0 ? "ready" : "empty";
}
