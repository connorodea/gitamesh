"use client";

import { useEffect, useState } from "react";

export type SiteAccessMode = "default" | "auto_edit" | "plan" | "full_access";

const MODE_ORDER: readonly SiteAccessMode[] = [
  "default",
  "auto_edit",
  "plan",
  "full_access",
];

const MODE_META: Record<
  SiteAccessMode,
  { label: string; description: string; isBypass: boolean }
> = {
  default: {
    label: "Default permissions",
    description: "Prompts for confirmation before outside-workspace or network actions",
    isBypass: false,
  },
  auto_edit: {
    label: "Auto-accept edits",
    description: "Automatically applies workspace file edits; prompts for shell commands",
    isBypass: false,
  },
  plan: {
    label: "Plan mode",
    description: "Read-only research and planning before making changes",
    isBypass: false,
  },
  full_access: {
    label: "Full access",
    description: "Unrestricted access to the internet and any file on your computer",
    isBypass: true,
  },
};

export function AccessModeToast({
  initialMode = "full_access",
  onModeChange,
}: {
  initialMode?: SiteAccessMode;
  onModeChange?: (mode: SiteAccessMode) => void;
}) {
  const [mode, setMode] = useState<SiteAccessMode>(initialMode);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Tab" && event.shiftKey) {
        const target = event.target as HTMLElement | null;
        if (
          target &&
          (target.tagName === "INPUT" ||
            target.tagName === "TEXTAREA" ||
            target.tagName === "SELECT" ||
            target.tagName === "A" ||
            (target.tagName === "BUTTON" && !target.dataset.accessModeToggle) ||
            target.isContentEditable)
        ) {
          return;
        }
        event.preventDefault();
        setMode((prev) => {
          const idx = MODE_ORDER.indexOf(prev);
          const next = MODE_ORDER[(idx + 1) % MODE_ORDER.length]!;
          onModeChange?.(next);
          return next;
        });
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onModeChange]);

  const meta = MODE_META[mode];
  const cycle = () => {
    setMode((prev) => {
      const idx = MODE_ORDER.indexOf(prev);
      const next = MODE_ORDER[(idx + 1) % MODE_ORDER.length]!;
      onModeChange?.(next);
      return next;
    });
  };

  return (
    <div className="border-t border-white/[0.08] bg-[#121319]/85 px-4 py-3 backdrop-blur-2xl">
      <button
        type="button"
        data-access-mode-toggle="true"
        onClick={cycle}
        aria-label={`Current permission mode: ${meta.label}. Press Shift+Tab or click to cycle.`}
        className={`focus-ring group flex w-full items-center justify-between gap-4 rounded-2xl border px-4 py-3 text-left transition-all duration-200 ${
          meta.isBypass
            ? "border-[#e07a3c]/30 bg-[#1c1d24]/90 shadow-[inset_0_1px_0_0_rgba(255,255,255,0.16),0_10px_30px_rgba(0,0,0,0.45)] hover:border-[#e07a3c]/55"
            : "border-white/[0.12] bg-white/[0.045] shadow-[inset_0_1px_0_0_rgba(255,255,255,0.16)] hover:border-white/[0.24] hover:bg-white/[0.07]"
        }`}
      >
        <div className="flex items-center gap-3.5">
          <div
            className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border ${
              meta.isBypass
                ? "border-[#e07a3c]/35 bg-[#e07a3c]/15 text-[#e07a3c]"
                : "border-indigo-400/35 bg-indigo-500/15 text-indigo-300"
            }`}
          >
            {meta.isBypass ? (
              <svg
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.8"
                strokeLinecap="round"
                strokeLinejoin="round"
                className="h-5 w-5 shrink-0"
                aria-hidden="true"
              >
                <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" />
                <line x1="12" y1="8" x2="12" y2="12" />
                <line x1="12" y1="16" x2="12.01" y2="16" />
              </svg>
            ) : (
              <svg
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.8"
                strokeLinecap="round"
                strokeLinejoin="round"
                className="h-5 w-5 shrink-0"
                aria-hidden="true"
              >
                <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" />
              </svg>
            )}
          </div>
          <div>
            <div
              className={`text-[14px] font-semibold tracking-tight leading-tight ${
                meta.isBypass ? "text-[#e07a3c]" : "text-slate-100"
              }`}
            >
              {meta.label}
            </div>
            <div
              className={`mt-0.5 text-[12.5px] leading-snug ${
                meta.isBypass ? "text-[#e07a3c]/90" : "text-slate-400"
              }`}
            >
              {meta.description}
            </div>
          </div>
        </div>

        <div className="flex items-center gap-3">
          <kbd className="hidden rounded-md border border-white/[0.16] bg-white/[0.06] px-2 py-0.5 font-mono text-[10.5px] text-slate-300 shadow-[inset_0_1px_0_0_rgba(255,255,255,0.2)] sm:inline-block">
            Shift+Tab
          </kbd>
          <svg
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2.2"
            strokeLinecap="round"
            strokeLinejoin="round"
            className={`h-4 w-4 shrink-0 ${
              meta.isBypass ? "text-[#e07a3c]" : "text-indigo-300"
            }`}
            aria-hidden="true"
          >
            <polyline points="20 6 9 17 4 12" />
          </svg>
        </div>
      </button>
    </div>
  );
}
