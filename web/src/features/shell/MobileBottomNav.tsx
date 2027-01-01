import { NavLink, useLocation } from "react-router-dom";
import { Database, Inbox, LayoutDashboard, Menu, Sparkles } from "lucide-react";
import { cn } from "@/lib/utils";

interface MobileBottomNavProps {
  inboxCount: number;
  onOpenMore: () => void;
}

const ITEMS = [
  { to: "/", label: "Projects", icon: LayoutDashboard, end: true, matchPrefix: "/projects/" },
  { to: "/inbox", label: "Inbox", icon: Inbox, end: false },
  { to: "/data", label: "Data", icon: Database, end: false },
  { to: "/hub", label: "Skills", icon: Sparkles, end: false },
] as const;

export function MobileBottomNav({ inboxCount, onOpenMore }: MobileBottomNavProps) {
  const location = useLocation();

  return (
    <nav
      aria-label="Mobile navigation"
      data-testid="mobile-bottom-nav"
      className="fixed inset-x-0 bottom-0 z-30 border-t border-border bg-sidebar/95 backdrop-blur-sm pb-[env(safe-area-inset-bottom)] md:hidden"
    >
      <div className="grid grid-cols-5">
        {ITEMS.map((item) => {
          const Icon = item.icon;
          const prefixActive =
            "matchPrefix" in item && location.pathname.startsWith(item.matchPrefix);
          const isRouteActive = item.end
            ? location.pathname === item.to
            : location.pathname === item.to || location.pathname.startsWith(`${item.to}/`);
          return (
            <NavLink
              key={item.to}
              to={item.to}
              end={item.end}
              aria-current={isRouteActive || prefixActive ? "page" : undefined}
              className={({ isActive }) =>
                cn(
                  "relative flex min-h-[52px] flex-col items-center justify-center gap-0.5 px-1 py-1.5 text-[11px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                  isActive || prefixActive
                    ? "text-primary"
                    : "text-muted-foreground hover:text-foreground"
                )
              }
            >
              <span className="relative inline-flex items-center justify-center">
                <Icon className="h-[19px] w-[19px]" aria-hidden="true" />
                {item.to === "/inbox" && inboxCount > 0 && (
                  <span
                    data-testid="mobile-nav-inbox-badge"
                    className="absolute -right-2.5 -top-1.5 inline-flex h-[16px] min-w-[16px] items-center justify-center rounded-full bg-warning px-1 text-[10px] font-bold leading-none text-on-status tabular-nums"
                  >
                    {inboxCount > 99 ? "99+" : inboxCount}
                  </span>
                )}
              </span>
              <span className="truncate leading-tight">{item.label}</span>
            </NavLink>
          );
        })}

        <button
          type="button"
          onClick={onOpenMore}
          data-testid="mobile-nav-more-btn"
          aria-label="Open full navigation menu"
          className="flex min-h-[52px] flex-col items-center justify-center gap-0.5 px-1 py-1.5 text-[11px] font-medium text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        >
          <Menu className="h-[19px] w-[19px]" aria-hidden="true" />
          <span className="truncate leading-tight">More</span>
        </button>
      </div>
    </nav>
  );
}
