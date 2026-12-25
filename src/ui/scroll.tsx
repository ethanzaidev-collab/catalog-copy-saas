"use client";

import { usePathname } from "next/navigation";
import { useLayoutEffect, useRef } from "react";

/**
 * A new page starts at its top. Next.js leaves the page where it was when the top of the new content is in view
 * already, and that cuts off the bar above it. Going back is left to the browser, which knows the old place.
 */
export function ScrollToTop() {
  const path = usePathname();
  const last = useRef(path);
  const back = useRef(false);
  useLayoutEffect(() => {
    const note = () => (back.current = true);
    addEventListener("popstate", note);
    return () => removeEventListener("popstate", note);
  }, []);
  useLayoutEffect(() => {
    if (last.current !== path && !back.current) scrollTo(0, 0);
    last.current = path;
    back.current = false;
  }, [path]);
  return null;
}
