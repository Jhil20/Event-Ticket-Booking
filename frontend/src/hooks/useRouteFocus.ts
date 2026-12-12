import { useEffect, useRef } from 'react';
import { useLocation } from 'react-router-dom';

/**
 * Moves keyboard/screen-reader focus to the primary heading (or `<main>` fallback)
 * whenever the route pathname changes after initial mount.
 */
export const useRouteFocus = (): void => {
  const { pathname } = useLocation();
  const previousPathRef = useRef(pathname);

  useEffect(() => {
    if (previousPathRef.current === pathname) {
      return;
    }
    previousPathRef.current = pathname;

    const mainElement = document.getElementById('main-content');
    const heading = mainElement?.querySelector('h1');
    const target = heading instanceof HTMLElement ? heading : mainElement;

    if (target) {
      if (!target.hasAttribute('tabindex')) {
        target.setAttribute('tabindex', '-1');
      }
      target.focus({ preventScroll: true });
    }
  }, [pathname]);
};
