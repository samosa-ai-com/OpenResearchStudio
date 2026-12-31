import type { ReactNode } from "react";
import { Link, useInRouterContext } from "react-router-dom";

/** A link that also works where there is no router, as in tests of a single page. */
export function SafeLink({
  to,
  className,
  children,
}: {
  to: string;
  className?: string;
  children: ReactNode;
}) {
  const inRouter = useInRouterContext();
  if (inRouter) {
    return (
      <Link to={to} className={className}>
        {children}
      </Link>
    );
  }
  return (
    <a href={to} className={className}>
      {children}
    </a>
  );
}
