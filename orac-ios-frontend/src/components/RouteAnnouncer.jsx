import React, { useEffect, useRef, useState } from "react";
import { useLocation, useNavigationType } from "react-router-dom";
import { pageTitle } from "../pageTitle.js";

/**
 * On every page change: set the browser title, open the page at the top, move
 * keyboard focus to the content and tell screen readers which page opened.
 * Back and Forward keep the position the browser restores.
 */
export default function RouteAnnouncer({ navGroups, mainId = "main-content" }) {
  const { pathname } = useLocation();
  const navigationType = useNavigationType();
  const title = pageTitle(pathname, navGroups);
  const previousPath = useRef(pathname);
  const [announced, setAnnounced] = useState("");

  useEffect(() => { document.title = title; }, [title]);

  useEffect(() => {
    if (previousPath.current === pathname) return;
    previousPath.current = pathname;
    setAnnounced(title);
    if (navigationType !== "POP") window.scrollTo(0, 0);
    const main = document.getElementById(mainId);
    // Leave focus alone when the new page has already put it in one of its own fields.
    if (main && !main.contains(document.activeElement)) {
      main.tabIndex = -1; // focusable from code, but not a stop when tabbing
      main.focus({ preventScroll: true });
    }
  }, [pathname, navigationType, title, mainId]);

  return <p className="sr-only" role="status" aria-live="polite">{announced}</p>;
}
