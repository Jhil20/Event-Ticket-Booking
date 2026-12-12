import { useEffect } from 'react';

/**
 * Updates `document.title` for the active route.
 */
export const useDocumentTitle = (title: string): void => {
  useEffect(() => {
    document.title = title;
  }, [title]);
};
