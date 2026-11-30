"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
import { Play, Search, UploadCloud, X } from "lucide-react";
import { api } from "@/lib/api";
import { isSupportedAudioFile } from "@/lib/format";
import type { Playlist, Track } from "@/types/studioflow";
import { usePlayer } from "@/context/PlayerContext";
import { useToast } from "@/context/ToastContext";
import { ActiveView, Sidebar } from "@/components/Sidebar";
import { TrackList } from "@/components/TrackList";
import { UploadDropzone } from "@/components/UploadDropzone";
import { EditMetadataModal } from "@/components/EditMetadataModal";
import { QueueDrawer } from "@/components/QueueDrawer";
import { SettingsView } from "@/components/SettingsView";
import { PlayerBar } from "@/components/PlayerBar";
import { ToastContainer } from "@/components/ToastContainer";

export default function StudioFlowApp() {
  const { playTrack, syncTrackUpdate, removeTrackFromPlayer } = usePlayer();
  const { showToast } = useToast();

  const [activeView, setActiveView] = useState<ActiveView>({ type: "library" });
  const [tracks, setTracks] = useState<Track[]>([]);
  const [totalLibraryCount, setTotalLibraryCount] = useState<number>(0);
  const [playlists, setPlaylists] = useState<Playlist[]>([]);
  const [searchQuery, setSearchQuery] = useState<string>("");
  const [loading, setLoading] = useState<boolean>(true);
  const [uploading, setUploading] = useState<boolean>(false);
  const [editingTrack, setEditingTrack] = useState<Track | null>(null);
  const [dragOverlay, setDragOverlay] = useState<boolean>(false);

  const activePlaylist = useMemo(() => {
    if (activeView.type !== "playlist") return null;
    return playlists.find((p) => p.id === activeView.playlistId) ?? null;
  }, [activeView, playlists]);

  const fetchPlaylists = useCallback(async () => {
    try {
      const data = await api.listPlaylists();
      setPlaylists(data);
    } catch (err) {
      showToast(err instanceof Error ? err.message : "Failed to load playlists.", "error");
    }
  }, [showToast]);

  const fetchTracks = useCallback(async () => {
    if (activeView.type === "settings") return;
    setLoading(true);
    try {
      const playlistId =
        activeView.type === "playlist" ? activeView.playlistId : undefined;
      const data = await api.listTracks({
        q: searchQuery,
        playlistId,
      });
      setTracks(data);
      if (!playlistId && !searchQuery.trim()) {
        setTotalLibraryCount(data.length);
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : "Failed to load tracks.", "error");
    } finally {
      setLoading(false);
    }
  }, [activeView, searchQuery, showToast]);

  const refreshTotalCount = useCallback(async () => {
    try {
      const all = await api.listTracks();
      setTotalLibraryCount(all.length);
    } catch {
      // Non-blocking count refresh
    }
  }, []);

  useEffect(() => {
    void fetchPlaylists();
    void refreshTotalCount();
  }, [fetchPlaylists, refreshTotalCount]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      void fetchTracks();
    }, searchQuery ? 150 : 0);
    return () => window.clearTimeout(timer);
  }, [fetchTracks, searchQuery]);

  const handleUploadFiles = async (files: File[]) => {
    setUploading(true);
    try {
      const res = await api.uploadTracks(files);
      if (res.uploaded.length > 0) {
        if (activeView.type === "playlist") {
          for (const t of res.uploaded) {
            await api.addTrackToPlaylist(activeView.playlistId, t.id);
          }
        }
        showToast(
          res.uploaded.length === 1
            ? `Uploaded "${res.uploaded[0].title}".`
            : `Uploaded ${res.uploaded.length} tracks.`,
          "success"
        );
      }
      if (res.errors.length > 0) {
        showToast(res.errors[0].error, "error");
      }
      await Promise.all([fetchTracks(), fetchPlaylists(), refreshTotalCount()]);
    } catch (err) {
      showToast(err instanceof Error ? err.message : "Upload failed.", "error");
    } finally {
      setUploading(false);
    }
  };

  const handleSaveMetadata = async (
    trackId: string,
    payload: { title: string; artist: string; album: string }
  ) => {
    try {
      const updated = await api.updateTrack(trackId, payload);
      setTracks((prev) => prev.map((t) => (t.id === updated.id ? updated : t)));
      syncTrackUpdate(updated);
      showToast("Track metadata updated.", "success");
    } catch (err) {
      showToast(err instanceof Error ? err.message : "Failed to update metadata.", "error");
      throw err;
    }
  };

  const handleDeleteTrack = async (track: Track) => {
    const confirmed = window.confirm(
      `Delete "${track.title}" from your local library? This removes the local audio file.`
    );
    if (!confirmed) return;
    try {
      await api.deleteTrack(track.id);
      removeTrackFromPlayer(track.id);
      setTracks((prev) => prev.filter((t) => t.id !== track.id));
      showToast(`Deleted "${track.title}".`, "info");
      await Promise.all([fetchPlaylists(), refreshTotalCount()]);
    } catch (err) {
      showToast(err instanceof Error ? err.message : "Failed to delete track.", "error");
    }
  };

  const handleCreatePlaylist = async (name: string) => {
    try {
      const created = await api.createPlaylist(name);
      setPlaylists((prev) => [...prev, created]);
      showToast(`Created playlist "${created.name}".`, "success");
    } catch (err) {
      showToast(err instanceof Error ? err.message : "Failed to create playlist.", "error");
      throw err;
    }
  };

  const handleRenamePlaylist = async (playlistId: string, name: string) => {
    try {
      const updated = await api.renamePlaylist(playlistId, name);
      setPlaylists((prev) => prev.map((p) => (p.id === playlistId ? updated : p)));
      showToast(`Renamed playlist to "${updated.name}".`, "success");
    } catch (err) {
      showToast(err instanceof Error ? err.message : "Failed to rename playlist.", "error");
      throw err;
    }
  };

  const handleDeletePlaylist = async (playlistId: string) => {
    const target = playlists.find((p) => p.id === playlistId);
    const confirmed = window.confirm(
      `Delete playlist "${target?.name ?? "this playlist"}"? Your audio files will remain in the Library.`
    );
    if (!confirmed) return;
    try {
      await api.deletePlaylist(playlistId);
      setPlaylists((prev) => prev.filter((p) => p.id !== playlistId));
      if (activeView.type === "playlist" && activeView.playlistId === playlistId) {
        setActiveView({ type: "library" });
      }
      showToast("Playlist deleted.", "info");
    } catch (err) {
      showToast(err instanceof Error ? err.message : "Failed to delete playlist.", "error");
    }
  };

  const handleAddToPlaylist = async (playlistId: string, trackId: string) => {
    try {
      const res = await api.addTrackToPlaylist(playlistId, trackId);
      const pl = playlists.find((p) => p.id === playlistId);
      if (res.status === "already_in_playlist") {
        showToast(`Track is already in "${pl?.name ?? "playlist"}".`, "info");
      } else {
        showToast(`Added to "${pl?.name ?? "playlist"}".`, "success");
        await fetchPlaylists();
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : "Failed to add to playlist.", "error");
    }
  };

  const handleRemoveFromPlaylist = async (trackId: string) => {
    if (activeView.type !== "playlist") return;
    try {
      await api.removeTrackFromPlaylist(activeView.playlistId, trackId);
      setTracks((prev) => prev.filter((t) => t.id !== trackId));
      await fetchPlaylists();
      showToast("Removed from playlist.", "info");
    } catch (err) {
      showToast(err instanceof Error ? err.message : "Failed to remove track.", "error");
    }
  };

  const handleMovePlaylistTrack = async (index: number, direction: "up" | "down") => {
    if (activeView.type !== "playlist") return;
    const swapIndex = direction === "up" ? index - 1 : index + 1;
    if (swapIndex < 0 || swapIndex >= tracks.length) return;

    const nextTracks = [...tracks];
    const [moved] = nextTracks.splice(index, 1);
    nextTracks.splice(swapIndex, 0, moved);
    setTracks(nextTracks);

    try {
      await api.reorderPlaylist(
        activeView.playlistId,
        nextTracks.map((t) => t.id)
      );
    } catch (err) {
      showToast(err instanceof Error ? err.message : "Failed to reorder playlist.", "error");
      await fetchTracks();
    }
  };

  const handleMainDrop = async (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setDragOverlay(false);
    const dropped = Array.from(e.dataTransfer.files).filter(isSupportedAudioFile);
    if (dropped.length > 0) {
      await handleUploadFiles(dropped);
    }
  };

  return (
    <div className="flex h-screen flex-col overflow-hidden bg-white text-zinc-900 dark:bg-zinc-950 dark:text-zinc-100">
      <ToastContainer />

      {/* Main split workspace */}
      <div className="flex min-h-0 flex-1 overflow-hidden">
        <Sidebar
          activeView={activeView}
          onSelectView={(view) => {
            setActiveView(view);
            setSearchQuery("");
          }}
          playlists={playlists}
          totalTracks={totalLibraryCount}
          onCreatePlaylist={handleCreatePlaylist}
          onRenamePlaylist={handleRenamePlaylist}
          onDeletePlaylist={handleDeletePlaylist}
        />

        <main
          className="relative flex min-w-0 flex-1 flex-col overflow-hidden"
          onDragOver={(e) => {
            if (activeView.type === "settings") return;
            if (e.dataTransfer.types.includes("Files")) {
              e.preventDefault();
              setDragOverlay(true);
            }
          }}
          onDragLeave={(e) => {
            if (e.currentTarget === e.target) {
              setDragOverlay(false);
            }
          }}
          onDrop={handleMainDrop}
        >
          {/* Full-area drop overlay */}
          {dragOverlay && (
            <div className="pointer-events-none absolute inset-3 z-40 flex flex-col items-center justify-center rounded-xl border-2 border-dashed border-blue-500 bg-blue-50/90 backdrop-blur-xs dark:bg-blue-950/80">
              <UploadCloud className="mb-2 h-10 w-10 text-blue-600 dark:text-blue-400" />
              <p className="text-sm font-semibold text-blue-900 dark:text-blue-100">
                Drop audio files to add to{" "}
                {activePlaylist ? `"${activePlaylist.name}"` : "Library"}
              </p>
            </div>
          )}

          {activeView.type === "settings" ? (
            <div className="flex-1 overflow-y-auto">
              <SettingsView />
            </div>
          ) : (
            <>
              {/* Workspace top bar */}
              <header className="flex flex-wrap items-center justify-between gap-3 border-b border-zinc-200 px-6 py-4 dark:border-zinc-800">
                <div>
                  <h1 className="text-lg font-semibold tracking-tight text-zinc-900 dark:text-zinc-100">
                    {activePlaylist ? activePlaylist.name : "Library"}
                  </h1>
                  <p className="text-xs text-zinc-500 dark:text-zinc-400">
                    {tracks.length} {tracks.length === 1 ? "track" : "tracks"}
                    {searchQuery.trim() ? ` matching "${searchQuery.trim()}"` : ""}
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-2.5">
                  {/* Search input */}
                  <div className="relative">
                    <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-zinc-400" />
                    <input
                      type="text"
                      value={searchQuery}
                      onChange={(e) => setSearchQuery(e.target.value)}
                      placeholder="Search title, artist, album..."
                      aria-label="Search library"
                      className="w-56 rounded-md border border-zinc-300 bg-white py-1.5 pl-8 pr-7 text-xs text-zinc-900 outline-none transition-colors focus:border-blue-500 sm:w-64 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100"
                    />
                    {searchQuery && (
                      <button
                        type="button"
                        onClick={() => setSearchQuery("")}
                        aria-label="Clear search"
                        className="absolute right-2 top-1/2 -translate-y-1/2 text-zinc-400 hover:text-zinc-700 dark:hover:text-zinc-200"
                      >
                        <X className="h-3.5 w-3.5" />
                      </button>
                    )}
                  </div>

                  {tracks.length > 0 && (
                    <button
                      type="button"
                      onClick={() => playTrack(tracks[0], tracks)}
                      className="inline-flex items-center gap-1.5 rounded-md border border-zinc-300 bg-white px-3 py-1.5 text-xs font-medium text-zinc-800 hover:bg-zinc-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100 dark:hover:bg-zinc-800"
                    >
                      <Play className="h-3.5 w-3.5 fill-current" />
                      Play All
                    </button>
                  )}

                  <UploadDropzone
                    compact
                    uploading={uploading}
                    onUploadFiles={handleUploadFiles}
                  />
                </div>
              </header>

              {/* Track content */}
              <div className="flex-1 overflow-y-auto p-6">
                {loading ? (
                  <div className="flex h-40 items-center justify-center text-xs text-zinc-500 dark:text-zinc-400">
                    Loading local library...
                  </div>
                ) : tracks.length === 0 ? (
                  searchQuery.trim() ? (
                    <div className="flex h-48 flex-col items-center justify-center rounded-xl border border-zinc-200 bg-zinc-50/50 text-center dark:border-zinc-800 dark:bg-zinc-900/20">
                      <p className="text-sm font-medium text-zinc-900 dark:text-zinc-100">
                        No matching tracks found
                      </p>
                      <p className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">
                        Try a different search keyword or clear the filter.
                      </p>
                    </div>
                  ) : activePlaylist ? (
                    <div className="flex h-48 flex-col items-center justify-center rounded-xl border border-dashed border-zinc-300 bg-zinc-50/50 p-6 text-center dark:border-zinc-800 dark:bg-zinc-900/20">
                      <p className="text-sm font-medium text-zinc-900 dark:text-zinc-100">
                        This playlist is empty
                      </p>
                      <p className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">
                        Add tracks from your Library using the + button on any track, or drop audio files here.
                      </p>
                    </div>
                  ) : (
                    <UploadDropzone
                      uploading={uploading}
                      onUploadFiles={handleUploadFiles}
                    />
                  )
                ) : (
                  <TrackList
                    tracks={tracks}
                    playlists={playlists}
                    activePlaylistId={
                      activeView.type === "playlist" ? activeView.playlistId : undefined
                    }
                    onEditTrack={(track) => setEditingTrack(track)}
                    onDeleteTrack={handleDeleteTrack}
                    onAddToPlaylist={handleAddToPlaylist}
                    onRemoveFromPlaylist={
                      activeView.type === "playlist" ? handleRemoveFromPlaylist : undefined
                    }
                    onMoveTrack={
                      activeView.type === "playlist" ? handleMovePlaylistTrack : undefined
                    }
                  />
                )}
              </div>
            </>
          )}
        </main>

        <QueueDrawer />
      </div>

      {/* Persistent bottom waveform player */}
      <PlayerBar />

      {/* Metadata editor modal */}
      <EditMetadataModal
        track={editingTrack}
        onClose={() => setEditingTrack(null)}
        onSave={handleSaveMetadata}
      />
    </div>
  );
}
