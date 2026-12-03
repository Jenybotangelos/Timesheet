import { useState, useEffect, useRef } from "react";
import { createPortal } from "react-dom";

export interface TaskOption {
  id: number;
  name: string;
  description?: string;
}

// Task dropdown that shows a task's description when you hover it in the list.
// A native <select> can't do this: browsers don't show hover text on its options.
// The list is drawn in a portal with fixed positioning so the table's scroll box doesn't cut it off.
export default function TaskSelect({
  options,
  value,
  onChange,
  disabled,
  invalid,
}: {
  options: TaskOption[];
  value: number | null;
  onChange: (id: number | null) => void;
  disabled?: boolean;
  invalid?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [hovered, setHovered] = useState<TaskOption | null>(null);
  const [rect, setRect] = useState<DOMRect | null>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const selected = options.find((o) => o.id === value) || null;

  function toggle() {
    if (disabled) return;
    if (!open && buttonRef.current) setRect(buttonRef.current.getBoundingClientRect());
    setOpen(!open);
    setHovered(null);
  }

  function choose(id: number | null) {
    onChange(id);
    setOpen(false);
  }

  // Close on outside click, scroll or resize (the list is positioned once, when it opens)
  useEffect(() => {
    if (!open) return;
    const onMouseDown = (e: MouseEvent) => {
      const t = e.target as Node;
      if (!buttonRef.current?.contains(t) && !listRef.current?.contains(t)) setOpen(false);
    };
    const onScroll = (e: Event) => {
      if (!listRef.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    const onResize = () => setOpen(false);
    document.addEventListener("mousedown", onMouseDown);
    window.addEventListener("scroll", onScroll, true);
    window.addEventListener("resize", onResize);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onMouseDown);
      window.removeEventListener("scroll", onScroll, true);
      window.removeEventListener("resize", onResize);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  // Open upwards when there isn't room below
  const listHeight = 240;
  const openUp = rect ? rect.bottom + listHeight > window.innerHeight && rect.top > listHeight : false;
  // Description panel goes to the right of the list, or to the left on narrow screens
  const panelWidth = 260;
  const listWidth = rect ? Math.max(rect.width, 200) : 200;
  const panelOnRight = rect ? rect.left + listWidth + 8 + panelWidth < window.innerWidth : true;

  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        onClick={toggle}
        disabled={disabled}
        title={selected?.description || undefined}
        className={`w-full flex items-center justify-between gap-1 border ${
          invalid ? "border-red-400 ring-1 ring-red-400" : "border-white/30"
        } rounded-lg px-2 py-1.5 text-xs bg-white/10 text-white text-left focus:outline-none focus:ring-2 focus:ring-[#4fc3f7] disabled:opacity-40 disabled:cursor-not-allowed`}
      >
        <span className={`truncate ${selected ? "" : "text-white/70"}`}>{selected ? selected.name : "Select"}</span>
        <span className="text-white/50 text-[10px]">▾</span>
      </button>

      {open && rect &&
        createPortal(
          <div
            ref={listRef}
            style={{
              position: "fixed",
              left: rect.left,
              width: listWidth,
              ...(openUp ? { bottom: window.innerHeight - rect.top + 4 } : { top: rect.bottom + 4 }),
              zIndex: 1000,
            }}
          >
            <div className="bg-[#1e293b] border border-white/20 rounded-xl shadow-2xl py-1 overflow-y-auto" style={{ maxHeight: listHeight }}>
              <button
                type="button"
                onClick={() => choose(null)}
                onMouseEnter={() => setHovered(null)}
                className="w-full text-left px-3 py-1.5 text-xs text-white/60 hover:bg-white/10"
              >
                Select
              </button>
              {options.map((o) => (
                <button
                  key={o.id}
                  type="button"
                  onClick={() => choose(o.id)}
                  onMouseEnter={() => setHovered(o)}
                  onMouseLeave={() => setHovered((h) => (h?.id === o.id ? null : h))}
                  className={`w-full text-left px-3 py-1.5 text-xs hover:bg-white/10 ${
                    o.id === value ? "text-[#4fc3f7] font-medium" : "text-white"
                  }`}
                >
                  {o.name}
                </button>
              ))}
              {options.length === 0 && <div className="px-3 py-1.5 text-xs text-white/40">No tasks</div>}
            </div>

            {hovered && (
              <div
                className="absolute top-0 bg-[#0f172a] border border-[#4fc3f7]/40 rounded-lg shadow-2xl p-3 text-xs pointer-events-none"
                style={{ width: panelWidth, ...(panelOnRight ? { left: "100%", marginLeft: 8 } : { right: "100%", marginRight: 8 }) }}
              >
                <div className="font-semibold text-[#4fc3f7] mb-1">{hovered.name}</div>
                <div className="text-white/80 whitespace-pre-wrap break-words">
                  {hovered.description?.trim() || <span className="text-white/40 italic">No description</span>}
                </div>
              </div>
            )}
          </div>,
          document.body
        )}
    </>
  );
}
