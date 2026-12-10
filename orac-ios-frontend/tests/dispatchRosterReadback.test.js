import test from "node:test";
import assert from "node:assert/strict";
import { assignAndCheckRoster, checkRosterAssignment } from "../src/dispatchRoster.js";

const technician = { id: "fictional-tech", on_roster: true };

test("a roster save is confirmed by a fresh read for the same job and Technician", async () => {
  const calls = [];
  const api = {
    assignTechnician(jobId, technicianId) {
      calls.push(["POST", jobId, technicianId]);
    },
    roster(jobId) {
      calls.push(["GET", jobId]);
      return { technicians: [technician] };
    }
  };

  const result = await assignAndCheckRoster(api, "fictional-job", technician.id);
  assert.equal(result.assigned, true);
  assert.deepEqual(calls, [["POST", "fictional-job", technician.id], ["GET", "fictional-job"]]);
});

test("a successful POST that leaves the Technician unassigned does not confirm the save", async () => {
  const unchanged = { ...technician, on_roster: false };
  const api = {
    assignTechnician: async () => {},
    roster: async () => ({ technicians: [{ id: "other-tech", on_roster: true }, unchanged] })
  };

  const result = await assignAndCheckRoster(api, "fictional-job", technician.id);
  assert.equal(result.assigned, false);
  assert.equal(result.technicians[1], unchanged);
});

test("failed readback can be checked again without repeating the assignment", async () => {
  let writes = 0;
  let reads = 0;
  const api = {
    assignTechnician: async () => {
      writes++;
      throw new Error("Response interrupted");
    },
    roster: async () => {
      reads++;
      if (reads === 1) throw new Error("Read failed");
      return { technicians: [technician] };
    }
  };

  const initial = await assignAndCheckRoster(api, "fictional-job", technician.id);
  assert.equal(initial.technicians, null);
  assert.equal(initial.assigned, false);
  assert.match(initial.writeError, /interrupted/);
  const checked = await checkRosterAssignment(api, "fictional-job", technician.id);
  assert.equal(checked.assigned, true);
  assert.equal(writes, 1);
});

test("a missing roster payload leaves the assignment unconfirmed", async () => {
  const result = await checkRosterAssignment({ roster: async () => ({}) }, "fictional-job", technician.id);
  assert.deepEqual(result, { technicians: null, assigned: false });
});
