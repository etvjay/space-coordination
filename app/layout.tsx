import type { Metadata } from "next";
import type { ReactNode } from "react";
import Link from "next/link";
import "./globals.css";
import { ModeBanner } from "@/components/ModeBanner";
import { getConfig, publicConfigSummary } from "@/lib/config";

export const metadata: Metadata = {
  title: "SpaceCoord — coordination and assurance for human-agent work",
  description:
    "SpaceCoord is a coordination and assurance system for collaborative human-agent work: Goal Spaces, mandated Source Spaces, coordination requests, versioned artifacts with source-anchored evidence, and Space View.",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  const config = publicConfigSummary(getConfig());
  return (
    <html lang="en">
      <body>
        <ModeBanner config={config} />
        <header className="topbar">
          <Link href="/" className="brand">
            SpaceCoord
          </Link>
          <nav>
            <Link href="/">Overview</Link>
            <Link href="/goals/new">New Goal Space</Link>
            <Link href="/api/health">API health</Link>
          </nav>
        </header>
        <main className="shell">{children}</main>
        <footer className="footer">
          SpaceCoord buildathon scaffold. Vendor material in this repository is fictional
          demonstration material and is labelled as such. Evidence checks are structural — they do
          not certify truth, authenticity or compliance.
        </footer>
      </body>
    </html>
  );
}
