import React, { useEffect, useId, useRef, useState } from "react";
import { Link, NavLink, useLocation } from "react-router-dom";
import BrandMark from "../ui/BrandMark.jsx";
import Button from "../ui/Button.jsx";

export const NAV_ICONS = {
  workspace: "M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4zM13 13h7v7h-7z",
  commercial: "M6 3h8l4 4v14H6z M14 3v4h4",
  "field-work": "M9 4h6v3H9z M7 5H5v16h14V5h-2 M9 14l2 2 4-4",
  "safety-assets": "M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6z M9 12l2 2 4-4",
  inventory: "M3 8l9-5 9 5v8l-9 5-9-5z M3 8l9 5 9-5 M12 13v8",
  reports: "M5 20V10M12 20V4M19 20v-7",
  "paper-records": "M4 7h16v13H4z M4 7l2-4h12l2 4 M9 11h6",
  office: "M4 21V5l8-3 8 3v16 M9 21v-4h6v4 M8 8h2 M14 8h2 M8 12h2 M14 12h2",
  people: "M9 11a3 3 0 100-6 3 3 0 000 6z M3 20c0-3 2.7-5 6-5s6 2 6 5 M16 5.5a3 3 0 010 5.5 M18 15c2 .6 3 2.2 3 5",
  requests: "M4 5h16v11H8l-4 4z M8 9h8 M8 12h5",
  "more-tools": "M14.7 6.3a4 4 0 00-5.4 5.4L3 18l3 3 6.3-6.3a4 4 0 005.4-5.4l-2.5 2.5-2.5-.5-.5-2.5z"
};

const ITEM_ICONS = {
  "/": NAV_ICONS.workspace,
  "/worksheets": "M12 7v5l3 2 M21 12a9 9 0 11-18 0 9 9 0 0118 0z",
  "/daily-timesheets": "M5 4h14v17H5z M9 2v4 M15 2v4 M5 10h14 M9 15h6",
  "/contractor-logs": NAV_ICONS["paper-records"],
  "/kiosk": "M4 5h16v11H4z M9 20h6 M12 16v4",
  "/inventory": NAV_ICONS.inventory,
  "/reports": NAV_ICONS.reports,
  "/contracts": "M7 3h8l4 4v14H7z M15 3v4h4 M10 13h6 M10 17h6",
  "/quotations": NAV_ICONS.commercial,
  "/finance": "M3 7h18v10H3z M12 12m-2.5 0a2.5 2.5 0 105 0 2.5 2.5 0 10-5 0",
  "/documents": "M6 3h8l4 4v14H6z M14 3v4h4 M9 13h6 M9 17h6",
  "/admin": "M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6z",
  "/operational-data": "M4 6c0-1.7 3.6-3 8-3s8 1.3 8 3-3.6 3-8 3-8-1.3-8-3z M4 6v6c0 1.7 3.6 3 8 3s8-1.3 8-3V6 M4 12v6c0 1.7 3.6 3 8 3s8-1.3 8-3v-6",
  "/job-cards": "M4 7h16v13H4z M9 7V4h6v3 M4 13h16",
  "/invoice-readiness": "M9 12l2 2 4-4 M5 3h14v18l-3-2-2 2-2-2-2 2-2-2-3 2z",
  "/imports": "M12 3v12 M7 10l5 5 5-5 M4 21h16",
  "/internal-requests": "M4 5h16v11H8l-4 4z",
  "/service-requests": "M4 4h16v16H4z M8 9h8 M8 13h5",
  "/portal": "M3 11l9-8 9 8 M5 10v10h14V10",
  "/monthly-worksheets": "M5 4h14v17H5z M9 2v4 M15 2v4 M5 10h14",
  // Every menu page has its own picture, so the collapsed rail never shows two identical dots.
  "/internal-meetings": NAV_ICONS.people,
  "/employment": "M3 5h18v14H3z M8 11a2 2 0 100-4 2 2 0 000 4z M5 16c.5-1.8 1.7-3 3-3s2.5 1.2 3 3 M14 9h4 M14 13h4",
  "/office-report": NAV_ICONS.office,
  "/bills": "M6 3h12v18l-3-2-3 2-3-2-3 2z M9 8h6 M9 12h6 M9 16h3",
  "/timesheet-workflow": "M4 7h11 M12 4l3 3-3 3 M20 17H9 M12 14l-3 3 3 3",
  "/procurement": "M3 4h2l2.4 11h11.1L21 7H6.3 M9 20a1 1 0 100-2 1 1 0 000 2z M18 20a1 1 0 100-2 1 1 0 000 2z",
  "/fleet": "M3 6h11v10H3z M14 10h4l3 3v3h-7 M7 19a2 2 0 100-4 2 2 0 000 4z M17 19a2 2 0 100-4 2 2 0 000 4z",
  "/hse": "M12 3l9 16H3z M12 10v4 M12 17h.01",
  "/artisans": "M12 14a5 5 0 100-10 5 5 0 000 10z M8.5 13L7 21l5-3 5 3-1.5-8",
  "/surveys": "M12 21s-7-6-7-11a7 7 0 1114 0c0 5-7 11-7 11z M12 12a2 2 0 100-4 2 2 0 000 4z",
  "/feedback": "M12 3l2.7 5.6 6.1.9-4.4 4.3 1 6.1L12 17l-5.4 2.9 1-6.1L3.2 9.5l6.1-.9z",
  "/qr-tools": "M4 4h6v6H4z M14 4h6v6h-6z M4 14h6v6H4z M14 14h2v2h-2z M18 14h2 M14 18h2 M18 18h2v2",
  "/telemetry": "M3 12h4l3-8 4 16 3-8h4",
  "/attendance": "M9 11a4 4 0 100-8 4 4 0 000 8z M2 21c0-4 3-6 7-6s7 2 7 6 M16 11l2 2 4-4"
};
const DEFAULT_ICON = "M12 12m-2 0a2 2 0 104 0 2 2 0 10-4 0";

