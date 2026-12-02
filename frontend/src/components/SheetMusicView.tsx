"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ChevronDown,
  Download,
  FileCode2,
  FileMusic,
  FileText,
  Loader2,
  Minus,
  Music,
  Navigation,
  Plus,
  RefreshCw,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";
import type { Job, SheetInstrument } from "@/types/studioflow";
import { usePlayer } from "@/context/PlayerContext";
import { useTheme } from "@/context/ThemeContext";
import { useToast } from "@/context/ToastContext";
import { api, getCoverUrl } from "@/lib/api";
import {
  GenerateSheetModal,
  InstrumentPickerGrid,
} from "@/components/GenerateSheetModal";
import { Tooltip } from "@/components/Tooltip";
import { MetaChip, ToolbarButton } from "@/components/ui/controls";

interface SheetMusicViewProps {
  activeJob?: Job | null;
  preferredInstrument?: SheetInstrument | null;
  onJobQueued?: () => void;
  onClose?: () => void;
}

// Lightweight structural type for dynamic OpenSheetMusicDisplay instance
interface OsmdInstanceLike {
  zoom: number;
  TransposeCalculator?: unknown;
  Sheet?: { Transpose: number } | null;
  Drawer?: {
    Backends?: Array<{
      getSvgElement?: () => SVGSVGElement | undefined;
    }>;
  };
  cursor?: {
    show: () => void;
    hide: () => void;
    reset: () => void;
    next: () => void;
    cursorElement?: HTMLElement | null;
    iterator?: {
      EndReached?: boolean;
      currentTimeStamp?: { RealValue: number };
    };
  };
  load: (content: string) => Promise<void>;
  render: () => void;
  clear: () => void;
}

