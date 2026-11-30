"use client";

import React, { useRef, useState } from "react";
import { UploadCloud } from "lucide-react";
import { isSupportedAudioFile, SUPPORTED_AUDIO_EXTENSIONS } from "@/lib/format";
import { useToast } from "@/context/ToastContext";

interface UploadDropzoneProps {
  uploading: boolean;
  onUploadFiles: (files: File[]) => Promise<void>;
  compact?: boolean;
}

export function UploadDropzone({
  uploading,
  onUploadFiles,
  compact = false,
}: UploadDropzoneProps) {
  const { showToast } = useToast();
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [isDragging, setIsDragging] = useState(false);

  const handleFiles = async (fileList: FileList | null) => {
    if (!fileList || fileList.length === 0) return;
    const all = Array.from(fileList);
    const valid = all.filter(isSupportedAudioFile);
    const invalidCount = all.length - valid.length;

    if (invalidCount > 0) {
      showToast(
        `Skipped ${invalidCount} unsupported file(s). Supported: ${SUPPORTED_AUDIO_EXTENSIONS.join(", ")}.`,
        "error"
      );
    }
    if (valid.length > 0) {
      await onUploadFiles(valid);
    }
  };

  if (compact) {
    return (
      <>
        <input
          ref={inputRef}
          type="file"
          multiple
          accept={SUPPORTED_AUDIO_EXTENSIONS.join(",")}
          className="hidden"
          onChange={(e) => {
            void handleFiles(e.target.files);
            e.target.value = "";
          }}
        />
        <button
          type="button"
          disabled={uploading}
          onClick={() => inputRef.current?.click()}
          className="inline-flex items-center gap-1.5 rounded-md bg-zinc-900 px-3 py-1.5 text-xs font-medium text-white transition-colors hover:bg-zinc-800 disabled:opacity-50 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-zinc-200"
        >
          <UploadCloud className="h-3.5 w-3.5" />
          {uploading ? "Uploading..." : "Upload Audio"}
        </button>
      </>
    );
  }

  return (
    <div
      onDragOver={(e) => {
        e.preventDefault();
        setIsDragging(true);
      }}
      onDragLeave={() => setIsDragging(false)}
      onDrop={(e) => {
        e.preventDefault();
        setIsDragging(false);
        void handleFiles(e.dataTransfer.files);
      }}
      className={`flex flex-col items-center justify-center rounded-xl border-2 border-dashed p-10 text-center transition-colors ${
        isDragging
          ? "border-blue-500 bg-blue-50/50 dark:border-blue-400 dark:bg-blue-950/20"
          : "border-zinc-300 bg-zinc-50/60 dark:border-zinc-800 dark:bg-zinc-900/30"
      }`}
    >
      <input
        ref={inputRef}
        type="file"
        multiple
        accept={SUPPORTED_AUDIO_EXTENSIONS.join(",")}
        className="hidden"
        onChange={(e) => {
          void handleFiles(e.target.files);
          e.target.value = "";
        }}
      />
      <UploadCloud className="mb-3 h-8 w-8 text-zinc-400 dark:text-zinc-500" />
      <p className="text-sm font-medium text-zinc-900 dark:text-zinc-100">
        {uploading ? "Uploading and extracting metadata..." : "Drop your audio files here"}
      </p>
      <p className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">
        Supports MP3, WAV, M4A, FLAC, and OGG. Stored 100% locally.
      </p>
      <button
        type="button"
        disabled={uploading}
        onClick={() => inputRef.current?.click()}
        className="mt-4 rounded-md bg-zinc-900 px-4 py-2 text-xs font-medium text-white transition-colors hover:bg-zinc-800 disabled:opacity-50 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-zinc-200"
      >
        Choose Files
      </button>
    </div>
  );
}
