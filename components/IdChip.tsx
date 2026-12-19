"use client";

import { useEffect, useRef, useState } from "react";

/**
 * Names before UUIDs (doc 18 §7 redesign): machine identities render as a
 * small monospace chip showing the first 8 characters + "…". The full id lives
 * in the title attribute, and a click copies it to the clipboard
 * (navigator.clipboard — never an alert, never a prompt).
 *
 * If the clipboard is unavailable (insecure context, permissions), the copy
 * silently no-ops: the title attribute still carries the full id.
 */
export function IdChip({ id, label }: { id: string; label?: string }) {
  const [copied, setCopied] = useState(false);
  const timer = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (timer.current !== null) window.clearTimeout(timer.current);
    };
  }, []);

  const truncated = `${id.slice(0, 8)}…`;
  const title = `${label ? `${label}: ` : ""}${id} — click to copy`;

  async function copyId(): Promise<void> {
    let ok = false;
    try {
      await navigator.clipboard.writeText(id);
      ok = true;
    } catch {
      // Clipboard API unavailable (insecure context, permission denied) — try
      // the legacy synchronous path before giving up. Never an alert/prompt.
      try {
        const scratch = document.createElement("textarea");
        scratch.value = id;
        scratch.setAttribute("readonly", "true");
        scratch.style.position = "fixed";
        scratch.style.opacity = "0";
        document.body.appendChild(scratch);
        scratch.select();
        ok = document.execCommand("copy");
        scratch.remove();
      } catch {
        ok = false;
      }
    }
    if (ok) {
      setCopied(true);
      if (timer.current !== null) window.clearTimeout(timer.current);
      timer.current = window.setTimeout(() => setCopied(false), 1400);
    }
    // Both paths failed: no feedback state — the title attribute still carries
    // the full id, so nothing is lost.
  }

  return (
    <button
      type="button"
      className={`id-chip${copied ? " copied" : ""}`}
      onClick={() => {
        void copyId();
      }}
      title={copied ? "Copied" : title}
      aria-label={`copy ${label ?? "id"} ${id}`}
    >
      <span className="id-chip-id">{truncated}</span>
      <span className="id-chip-hint" aria-hidden="true">
        {copied ? "copied" : "copy"}
      </span>
    </button>
  );
}
