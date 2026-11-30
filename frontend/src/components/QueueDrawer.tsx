"use client";

import React from "react";
import { ListOrdered, Music, Trash2, X } from "lucide-react";
import { usePlayer } from "@/context/PlayerContext";
import { formatTime } from "@/lib/format";

export function QueueDrawer() {
  const {
    queue,
    queueIndex,
    isQueueOpen,
    setIsQueueOpen,
    playFromQueue,
    removeFromQueue,
    clearQueue,
  } = usePlayer();

  if (!isQueueOpen) return null;

  return (
    <aside className="flex h-full w-80 shrink-0 flex-col border-l border-zinc-200 bg-zinc-50/90 dark:border-zinc-800 dark:bg-zinc-950">
      <div className="flex items-center justify-between border-b border-zinc-200 px-4 py-3.5 dark:border-zinc-800">
        <div className="flex items-center gap-2">
          <ListOrdered className="h-4 w-4 text-zinc-600 dark:text-zinc-400" />
          <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
            Play Queue ({queue.length})
          </h2>
        </div>
        <div className="flex items-center gap-1">
          {queue.length > 0 && (
            <button
              type="button"
              onClick={clearQueue}
              className="rounded px-2 py-1 text-xs font-medium text-zinc-500 hover:bg-zinc-200/70 hover:text-zinc-900 dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-zinc-100"
            >
              Clear
            </button>
          )}
          <button
            type="button"
            onClick={() => setIsQueueOpen(false)}
            aria-label="Close queue"
            className="rounded p-1 text-zinc-500 hover:bg-zinc-200/70 hover:text-zinc-900 dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-zinc-100"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      </div>

      <div className="flex-1 overflow-y-auto p-2">
        {queue.length === 0 ? (
          <div className="flex h-40 flex-col items-center justify-center text-center text-xs text-zinc-500 dark:text-zinc-400">
            <Music className="mb-2 h-6 w-6 opacity-40" />
            <p>Your queue is empty.</p>
            <p className="mt-1 opacity-75">Play any track from your library to begin.</p>
          </div>
        ) : (
          <ul className="space-y-1">
            {queue.map((track, idx) => {
              const isCurrent = idx === queueIndex;
              return (
                <li
                  key={`${track.id}-${idx}`}
                  className={`group flex items-center justify-between rounded-md px-2.5 py-2 transition-colors ${
                    isCurrent
                      ? "bg-blue-50 text-blue-900 dark:bg-blue-950/50 dark:text-blue-200"
                      : "hover:bg-zinc-200/60 dark:hover:bg-zinc-900"
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => playFromQueue(idx)}
                    className="min-w-0 flex-1 text-left"
                  >
                    <p className="truncate text-xs font-medium">{track.title}</p>
                    <p className="truncate text-[11px] text-zinc-500 dark:text-zinc-400">
                      {track.artist}
                    </p>
                  </button>
                  <div className="ml-2 flex shrink-0 items-center gap-1.5">
                    <span className="text-[11px] tabular-nums text-zinc-500 dark:text-zinc-400">
                      {formatTime(track.duration_sec)}
                    </span>
                    <button
                      type="button"
                      onClick={() => removeFromQueue(idx)}
                      title="Remove from queue"
                      className="rounded p-1 text-zinc-400 opacity-0 transition-opacity hover:bg-zinc-300/60 hover:text-red-600 group-hover:opacity-100 dark:hover:bg-zinc-800 dark:hover:text-red-400"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </aside>
  );
}
