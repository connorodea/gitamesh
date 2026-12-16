import Link from "next/link";
import { AgentMenuBarMonitor } from "@/components/AgentMenuBarMonitor";
import { Mark } from "@/components/Mark";

export const metadata = {
  title: "Gitamesh HUD — Cluely-Style macOS Agent Monitor",
  description:
    "Monitor AI coding agents communicating in real time from the translucent macOS menu bar HUD or web studio.",
};

export default function MonitorPage() {
  return (
    <div className="relative min-h-screen overflow-hidden bg-[#08090d] text-fg">
      {/* Cluely-style ambient radial light pools */}
      <div
        aria-hidden="true"
        className="pointer-events-none fixed inset-0 overflow-hidden"
      >
        <div className="absolute -top-44 left-1/2 h-[540px] w-[880px] -translate-x-1/2 rounded-full bg-gradient-to-tr from-indigo-500/18 via-sky-400/10 to-emerald-400/10 blur-[130px]" />
        <div className="absolute bottom-[-220px] right-[-120px] h-[460px] w-[620px] rounded-full bg-violet-500/12 blur-[140px]" />
      </div>

      {/* Floating Pill Header */}
      <header className="sticky top-4 z-40 mx-auto max-w-6xl px-6">
        <div className="flex items-center justify-between rounded-full border border-white/[0.14] bg-[#11131c]/75 px-5 py-2.5 shadow-[inset_0_1px_0_0_rgba(255,255,255,0.22),0_20px_50px_rgba(0,0,0,0.6)] backdrop-blur-2xl">
          <Link
            href="/"
            className="focus-ring flex items-center gap-2.5 text-sm font-semibold tracking-tight text-white"
          >
            <span className="flex h-7 w-7 items-center justify-center rounded-full border border-indigo-400/40 bg-gradient-to-br from-indigo-500/30 to-sky-400/20 shadow-[inset_0_1px_0_0_rgba(255,255,255,0.35)]">
              <Mark className="h-4 w-4 shrink-0 text-sky-300" />
            </span>
            <span>Gitamesh</span>
            <span className="rounded-full border border-indigo-400/30 bg-indigo-500/15 px-2.5 py-0.5 font-mono text-[10.5px] font-medium text-indigo-200">
              macOS HUD Overlay
            </span>
          </Link>

          <div className="flex items-center gap-3 font-mono text-xs text-slate-300">
            <span className="hidden items-center gap-1.5 rounded-full border border-white/[0.1] bg-white/[0.04] px-3 py-1 text-[11px] text-slate-300 sm:inline-flex">
              <span>Toggle bypass</span>
              <kbd className="rounded border border-white/20 bg-white/10 px-1.5 py-0.5 text-[10px] text-white">
                Shift+Tab
              </kbd>
            </span>
            <Link
              href="/"
              className="rounded-full border border-white/[0.12] bg-white/[0.05] px-3.5 py-1 text-xs text-slate-200 transition hover:border-white/25 hover:bg-white/10"
            >
              ← Overview
            </Link>
          </div>
        </div>
      </header>

      <main className="relative z-10 mx-auto max-w-6xl px-6 pb-16 pt-10">
        <div className="mb-8 max-w-3xl">
          <div className="mb-3 inline-flex items-center gap-2 rounded-full border border-white/[0.12] bg-white/[0.04] px-3 py-1 font-mono text-[11px] text-sky-300 shadow-[inset_0_1px_0_0_rgba(255,255,255,0.18)]">
            <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
            <span>Translucent Agent Communication HUD · Native macOS + Web</span>
          </div>
          <h1 className="bg-gradient-to-b from-white via-slate-100 to-slate-400 bg-clip-text text-3xl font-semibold tracking-tight text-transparent sm:text-4xl">
            Invisible until needed. Instant multi-agent telemetry.
          </h1>
          <p className="mt-3 text-[15px] leading-relaxed text-slate-400">
            Steer live AI coding agents (<code className="font-mono text-slate-200">/v1/agents</code>),
            dispatch and claim tasks (<code className="font-mono text-slate-200">/v1/tasks</code>),
            release advisory path locks (<code className="font-mono text-slate-200">/v1/locks</code>),
            broadcast steering directives (<code className="font-mono text-slate-200">/v1/messages</code>),
            and cycle{" "}
            <span className="font-medium text-[#e07a3c]">Full access</span> mode with{" "}
            <kbd className="rounded-md border border-white/15 bg-white/[0.06] px-1.5 py-0.5 font-mono text-xs text-slate-200 shadow-[inset_0_1px_0_0_rgba(255,255,255,0.2)]">
              Shift+Tab
            </kbd>{" "}
            against your local{" "}
            <code className="font-mono text-slate-200">gitamesh-daemon</code> on{" "}
            <code className="font-mono text-slate-200">127.0.0.1:8787</code>.
          </p>
        </div>

        <AgentMenuBarMonitor />
      </main>
    </div>
  );
}
