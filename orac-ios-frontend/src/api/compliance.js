import { request } from "./client.js";

const actions = "/hse/corrective-actions";
const post = (path, payload) => request(path, { method: "POST", body: JSON.stringify(payload) });

export const correctiveActions = {
  list: () => request(actions),
  assignees: () => request(`${actions}/assignees`),
  assign: (payload) => post(actions, payload),
  progress: (id, payload) => post(`${actions}/${encodeURIComponent(id)}/progress`, payload)
};

export const retentionPreview = () => post("/admin/retention/preview", {});
