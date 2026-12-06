// Pure helpers for forms where child choices depend on a client (period pack, contracts, dossier).
// The server remains the authority: these only stop a stale or foreign choice from being offered or kept.

export function tagClientId(tag) {
  return tag?.hierarchy_path?.find((node) => node.type === "client")?.id || tag?.client_id || null;
}

export function sitesForClient(sites, clientId) {
  if (!clientId) return [];
  return (sites || []).filter((site) => site.client_id === clientId && site.is_active !== false);
}

// Active tags of the client; a tag already saved on the record stays visible so history is never hidden.
export function tagsForClient(tags, clientId, keepId = "") {
  if (!clientId) return [];
  return (tags || []).filter((tag) => tagClientId(tag) === clientId && (tag.is_active !== false || tag.id === keepId));
}

export function childEmptyMessage({ parentChosen, parentNoun, childCount, childNoun, loadFailed }) {
  if (loadFailed) return `The ${childNoun} list could not load. Try again.`;
  if (!parentChosen) return `Choose a ${parentNoun} first.`;
  return childCount ? "" : `No active ${childNoun} is registered for this ${parentNoun}. Ask an Administrator to add it.`;
}

// Changing the parent clears every dependent value that is not valid for the new parent.
export function clearDependents(form, keys, isValid) {
  const next = { ...form };
  for (const key of keys) if (next[key] && !(isValid?.[key]?.(next[key]) ?? false)) next[key] = "";
  return next;
}
