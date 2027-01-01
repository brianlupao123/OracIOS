// Office directory API. `request` is the existing ORAC request helper (see INTEGRATION_NOTES.md): it is passed in so this
// feature adds no second HTTP/auth path.
export function createOfficeDirectoryApi(request) {
  const send = (path, method, body) => request(path, { method, body: JSON.stringify(body ?? {}) });
  return {
    directory: (query = "") => request(`/office-directory${query}`),
    routingOffices: () => request("/office-directory/routing-offices"),
    createOffice: (b) => send("/admin/offices", "POST", b),
    updateOffice: (id, b) => send(`/admin/offices/${id}`, "PATCH", b),
    archiveOffice: (id) => send(`/admin/offices/${id}/archive`, "POST"),
    restoreOffice: (id) => send(`/admin/offices/${id}/restore`, "POST"),
    createActivity: (b) => send("/admin/office-activities", "POST", b),
    archiveActivity: (id) => send(`/admin/office-activities/${id}/archive`, "POST"),
    createAppointment: (b) => send("/admin/office-appointments", "POST", b),
    archiveAppointment: (id, b) => send(`/admin/office-appointments/${id}/archive`, "POST", b),
    succeedAppointment: (id, b) => send(`/admin/office-appointments/${id}/succeed`, "POST", b),
    previewImport: (rows) => send("/admin/office-imports/preview", "POST", { rows }),
    commitImport: (body) => send("/admin/office-imports/commit", "POST", body),
    rollbackImport: (id) => send(`/admin/office-imports/${id}/rollback`, "POST"),
    imports: () => request("/admin/office-imports"),
    unnumbered: () => request("/staff-registers/staff-without-number"),
    employment: (query = "") => request(`/hr/employment${query}`),
    createEmployment: (b) => send("/hr/employment", "POST", b),
    updateEmployment: (id, b) => send(`/hr/employment/${id}`, "PATCH", b)
  };
}
