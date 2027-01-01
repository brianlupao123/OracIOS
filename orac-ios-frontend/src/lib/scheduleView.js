// Keep the toolbar usable during a refresh. Only the current request can supply
// amounts, rows, document actions or totals, even when filters are changed back.
export function scheduleView(request, response) {
  const loading = request !== response?.request;
  return {
    loading,
    schedule: loading ? null : response.data,
    filterOptions: response?.data?.filter_options || { departments: [], billing_statuses: [], evidence_statuses: [] }
  };
}