function sanitizePdfFilename(title: string, instrumentLabel: string): string {
  const clean = (title || "StudioFlow Sheet")
    .replace(/[\\/:*?"<>|\r\n]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 88);
  return `${clean || "StudioFlow Sheet"} - ${instrumentLabel}.pdf`;
}

function extractTempoFromMusicXml(xml: string): number | null {
  const match =
    xml.match(/<sound[^>]*\btempo="([\d.]+)"/i) ??
    xml.match(/<per-minute>\s*([\d.]+)\s*<\/per-minute>/i);
  if (!match?.[1]) return null;
  const parsed = Number(match[1]);
  return Number.isFinite(parsed) && parsed >= 30 && parsed <= 260
    ? parsed
    : null;
}

export function SheetMusicView({
  activeJob,
  preferredInstrument,
  onJobQueued,
  onClose,
}: SheetMusicViewProps) {
  const {
    currentTrack,
    isPlaying,
    currentTime,
    currentAnalysis,
    currentStems,
    currentSheets,
    sheetsLoading,
    transposeSemitones,
    getPreciseAudioTime,
    refreshCurrentSheets,
  } = usePlayer();
  const { resolvedTheme } = useTheme();
  const { showToast } = useToast();

  const isLight = resolvedTheme === "light";
  const cover = currentTrack ? getCoverUrl(currentTrack) : null;

  const [activeInstrument, setActiveInstrument] =
    useState<SheetInstrument | null>(null);
  const [pickerInstrument, setPickerInstrument] =
    useState<SheetInstrument>("piano");
  const [generateModalOpen, setGenerateModalOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [canceling, setCanceling] = useState(false);
  const [deleting, setDeleting] = useState(false);

  const [xmlContent, setXmlContent] = useState<string | null>(null);
  const [xmlLoading, setXmlLoading] = useState(false);
  const [xmlError, setXmlError] = useState<string | null>(null);
  const [osmdReady, setOsmdReady] = useState(false);

  const [zoom, setZoom] = useState<number>(1.0);
  const [followCursor, setFollowCursor] = useState<boolean>(true);
  const [exportMenuOpen, setExportMenuOpen] = useState<boolean>(false);
  const [exportingPdf, setExportingPdf] = useState<boolean>(false);

  const containerRef = useRef<HTMLDivElement | null>(null);
  const osmdRef = useRef<OsmdInstanceLike | null>(null);
  const lastCursorYRef = useRef<number>(-999);
  const exportMenuRef = useRef<HTMLDivElement | null>(null);

  const isGenerating = Boolean(activeJob);

  // Respect preferred instrument hint when jumping from Stem Mixer
  useEffect(() => {
    if (preferredInstrument) {
      setPickerInstrument(preferredInstrument);
      if (currentSheets.some((s) => s.instrument === preferredInstrument)) {
        setActiveInstrument(preferredInstrument);
      }
    }
  }, [preferredInstrument, currentSheets]);

  // Keep activeInstrument synced cleanly to the track's available generated sheets
  useEffect(() => {
    if (currentSheets.length === 0) {
      setActiveInstrument(null);
      setXmlContent(null);
      return;
    }
    setActiveInstrument((prev) => {
      if (prev && currentSheets.some((s) => s.instrument === prev)) {
        return prev;
      }
      if (
        preferredInstrument &&
        currentSheets.some((s) => s.instrument === preferredInstrument)
      ) {
        return preferredInstrument;
      }
      return currentSheets[0].instrument;
    });
  }, [currentTrack?.id, currentSheets, preferredInstrument]);

  // Close export dropdown on outside click
  useEffect(() => {
    if (!exportMenuOpen) return;
    const handleClick = (e: MouseEvent) => {
      if (
        exportMenuRef.current &&
        !exportMenuRef.current.contains(e.target as Node)
      ) {
        setExportMenuOpen(false);
      }
    };
    window.addEventListener("mousedown", handleClick);
    return () => window.removeEventListener("mousedown", handleClick);
  }, [exportMenuOpen]);

  const activeSheet = useMemo(
    () =>
      currentSheets.find((s) => s.instrument === activeInstrument) ?? null,
    [currentSheets, activeInstrument]
  );

  // Fetch `.musicxml` whenever track or selected generated sheet changes
  useEffect(() => {
    if (!currentTrack || !activeSheet) {
      setXmlContent(null);
      setXmlError(null);
      setOsmdReady(false);
      return;
    }
    let cancelled = false;
    setXmlLoading(true);
    setXmlError(null);
    setOsmdReady(false);

    void api
      .fetchSheetMusicXml(currentTrack.id, activeSheet.instrument)
      .then((xml) => {
        if (!cancelled) {
          setXmlContent(xml);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setXmlError(
            err instanceof Error ? err.message : "Failed to load MusicXML."
          );
          setXmlContent(null);
        }
      })
      .finally(() => {
        if (!cancelled) {
          setXmlLoading(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [currentTrack?.id, activeSheet?.id, activeSheet?.created_at, activeSheet?.instrument]);

  // Dynamic client-side OSMD render (SSR-safe, crisp SVG notation, live Transpose support)
  useEffect(() => {
    const host = containerRef.current;
    if (!host || !xmlContent) return;

    let cancelled = false;

    void (async () => {
      try {
        const osmdMod = await import("opensheetmusicdisplay");
        if (cancelled || !containerRef.current) return;

        const { OpenSheetMusicDisplay, TransposeCalculator } = osmdMod;
        containerRef.current.innerHTML = "";
        const osmd = new OpenSheetMusicDisplay(containerRef.current, {
          backend: "svg",
          autoResize: true,
          drawTitle: true,
          drawSubtitle: true,
          drawComposer: true,
          drawCredits: false,
          drawPartNames: true,
          drawingParameters: "default",
          followCursor: false,
          pageBackgroundColor: "#FFFFFF",
          defaultColorMusic: "#111827",
          defaultColorTitle: "#111827",
          defaultColorLabel: "#334155",
        }) as unknown as OsmdInstanceLike;

        osmd.TransposeCalculator = new TransposeCalculator();
        await osmd.load(xmlContent);
        if (cancelled) return;

        osmd.zoom = zoom;
        if (osmd.Sheet) {
          osmd.Sheet.Transpose = transposeSemitones;
        }
        osmd.render();
        osmd.cursor?.show();
        osmdRef.current = osmd;
        setOsmdReady(true);
      } catch (err) {
        if (!cancelled) {
          setXmlError(
            err instanceof Error
              ? `Score renderer error: ${err.message}`
              : "Could not render MusicXML score."
          );
        }
      }
    })();

    return () => {
      cancelled = true;
      osmdRef.current = null;
    };
    // Re-initialize cleanly when xmlContent changes; zoom/transpose re-render via lightweight effect below
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [xmlContent]);

  // Lightweight re-render on Zoom or Pitch Transpose change (without refetching XML)
  useEffect(() => {
    const osmd = osmdRef.current;
    if (!osmd || !osmdReady) return;
    try {
      osmd.zoom = zoom;
      if (osmd.Sheet) {
        osmd.Sheet.Transpose = transposeSemitones;
      }
      osmd.render();
      osmd.cursor?.show();
    } catch {
      // Ignore transient resize/render errors
    }
  }, [zoom, transposeSemitones, osmdReady]);

  // Effective BPM for OSMD cursor timing
  const effectiveBpm = useMemo(() => {
    if (currentAnalysis?.bpm && currentAnalysis.bpm > 25) {
      return currentAnalysis.bpm;
    }
    if (xmlContent) {
      const fromXml = extractTempoFromMusicXml(xmlContent);
      if (fromXml) return fromXml;
    }
    return 100;
  }, [currentAnalysis?.bpm, xmlContent]);

  // Sync OSMD Playback Cursor smoothly to audio clock + gentle auto-scroll
  const syncCursorToTime = useCallback(
    (timeSec: number) => {
      const osmd = osmdRef.current;
      const cursor = osmd?.cursor;
      const iterator = cursor?.iterator;
      if (!cursor || !iterator || !osmdReady) return;

      const targetWholeNotes = Math.max(0, timeSec * (effectiveBpm / 240));
      const curVal = iterator.currentTimeStamp?.RealValue ?? 0;

      if (iterator.EndReached || curVal > targetWholeNotes + 0.06) {
        cursor.reset();
      }

      let guard = 0;
      while (
        !cursor.iterator?.EndReached &&
        (cursor.iterator?.currentTimeStamp?.RealValue ?? 0) + 0.015 <
          targetWholeNotes &&
        guard < 2000
      ) {
        cursor.next();
        guard++;
      }

      if (followCursor && cursor.cursorElement) {
        const rect = cursor.cursorElement.getBoundingClientRect();
        if (Math.abs(rect.top - lastCursorYRef.current) > 40) {
          lastCursorYRef.current = rect.top;
          cursor.cursorElement.scrollIntoView({
            behavior: "smooth",
            block: "center",
          });
        }
      }
    },
    [effectiveBpm, followCursor, osmdReady]
  );

  useEffect(() => {
    if (!osmdReady) return;
    if (!isPlaying) {
      syncCursorToTime(currentTime);
      return;
    }
    let rafId = 0;
    const tick = () => {
      syncCursorToTime(getPreciseAudioTime());
      rafId = window.requestAnimationFrame(tick);
    };
    tick();
    return () => window.cancelAnimationFrame(rafId);
  }, [osmdReady, isPlaying, currentTime, getPreciseAudioTime, syncCursorToTime]);

  const handleGenerateSheet = async (
    instrument: SheetInstrument,
    force: boolean
  ) => {
    if (!currentTrack || submitting || isGenerating) return;
    setSubmitting(true);
    try {
      const res = await api.generateTrackSheet(currentTrack.id, {
        instrument,
        force,
      });
      setActiveInstrument(instrument);
      setGenerateModalOpen(false);
      showToast(res.message, "info");
      onJobQueued?.();
      if (res.status === "completed") {
        await refreshCurrentSheets();
      }
    } catch (err) {
      showToast(
        err instanceof Error
          ? err.message
          : "Failed to queue sheet music generation.",
        "error"
      );
    } finally {
      setSubmitting(false);
    }
  };

  const handleDeleteSheet = async () => {
    if (!currentTrack || !activeSheet || deleting) return;
    const confirmed = window.confirm(
      `Delete the saved ${activeSheet.instrument_label} sheet music for "${currentTrack.title}"?`
    );
    if (!confirmed) return;
    setDeleting(true);
    try {
      await api.deleteTrackSheet(currentTrack.id, activeSheet.instrument);
      await refreshCurrentSheets();
      showToast(`Deleted ${activeSheet.instrument_label} sheet music.`, "info");
    } catch (err) {
      showToast(
        err instanceof Error ? err.message : "Failed to delete sheet music.",
        "error"
      );
    } finally {
      setDeleting(false);
    }
  };

  // Pure Client-Side 100% Offline Multi-Page Vector PDF Export (jsPDF + svg2pdf.js)
  const handleExportPdf = async () => {
    if (!currentTrack || !activeSheet || !xmlContent || exportingPdf) return;
    setExportMenuOpen(false);
    setExportingPdf(true);

    const hiddenHost = document.createElement("div");
    hiddenHost.style.position = "fixed";
    hiddenHost.style.left = "-99999px";
    hiddenHost.style.top = "0";
    hiddenHost.style.width = "794px"; // Standard A4 portrait width at 96dpi
    hiddenHost.style.background = "#FFFFFF";
    hiddenHost.style.pointerEvents = "none";
    document.body.appendChild(hiddenHost);

    try {
      const [osmdMod, { jsPDF }, { svg2pdf }] = await Promise.all([
        import("opensheetmusicdisplay"),
        import("jspdf"),
        import("svg2pdf.js"),
      ]);

      const { OpenSheetMusicDisplay, TransposeCalculator } = osmdMod;
      const printOsmd = new OpenSheetMusicDisplay(hiddenHost, {
        backend: "svg",
        autoResize: false,
        pageFormat: "A4_P",
        drawTitle: true,
        drawSubtitle: true,
        drawComposer: true,
        drawCredits: false,
        drawPartNames: true,
        pageBackgroundColor: "#FFFFFF",
        defaultColorMusic: "#111827",
        defaultColorTitle: "#111827",
        defaultColorLabel: "#334155",
      }) as unknown as OsmdInstanceLike;

      printOsmd.TransposeCalculator = new TransposeCalculator();
      await printOsmd.load(xmlContent);
      printOsmd.zoom = 0.85;
      if (printOsmd.Sheet) {
        printOsmd.Sheet.Transpose = transposeSemitones;
      }
      printOsmd.render();

      const svgPages: SVGSVGElement[] = [];
      const backends = printOsmd.Drawer?.Backends ?? [];
      for (const b of backends) {
        const el = b.getSvgElement?.();
        if (el) svgPages.push(el);
      }
      if (svgPages.length === 0) {
        hiddenHost.querySelectorAll("svg").forEach((s) => svgPages.push(s));
      }
      if (svgPages.length === 0) {
        throw new Error("No rendered vector SVG pages available for PDF export.");
      }

      const pdf = new jsPDF({
        orientation: "portrait",
        unit: "pt",
        format: "a4",
        compress: true,
      });

      const pageW = pdf.internal.pageSize.getWidth();   // 595.28 pt
      const pageH = pdf.internal.pageSize.getHeight();  // 841.89 pt
      const marginX = 28;
      const marginTop = 24;
      const footerSpace = 28;
      const usableW = pageW - marginX * 2;
      const usableH = pageH - marginTop - footerSpace;

      for (let i = 0; i < svgPages.length; i++) {
        if (i > 0) pdf.addPage("a4", "portrait");
        const svgEl = svgPages[i];
        const rawW =
          Number(svgEl.getAttribute("width")) ||
          svgEl.viewBox?.baseVal?.width ||
          794;
        const rawH =
          Number(svgEl.getAttribute("height")) ||
          svgEl.viewBox?.baseVal?.height ||
          1123;
        const scale = Math.min(usableW / rawW, usableH / rawH);
        const drawW = rawW * scale;
        const drawH = rawH * scale;
        const xOffset = (pageW - drawW) / 2;

        await svg2pdf(svgEl, pdf, {
          x: xOffset,
          y: marginTop,
          width: drawW,
          height: drawH,
        });

        pdf.setFont("helvetica", "normal");
        pdf.setFontSize(8.5);
        pdf.setTextColor(120, 120, 130);
        pdf.text(
          `${currentTrack.title} • ${activeSheet.instrument_label}${
            transposeSemitones !== 0
              ? ` (${transposeSemitones > 0 ? `+${transposeSemitones}` : transposeSemitones} st)`
              : ""
          }`,
          marginX,
          pageH - 14
        );
        pdf.text(
          `Page ${i + 1} / ${svgPages.length}`,
          pageW - marginX,
          pageH - 14,
          { align: "right" }
        );
      }

      const filename = sanitizePdfFilename(
        currentTrack.title,
        activeSheet.instrument_label
      );
      pdf.save(filename);
      showToast(`Exported vector PDF "${filename}".`, "success");
    } catch (err) {
      showToast(
        err instanceof Error ? err.message : "Failed to export vector PDF.",
        "error"
      );
    } finally {
      hiddenHost.remove();
      setExportingPdf(false);
    }
  };

  const triggerBackendDownload = (url: string) => {
    setExportMenuOpen(false);
    const a = document.createElement("a");
    a.href = url;
    a.rel = "noopener";
    document.body.appendChild(a);
    a.click();
    a.remove();
  };

  const hasSheets = currentSheets.length > 0;

  return (
    <div className="relative flex h-full min-h-0 min-w-0 flex-col overflow-hidden rounded-2xl">
      {/* Top Action & Instrument Tabs Header */}
      <div
        className="relative z-30 flex shrink-0 flex-wrap items-center justify-between gap-2.5 border-b border-[var(--border-panel)] bg-[var(--bg-glass)] px-4 py-3 backdrop-blur-md sm:px-6"
        style={{
          background:
            "linear-gradient(180deg, var(--ambient-accent) 0%, var(--bg-glass-strong) 100%)",
        }}
      >
        <div className="flex min-w-0 items-center gap-3">
          {currentTrack && (
            <div className="flex h-10 w-10 shrink-0 items-center justify-center overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-card)]">
              {cover ? (
                <img
                  src={cover}
                  alt={currentTrack.title}
                  className="h-full w-full object-cover"
                />
              ) : (
                <Music className="h-4 w-4 text-[var(--text-subdued)]" />
              )}
            </div>
          )}
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-1.5">
              <FileMusic className="h-4 w-4 shrink-0 text-[var(--accent-text)]" />
              <h2 className="truncate text-sm font-bold tracking-[-0.01em] text-[var(--text-primary)] sm:text-base">
                {currentTrack ? `${currentTrack.title} — Sheet Music` : "Sheet Music"}
              </h2>
              {transposeSemitones !== 0 && hasSheets && (
                <MetaChip isLight={isLight} subtleAccent>
                  Transposed{" "}
                  {transposeSemitones > 0
                    ? `+${transposeSemitones}`
                    : transposeSemitones}{" "}
                  st
                </MetaChip>
              )}
            </div>
            {currentTrack && (
              <p className="truncate text-xs text-[var(--text-secondary)]">
                {currentTrack.artist}
                {activeSheet
                  ? ` · ${activeSheet.instrument_label}`
                  : ""}
              </p>
            )}
          </div>
        </div>

        {/* Right Controls: Unified Instrument Tabs, Zoom, Follow Cursor, Export Menu */}
        <div className="flex flex-wrap items-center gap-1.5">
          {hasSheets && currentTrack && (
            <>
              {/* Instrument Tabs */}
              <div
                className={`inline-flex items-center gap-0.5 rounded-full border p-0.5 ${
                  isLight
                    ? "border-slate-900/[0.08] bg-slate-900/[0.06]"
                    : "border-white/[0.08] bg-white/[0.06]"
                }`}
              >
                {currentSheets.map((sheet) => {
                  const isCurrent = sheet.instrument === activeSheet?.instrument;
                  return (
                    <button
                      key={sheet.id}
                      type="button"
                      onClick={() => setActiveInstrument(sheet.instrument)}
                      className={`rounded-full px-2.5 py-1 text-xs font-medium transition-colors ${
                        isCurrent
                          ? isLight
                            ? "bg-[var(--bg-card)] text-[var(--text-primary)] shadow-xs"
                            : "bg-white/[0.16] text-white"
                          : isLight
                            ? "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                            : "text-white/60 hover:text-white"
                      }`}
                    >
                      {sheet.instrument_label}
                    </button>
                  );
                })}
                <Tooltip content="Generate sheet music for another instrument">
                  <button
                    type="button"
                    disabled={isGenerating}
                    onClick={() => setGenerateModalOpen(true)}
                    className={`inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-xs font-medium transition-colors disabled:opacity-45 ${
                      isLight
                        ? "text-slate-700 hover:bg-slate-900/[0.08] hover:text-slate-950"
                        : "text-white/75 hover:bg-white/[0.10] hover:text-white"
                    }`}
                  >
                    <Plus className="h-3 w-3" />
                    <span>New Sheet</span>
                  </button>
                </Tooltip>
              </div>

              {/* Zoom Controls */}
              <div
                className={`inline-flex items-center gap-0.5 rounded-full border p-0.5 ${
                  isLight
                    ? "border-slate-900/[0.08] bg-slate-900/[0.06]"
                    : "border-white/[0.08] bg-white/[0.06]"
                }`}
              >
                <Tooltip content="Zoom out">
                  <button
                    type="button"
                    disabled={zoom <= 0.6}
                    onClick={() =>
                      setZoom((z) => Math.max(0.6, Number((z - 0.1).toFixed(2))))
                    }
                    aria-label="Zoom out score"
                    className={`flex h-6 w-6 items-center justify-center rounded-full disabled:opacity-35 ${
                      isLight
                        ? "text-slate-800 hover:bg-slate-900/[0.08]"
                        : "text-white/85 hover:bg-white/[0.10]"
                    }`}
                  >
                    <Minus className="h-3 w-3" />
                  </button>
                </Tooltip>
                <Tooltip content="Reset zoom (100%)">
                  <button
                    type="button"
                    onClick={() => setZoom(1.0)}
                    className="min-w-[40px] px-1 text-center text-xs font-medium tabular-nums text-[var(--text-primary)]"
                  >
                    {Math.round(zoom * 100)}%
                  </button>
                </Tooltip>
                <Tooltip content="Zoom in">
                  <button
                    type="button"
                    disabled={zoom >= 1.6}
                    onClick={() =>
                      setZoom((z) => Math.min(1.6, Number((z + 0.1).toFixed(2))))
                    }
                    aria-label="Zoom in score"
                    className={`flex h-6 w-6 items-center justify-center rounded-full disabled:opacity-35 ${
                      isLight
                        ? "text-slate-800 hover:bg-slate-900/[0.08]"
                        : "text-white/85 hover:bg-white/[0.10]"
                    }`}
                  >
                    <Plus className="h-3 w-3" />
                  </button>
                </Tooltip>
              </div>

              {/* Follow Cursor Toggle */}
              <Tooltip
                content={
                  followCursor
                    ? "Auto-scroll follows playback cursor (click to pause)"
                    : "Enable cursor auto-scroll during playback"
                }
              >
                <ToolbarButton
                  isLight={isLight}
                  active={followCursor}
                  onClick={() => setFollowCursor((prev) => !prev)}
                  aria-pressed={followCursor}
                >
                  <Navigation className="h-3.5 w-3.5" />
                  <span className="hidden sm:inline">Follow</span>
                </ToolbarButton>
              </Tooltip>

              {/* Re-generate Active Sheet */}
              {activeSheet && (
                <Tooltip content={`Re-generate ${activeSheet.instrument_label} sheet`}>
                  <ToolbarButton
                    isLight={isLight}
                    size="icon"
                    disabled={isGenerating || submitting}
                    onClick={() =>
                      void handleGenerateSheet(activeSheet.instrument, true)
                    }
                    aria-label="Re-generate sheet"
                  >
                    <RefreshCw
                      className={`h-3.5 w-3.5 ${isGenerating ? "animate-spin" : ""}`}
                    />
                  </ToolbarButton>
                </Tooltip>
              )}

              {/* Delete Active Sheet */}
              {activeSheet && (
                <Tooltip content={`Delete ${activeSheet.instrument_label} sheet`}>
                  <ToolbarButton
                    isLight={isLight}
                    variant="danger"
                    size="icon"
                    disabled={deleting}
                    onClick={() => void handleDeleteSheet()}
                    aria-label="Delete sheet"
                  >
                    {deleting ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Trash2 className="h-3.5 w-3.5" />
                    )}
                  </ToolbarButton>
                </Tooltip>
              )}

              {/* Export Dropdown: PDF / MusicXML / MIDI */}
              {activeSheet && (
                <div className="relative" ref={exportMenuRef}>
                  <ToolbarButton
                    isLight={isLight}
                    variant="primary"
                    disabled={exportingPdf || !osmdReady}
                    onClick={() => setExportMenuOpen((prev) => !prev)}
                  >
                    {exportingPdf ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Download className="h-3.5 w-3.5" />
                    )}
                    <span>{exportingPdf ? "Exporting PDF..." : "Export"}</span>
                    <ChevronDown className="h-3 w-3 opacity-80" />
                  </ToolbarButton>

                  {exportMenuOpen && (
                    <div className="absolute right-0 top-10 z-50 w-56 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-1.5 shadow-2xl">
                      <button
                        type="button"
                        onClick={() => void handleExportPdf()}
                        className="flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-left text-xs font-semibold text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-hover)]"
                      >
                        <FileText className="h-4 w-4 text-[var(--accent-text)]" />
                        <div>
                          <p>Export PDF (.pdf)</p>
                          <p className="text-[10px] font-normal text-[var(--text-secondary)]">
                            Offline vector A4 score
                          </p>
                        </div>
                      </button>

                      <button
                        type="button"
                        onClick={() =>
                          triggerBackendDownload(
                            api.getSheetMusicXmlDownloadUrl(
                              currentTrack.id,
                              activeSheet.instrument
                            )
                          )
                        }
                        className="flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-left text-xs font-semibold text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-hover)]"
                      >
                        <FileCode2 className="h-4 w-4 text-[var(--accent-text)]" />
                        <div>
                          <p>Export MusicXML (.musicxml)</p>
                          <p className="text-[10px] font-normal text-[var(--text-secondary)]">
                            Editable in MuseScore Studio
                          </p>
                        </div>
                      </button>

                      <button
                        type="button"
                        onClick={() =>
                          triggerBackendDownload(
                            api.getSheetMidiDownloadUrl(
                              currentTrack.id,
                              activeSheet.instrument
                            )
                          )
                        }
                        className="flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-left text-xs font-semibold text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-hover)]"
                      >
                        <FileMusic className="h-4 w-4 text-[var(--accent-text)]" />
                        <div>
                          <p>Export MIDI (.mid)</p>
                          <p className="text-[10px] font-normal text-[var(--text-secondary)]">
                            Standard MIDI notes file
                          </p>
                        </div>
                      </button>
                    </div>
                  )}
                </div>
              )}
            </>
          )}

          {onClose && (
            <Tooltip content="Hide Sheet Music">
              <button
                type="button"
                onClick={onClose}
                aria-label="Hide Sheet Music"
                className="flex h-8 w-8 items-center justify-center rounded-full bg-[var(--bg-elevated)] text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              >
                <X className="h-4 w-4" />
              </button>
            </Tooltip>
          )}
        </div>
      </div>

      {/* Inline Job Progress Banner while Generating Sheet Music */}
      {isGenerating && (
        <div className="shrink-0 border-b border-[var(--border-panel)] bg-[var(--bg-glass-strong)] px-5 py-2.5 sm:px-7">
          <div className="flex items-center justify-between gap-2 text-xs">
            <span className="flex min-w-0 items-center gap-2 font-semibold text-[var(--text-primary)]">
              <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-[var(--accent-text)]" />
              <span className="truncate">
                {activeJob?.message ||
                  "Transcribing notes & engraving MusicXML sheet music..."}
              </span>
            </span>
            <div className="flex shrink-0 items-center gap-2">
              <span className="text-xs font-medium tabular-nums text-[var(--text-secondary)]">
                {activeJob ? `${activeJob.progress}%` : "..."}
              </span>
              {activeJob && (
                <button
                  type="button"
                  disabled={canceling}
                  onClick={async () => {
                    if (canceling) return;
                    setCanceling(true);
                    try {
                      await api.cancelJob(activeJob.id);
                      onJobQueued?.();
                      await refreshCurrentSheets();
                    } catch (err) {
                      showToast(
                        err instanceof Error
                          ? err.message
                          : "Failed to cancel sheet music generation.",
                        "error"
                      );
                    } finally {
                      setCanceling(false);
                    }
                  }}
                  className="inline-flex items-center gap-1 rounded-full border border-red-500/35 bg-red-500/12 px-2.5 py-0.5 text-[11px] font-semibold text-red-500 transition-colors hover:bg-red-500/20 disabled:opacity-50 dark:text-red-300"
                >
                  {canceling ? (
                    <Loader2 className="h-3 w-3 animate-spin" />
                  ) : (
                    <X className="h-3 w-3" />
                  )}
                  <span>{canceling ? "Canceling..." : "Cancel"}</span>
                </button>
              )}
            </div>
          </div>
          <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-[var(--progress-track)]">
            <div
              className="h-full rounded-full bg-[var(--accent-text)] transition-all duration-300"
              style={{ width: `${Math.max(8, activeJob?.progress ?? 15)}%` }}
            />
          </div>
        </div>
      )}

      {/* Main Sheet Body */}
      <div
        className={`mb-scroll min-h-0 flex-1 overflow-y-auto ${
          isLight ? "bg-[#F4F5F7] text-[#0F172A]" : "bg-[#121212] text-[#FFFFFF]"
        }`}
      >
        {!currentTrack ? (
          <div className="flex h-full min-h-[320px] flex-col items-center justify-center p-8 text-center">
            <FileMusic className="mb-3 h-12 w-12 text-[var(--text-subdued)]" />
            <p className="text-base font-bold">Play a track to generate sheet music</p>
            <p className="mt-1 max-w-sm text-xs text-[var(--text-secondary)]">
              Select a track, then choose an instrument to transcribe and engrave
              sheet music offline.
            </p>
          </div>
        ) : sheetsLoading && !hasSheets ? (
          <div className="flex h-full min-h-[280px] items-center justify-center gap-2 text-sm text-[var(--text-secondary)]">
            <Loader2 className="h-5 w-5 animate-spin" />
            Loading saved sheet music...
          </div>
        ) : !hasSheets ? (
          /* Strict On-Demand Instrument Picker Canvas */
          <div className="mx-auto max-w-4xl px-5 py-8 sm:px-8 sm:py-10">
            <div className="text-center">
              <div
                className={`mx-auto mb-4 flex h-14 w-14 items-center justify-center rounded-2xl border ${
                  isLight
                    ? "border-[var(--border-panel)] bg-[var(--bg-card)] text-[var(--text-primary)]"
                    : "border-white/10 bg-[#1C1C1C] text-[#F4F4F5]"
                }`}
              >
                <FileMusic className="h-7 w-7" />
              </div>
              <h3 className="text-xl font-bold tracking-[-0.02em]">
                Generate Sheet Music On Demand
              </h3>
              <p
                className={`mx-auto mt-2 max-w-lg text-xs leading-relaxed sm:text-sm ${
                  isLight ? "text-slate-600" : "text-[#A1A1AA]"
                }`}
              >
                Select the instrument you want to transcribe for{" "}
                <strong>{currentTrack.title}</strong>. StudioFlow engraves a clean
                interactive score locally and exports to{" "}
                <strong>PDF</strong>, <strong>MusicXML</strong>, and{" "}
                <strong>MIDI</strong> 100% offline.
              </p>
            </div>

            <div className="mt-6">
              <InstrumentPickerGrid
                selectedInstrument={pickerInstrument}
                onSelect={setPickerInstrument}
                existingSheets={currentSheets}
                currentStems={currentStems}
                isLight={isLight}
              />
            </div>

            <div className="mt-6 flex flex-col items-center gap-2">
              <button
                type="button"
                disabled={submitting || isGenerating}
                onClick={() => void handleGenerateSheet(pickerInstrument, false)}
                className={`inline-flex items-center gap-2 rounded-full px-6 py-2.5 text-sm font-bold shadow-sm transition-transform hover:scale-[1.02] disabled:opacity-50 ${
                  isLight
                    ? "bg-[#0F172A] text-[#FFFFFF] hover:bg-[#1E293B]"
                    : "bg-[#F4F4F5] text-[#09090B] hover:bg-[#FFFFFF]"
                }`}
              >
                {submitting || isGenerating ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <Sparkles className="h-4 w-4" />
                )}
                <span>
                  {isGenerating
                    ? `Generating${activeJob ? ` ${activeJob.progress}%` : "..."}`
                    : "Generate Sheet Music"}
                </span>
              </button>
              <p
                className={`text-[11px] ${
                  isLight ? "text-slate-500" : "text-[#71717A]"
                }`}
              >
                Nothing is transcribed automatically until you choose an
                instrument and click Generate.
              </p>
            </div>
          </div>
        ) : (
          /* Warm Low-Glare Ivory Sheet Paper Viewport Framed Cleanly Inside Center Panel */
          <div className="p-4 sm:p-6">
            <div className="mx-auto max-w-5xl rounded-2xl border border-[var(--border-panel)] bg-[#FAF8F3] p-4 text-[#1C1B18] shadow-[0_18px_46px_rgba(0,0,0,0.18)] sm:p-8">
              {xmlLoading && (
                <div className="flex min-h-[260px] items-center justify-center gap-2 text-sm font-medium text-slate-500">
                  <Loader2 className="h-5 w-5 animate-spin text-slate-700" />
                  Loading MusicXML score...
                </div>
              )}

              {xmlError && !xmlLoading && (
                <div className="flex min-h-[220px] flex-col items-center justify-center gap-2 text-center text-sm text-red-600">
                  <p className="font-bold">Unable to display score</p>
                  <p className="max-w-md text-xs text-slate-600">{xmlError}</p>
                </div>
              )}

              {/* OpenSheetMusicDisplay SVG Mount Point */}
              <div
                ref={containerRef}
                className={`w-full overflow-x-auto ${xmlLoading || xmlError ? "hidden" : "block"}`}
              />
            </div>
          </div>
        )}
      </div>

      {currentTrack && (
        <GenerateSheetModal
          open={generateModalOpen}
          track={currentTrack}
          initialInstrument={pickerInstrument}
          existingSheets={currentSheets}
          currentStems={currentStems}
          submitting={submitting}
          isLight={isLight}
          onClose={() => setGenerateModalOpen(false)}
          onGenerate={handleGenerateSheet}
        />
      )}
    </div>
  );
}