function Icon({ d, className = "h-5 w-5" }) {
  return (
    <svg className={`${className} shrink-0`} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="1.7" aria-hidden="true">
      <path strokeLinecap="round" strokeLinejoin="round" d={d} />
    </svg>
  );
}

function Chevron({ open }) {
  return (
    <svg className={`h-4 w-4 shrink-0 transition-transform duration-150 ${open ? "rotate-90" : ""}`} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M9 6l6 6-6 6" />
    </svg>
  );
}

const isPathActive = (item, pathname) => (item.path === "/" ? pathname === "/" : pathname.startsWith(item.path));

function CountBadge({ badge, compact = false }) {
  if (!badge) return null;
  return (
    <span
      aria-hidden="true"
      title={badge.description}
      className={`shrink-0 rounded-full bg-orac-info-bg px-1.5 text-ux-caption font-semibold tabular-nums text-orac-info-text ${compact ? "absolute right-0 top-0" : ""}`}
    >
      {badge.value > 99 ? "99+" : badge.value}
    </span>
  );
}

function ItemWithChildren({ item, pathname, search, onNavigate }) {
  const active = isPathActive(item, pathname);
  const [open, setOpen] = useState(active);
  useEffect(() => { if (active) setOpen(true); }, [active]);
  const current = new URLSearchParams(search).get("status") || "all";
  const panelId = `sidebar-sub-${item.path.replace(/\W/g, "") || "root"}`;

  return (
    <div>
      <Button
 variant="bare"
        type="button"
        aria-expanded={open}
        aria-controls={panelId}
        aria-description={item.badge?.description}
        onClick={() => setOpen((v) => !v)}
        className={`orac-sidebar-item ${active ? "orac-sidebar-item-active" : ""}`}
      >
        <Icon d={ITEM_ICONS[item.path] || DEFAULT_ICON} />
        <span className="flex-1 text-left">{item.label}</span>
        <CountBadge badge={item.badge} />
        <Chevron open={open} />
      </Button>
      {open && (
        <ul id={panelId} className="orac-sidebar-sub">
          {item.children.map((child) => {
            const childActive = active && current === child.key;
            return (
              <li key={child.key}>
                <Link
                  to={{ pathname: child.path, search: child.search }}
                  onClick={onNavigate}
                  aria-current={childActive ? "page" : undefined}
                  aria-description={child.badge?.description}
                  className={`orac-sidebar-subitem ${childActive ? "orac-sidebar-subitem-active" : ""}`}
                >
                  {child.label} <CountBadge badge={child.badge} />
                </Link>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

function SidebarItem({ item, pathname, search, onNavigate }) {
  if (item.children?.length) return <ItemWithChildren item={item} pathname={pathname} search={search} onNavigate={onNavigate} />;
  return (
    <NavLink
      to={item.path}
      end={item.path === "/"}
      onClick={onNavigate}
      aria-description={item.badge?.description}
      className={({ isActive }) => `orac-sidebar-item ${isActive ? "orac-sidebar-item-active" : ""}`}
    >
      <Icon d={ITEM_ICONS[item.path] || DEFAULT_ICON} />
      <span className="flex-1 text-left">{item.label}</span>
      <CountBadge badge={item.badge} />
    </NavLink>
  );
}

function SidebarGroup({ group, pathname, search, onNavigate, expanded, onToggle }) {
  const hasActive = group.items.some((item) => isPathActive(item, pathname));
  const open = hasActive || expanded;
  const listId = useId();
  const single = group.items.length === 1 && !["office","reports","people","requests"].includes(group.id);

  return (
    <div className="orac-sidebar-group">
      {single ? null : (
        <Button
 variant="bare"
          aria-expanded={open}
          aria-controls={listId}
          onClick={onToggle}
          disabled={hasActive}
          className="orac-sidebar-group-label"
        >
          <span className="min-w-0 flex-1 text-left">{group.label}</span>
          <span className="orac-sidebar-chevron"><Chevron open={open} /></span>
        </Button>
      )}
      {(single || open) && (
        <div id={listId} className={single ? "space-y-0.5" : "orac-sidebar-group-items"}>
          {group.items.map((item) => (
            <SidebarItem key={item.path} item={item} pathname={pathname} search={search} onNavigate={onNavigate} />
          ))}
        </div>
      )}
    </div>
  );
}

/**
 * Brand, role-gated grouped navigation and the signed-in user card.
 * Used by the persistent desktop sidebar and by the mobile drawer.
 */
export default function SidebarPanel({ user, navGroups, onLogout, onNavigate, onClose, compact = false }) {
  const { pathname, search } = useLocation();
  const initials = (user?.name || user?.email || "U").slice(0, 2).toUpperCase();
  const storageKey = `orac:sidebar-groups:${user?.id || user?.role || "unknown"}`;
  const [expandedGroups, setExpandedGroups] = useState([]);

  useEffect(() => {
    try {
      const saved = JSON.parse(sessionStorage.getItem(storageKey) || "[]");
      setExpandedGroups(Array.isArray(saved) ? saved : []);
    } catch {
      setExpandedGroups([]);
    }
  }, [storageKey]);

  const navigationRef = useRef(null);
  const inDrawer = Boolean(onClose);
  useEffect(() => {
    if (!inDrawer) return;
    // Wait for the parent to open the native dialog and lay out the drawer.
    const frame = requestAnimationFrame(() => {
      const navigation = navigationRef.current;
      const active = navigation?.querySelector('[aria-current="page"]')
        ?? navigation?.querySelector(".orac-sidebar-item-active");
      if (!active) return;

      const viewport = navigation.getBoundingClientRect();
      const item = active.getBoundingClientRect();
      if (item.top < viewport.top) navigation.scrollTop += item.top - viewport.top;
      else if (item.bottom > viewport.bottom) navigation.scrollTop += item.bottom - viewport.bottom;
    });
    return () => cancelAnimationFrame(frame);
  }, [inDrawer, pathname, search]);

  function saveGroups(groups) {
    setExpandedGroups(groups);
    try {
      sessionStorage.setItem(storageKey, JSON.stringify(groups));
    } catch {
      // Navigation remains usable with browser storage disabled.
    }
  }

  if (compact) {
    return (
      <div className="flex h-full min-h-0 flex-col">
        <div className="flex shrink-0 justify-center py-4"><BrandMark size={44} /></div>
        <nav aria-label="Primary" className="min-h-0 flex-1 overflow-y-auto px-2 pb-3">
          {navGroups.map((group) => (
            <ul key={group.id} aria-label={group.label} className="orac-sidebar-rail-group space-y-1 py-2">
              {group.items.map((item) => (
                <li key={item.path}>
                  <NavLink
                    to={item.path}
                    end={item.path === "/"}
                    title={item.label}
                    aria-label={item.label}
                    aria-description={item.badge?.description}
                    className={({ isActive }) => `orac-sidebar-item relative min-h-11 !justify-center !px-0 ${isActive ? "orac-sidebar-item-active" : ""}`}
                  >
                    <Icon d={ITEM_ICONS[item.path] || DEFAULT_ICON} />
                    <CountBadge badge={item.badge} compact />
                  </NavLink>
                </li>
              ))}
            </ul>
          ))}
        </nav>
      </div>
    );
  }

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="orac-sidebar-brand">
        <BrandMark size={44} />
        <div className="min-w-0 flex-1">
          <div className="break-words text-ux-sub font-extrabold tracking-wide">ORAC SYSTEMS</div>
          <div className="break-words text-ux-secondary orac-sidebar-muted">Operational Portal</div>
        </div>
        {onClose && (
          <Button variant="bare" onClick={onClose} aria-label="Close navigation menu" className="orac-sidebar-close">
            <svg className="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="M18 6L6 18M6 6l12 12" /></svg>
          </Button>
        )}
      </div>

      <nav ref={navigationRef} aria-label="Primary" className="orac-sidebar-nav">
        {expandedGroups.length > 0 && (
          <Button variant="bare" className="orac-sidebar-collapse-all" onClick={() => saveGroups([])}>
            Collapse other groups
          </Button>
        )}
        {navGroups.map((group) => (
          <SidebarGroup key={group.id} group={group} pathname={pathname} search={search} onNavigate={onNavigate}
            expanded={expandedGroups.includes(group.id)}
            onToggle={() => saveGroups(expandedGroups.includes(group.id)
              ? expandedGroups.filter((id) => id !== group.id)
              : [...expandedGroups, group.id])} />
        ))}
      </nav>

      <div className="orac-sidebar-user">
        <div className="orac-sidebar-avatar" aria-hidden="true">{initials}</div>
        <div className="min-w-0 flex-1">
          <div className="truncate text-ux-secondary font-semibold">{user?.name || user?.email}</div>
          {user?.role && <div className="truncate text-ux-secondary orac-sidebar-muted">{user.role}</div>}
        </div>
        <Button variant="bare" onClick={onLogout} className="orac-sidebar-signout">Sign out</Button>
      </div>
    </div>
  );
}
