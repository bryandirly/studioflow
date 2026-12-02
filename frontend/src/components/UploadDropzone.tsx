"use client";

import React, { useRef, useState } from "react";
import { UploadCloud } from "lucide-react";
import { isSupportedAudioFile, SUPPORTED_AUDIO_EXTENSIONS } from "@/lib/format";
import { useToast } from "@/context/ToastContext";

interface UploadDropzoneProps {
  uploading: boolean;
  onUploadFiles: (files: File[]) => Promise<void>;
}

export function UploadDropzone({
  uploading,
  onUploadFiles,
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
      className={`flex flex-col items-center justify-center rounded-2xl border border-dashed p-10 text-center backdrop-blur-md transition-colors ${
        isDragging
          ? "border-[var(--accent-text)] bg-[var(--accent-soft)]"
          : "border-[var(--border-strong)] bg-[var(--bg-glass)] hover:border-[var(--accent-text)]/60"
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
      <UploadCloud className="mb-3 h-9 w-9 text-[var(--accent-text)]" />
      <p className="text-base font-bold text-[var(--text-primary)]">
        {uploading
          ? "Uploading and extracting metadata..."
          : "Drop your local audio files here"}
      </p>
      <p className="mt-1 text-xs text-[var(--text-secondary)]">
        Supports MP3, WAV, M4A, FLAC, and OGG. Stored 100% locally for offline playback.
      </p>
      <button
        type="button"
        disabled={uploading}
        onClick={() => inputRef.current?.click()}
        className="mt-5 rounded-full bg-[var(--pill-primary-bg)] px-6 py-2.5 text-xs font-bold text-[var(--pill-primary-fg)] transition-transform hover:scale-105 hover:opacity-90 disabled:opacity-50"
      >
        Choose Audio Files
      </button>
    </div>
  );
}
