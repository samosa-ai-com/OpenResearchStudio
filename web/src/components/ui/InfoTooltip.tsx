import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { HelpCircle } from "lucide-react";
import { cn } from "@/lib/utils";

export interface InfoTooltipProps {
  content: ReactNode;
  title?: string;
  side?: "top" | "bottom" | "left" | "right";
  className?: string;
}

interface FloatingPosition {
  top: number;
  left: number;
  actualSide: "top" | "bottom" | "left" | "right";
}

const VIEWPORT_MARGIN = 8;
const OFFSET = 8;

function computePosition(
  triggerRect: DOMRect,
  tipRect: DOMRect,
  preferredSide: "top" | "bottom" | "left" | "right"
): FloatingPosition {
  const vw = window.innerWidth;
  const vh = window.innerHeight;

  const candidates: Array<"top" | "bottom" | "left" | "right"> = [
    preferredSide,
    preferredSide === "top"
      ? "bottom"
      : preferredSide === "bottom"
        ? "top"
        : preferredSide === "left"
          ? "right"
          : "left",
    "bottom",
    "top",
    "right",
    "left",
  ];

  const fits = (side: "top" | "bottom" | "left" | "right"): boolean => {
    if (side === "top") return triggerRect.top - OFFSET - tipRect.height >= VIEWPORT_MARGIN;
    if (side === "bottom") return triggerRect.bottom + OFFSET + tipRect.height <= vh - VIEWPORT_MARGIN;
    if (side === "left") return triggerRect.left - OFFSET - tipRect.width >= VIEWPORT_MARGIN;
    return triggerRect.right + OFFSET + tipRect.width <= vw - VIEWPORT_MARGIN;
  };

  const actualSide = candidates.find(fits) ?? preferredSide;

  let top = 0;
  let left = 0;

  if (actualSide === "top") {
    top = triggerRect.top - OFFSET - tipRect.height;
    left = triggerRect.left + triggerRect.width / 2 - tipRect.width / 2;
  } else if (actualSide === "bottom") {
    top = triggerRect.bottom + OFFSET;
    left = triggerRect.left + triggerRect.width / 2 - tipRect.width / 2;
  } else if (actualSide === "left") {
    top = triggerRect.top + triggerRect.height / 2 - tipRect.height / 2;
    left = triggerRect.left - OFFSET - tipRect.width;
  } else {
    top = triggerRect.top + triggerRect.height / 2 - tipRect.height / 2;
    left = triggerRect.right + OFFSET;
  }

  left = Math.max(VIEWPORT_MARGIN, Math.min(vw - tipRect.width - VIEWPORT_MARGIN, left));
  top = Math.max(VIEWPORT_MARGIN, Math.min(vh - tipRect.height - VIEWPORT_MARGIN, top));

  return { top, left, actualSide };
}

export function InfoTooltip({
  content,
  title,
  side = "top",
  className,
}: InfoTooltipProps) {
  const tooltipId = useId();
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const tipRef = useRef<HTMLDivElement | null>(null);
  const leaveTimerRef = useRef<number | null>(null);

  const [hoverOpen, setHoverOpen] = useState(false);
  const [focusOpen, setFocusOpen] = useState(false);
  const [pinned, setPinned] = useState(false);
  const [position, setPosition] = useState<FloatingPosition | null>(null);

  const isOpen = hoverOpen || focusOpen || pinned;

  const clearLeaveTimer = useCallback(() => {
    if (leaveTimerRef.current !== null) {
      window.clearTimeout(leaveTimerRef.current);
      leaveTimerRef.current = null;
    }
  }, []);

  const closeAll = useCallback(() => {
    clearLeaveTimer();
    setHoverOpen(false);
    setFocusOpen(false);
    setPinned(false);
  }, [clearLeaveTimer]);

  const updatePosition = useCallback(() => {
    const triggerEl = triggerRef.current;
    const tipEl = tipRef.current;
    if (!triggerEl || !tipEl) return;
    const next = computePosition(
      triggerEl.getBoundingClientRect(),
      tipEl.getBoundingClientRect(),
      side
    );
    setPosition(next);
  }, [side]);

  useLayoutEffect(() => {
    if (!isOpen) {
      setPosition(null);
      return;
    }
    updatePosition();
  }, [isOpen, content, title, updatePosition]);

  useEffect(() => {
    if (!isOpen) return;

    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        event.stopPropagation();
        closeAll();
      }
    }

    function handlePointerDown(event: MouseEvent) {
      const target = event.target as Node | null;
      if (
        triggerRef.current?.contains(target) ||
        tipRef.current?.contains(target)
      ) {
        return;
      }
      closeAll();
    }

    function handleReposition() {
      updatePosition();
    }

    window.addEventListener("keydown", handleKeyDown, true);
    document.addEventListener("mousedown", handlePointerDown);
    window.addEventListener("resize", handleReposition);
    window.addEventListener("scroll", handleReposition, true);

    return () => {
      window.removeEventListener("keydown", handleKeyDown, true);
      document.removeEventListener("mousedown", handlePointerDown);
      window.removeEventListener("resize", handleReposition);
      window.removeEventListener("scroll", handleReposition, true);
    };
  }, [isOpen, closeAll, updatePosition]);

  useEffect(() => () => clearLeaveTimer(), [clearLeaveTimer]);

  const handleMouseEnter = () => {
    clearLeaveTimer();
    setHoverOpen(true);
  };

  const handleMouseLeave = () => {
    clearLeaveTimer();
    leaveTimerRef.current = window.setTimeout(() => {
      setHoverOpen(false);
    }, 100);
  };

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        aria-label={title ? `Info: ${title}` : "More information"}
        aria-describedby={isOpen ? tooltipId : undefined}
        aria-expanded={pinned ? true : undefined}
        onClick={(e) => {
          e.stopPropagation();
          setPinned((prev) => !prev);
        }}
        onMouseEnter={handleMouseEnter}
        onMouseLeave={handleMouseLeave}
        onFocus={() => setFocusOpen(true)}
        onBlur={() => setFocusOpen(false)}
        className={cn(
          "inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-full text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
          isOpen && "text-foreground",
          className
        )}
      >
        <HelpCircle className="h-3.5 w-3.5" aria-hidden="true" />
      </button>

      {isOpen &&
        typeof document !== "undefined" &&
        createPortal(
          <div
            ref={tipRef}
            id={tooltipId}
            role="tooltip"
            data-side={position?.actualSide ?? side}
            onMouseEnter={handleMouseEnter}
            onMouseLeave={handleMouseLeave}
            style={
              position
                ? { top: `${position.top}px`, left: `${position.left}px` }
                : { top: "-9999px", left: "-9999px" }
            }
            className="fixed z-50 max-w-xs rounded-lg border border-border bg-popover p-2.5 text-xs leading-relaxed text-popover-foreground shadow-lg transition-opacity duration-150"
          >
            {title && (
              <div className="mb-1 font-medium text-popover-foreground">
                {title}
              </div>
            )}
            <div className="text-muted-foreground">{content}</div>
          </div>,
          document.body
        )}
    </>
  );
}

export default InfoTooltip;
