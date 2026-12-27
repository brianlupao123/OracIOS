// The browser title for each page, taken from the menu so the two always use the same words.
export const APP_TITLE = "ORAC Operations Portal";

export function pageTitle(pathname, navGroups = []) {
  const path = String(pathname || "/").replace(/\/+$/, "") || "/";
  const items = navGroups.flatMap((group) => group.items || []);
  const exact = items.find((item) => item.path === path);
  // A detail page such as /job-cards/123 belongs to the menu entry it was opened from.
  const parent = items
    .filter((item) => item.path && item.path !== "/" && path.startsWith(`${item.path}/`))
    .sort((a, b) => b.path.length - a.path.length)[0];
  const label = (exact || parent)?.label;
  return label ? `${label} | ORAC` : APP_TITLE;
}

// Shown on Home after a link the person cannot use. It never names the page they were refused.
export function returnNotice(reason, role) {
  if (reason === "no-access") {
    return `That page is not part of the ${role} role, so you are back on your Home page. If you need it for your work, ask the ORAC administrator.`;
  }
  if (reason === "not-found") {
    return "That page does not exist or has moved, so you are back on your Home page. Use the menu to find what you need.";
  }
  return "";
}
