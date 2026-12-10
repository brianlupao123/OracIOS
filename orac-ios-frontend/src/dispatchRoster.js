export async function readRoster(api, dispatchId) {
  const data = await api.roster(dispatchId);
  if (!Array.isArray(data?.technicians)) throw new Error("The roster response is incomplete.");
  return data.technicians;
}

export async function checkRosterAssignment(api, dispatchId, technicianId) {
  try {
    const technicians = await readRoster(api, dispatchId);
    const assigned = technicians.some((person) => person.id === technicianId && person.on_roster === true);
    return { technicians, assigned };
  } catch {
    return { technicians: null, assigned: false };
  }
}

export async function assignAndCheckRoster(api, dispatchId, technicianId) {
  let writeError = "";
  try {
    await api.assignTechnician(dispatchId, technicianId);
  } catch (error) {
    // A failed response can arrive after persistence. Check before allowing another write.
    writeError = error?.message || "The Technician could not be assigned.";
  }
  const result = await checkRosterAssignment(api, dispatchId, technicianId);
  return { ...result, writeError };
}
