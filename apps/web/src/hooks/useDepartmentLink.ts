// A link to one department on a project or organization page (…#operations) scrolls to its section.
import { useEffect } from 'react';
import { useLocation } from 'react-router';

/** The id of a department's section on the page. */
export const departmentAnchor = (id: string): string => `department-${id}`;

/** Call it in the component that draws the departments: it scrolls once they are on the page. */
export function useDepartmentLink(): void {
  const { hash } = useLocation();
  useEffect(() => {
    if (hash) document.getElementById(departmentAnchor(hash.slice(1)))?.scrollIntoView({ block: 'center' });
  }, [hash]);
}
