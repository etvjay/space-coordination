import type { Metadata } from "next";
import type { ReactNode } from "react";
import Link from "next/link";
import { Fira_Code, Fira_Sans } from "next/font/google";
import "./globals.css";
import { ModeBanner } from "@/components/ModeBanner";
import { SessionNav } from "@/components/SessionNav";
import { VerificationBanner } from "@/components/VerificationBanner";
import { getConfig, publicConfigSummary } from "@/lib/config";

const firaSans = Fira_Sans({
  subsets: ["latin"],
  weight: ["400", "500", "600"],
  variable: "--font-fira-sans",
  display: "swap",
});

const firaCode = Fira_Code({
  subsets: ["latin"],
  weight: ["400", "500"],
  variable: "--font-fira-code",
  display: "swap",
});

export const metadata: Metadata = {
  title: "SpaceCoord — coordination and assurance for human-agent work",
  description:
    "SpaceCoord shows where human-agent work stands: what agents executed, on which model, at what cost, what is verified, what is blocked, and what humans accepted.",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  const config = publicConfigSummary(getConfig());
  return (
    <html lang="en" className={`${firaSans.variable} ${firaCode.variable}`}>
      <body>
        <ModeBanner config={config} />
        <header className="site-header">
          <Link href="/" className="brand">
            <svg className="brand-mark" viewBox="0 0 18 18" aria-hidden="true" focusable="false">
              <path
                d="M9 3.2v4.6M9 7.8 4.4 13.2M9 7.8l4.6 5.4"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.4"
                strokeLinecap="round"
              />
              <circle cx="9" cy="3" r="1.9" className="bm-node" />
              <circle cx="4.4" cy="13.4" r="1.5" fill="currentColor" />
              <circle cx="13.6" cy="13.4" r="1.5" fill="currentColor" />
            </svg>
            SpaceCoord
          </Link>
          <SessionNav />
        </header>
        <VerificationBanner />
        <main className="shell">{children}</main>
        <footer className="site-footer">
          SpaceCoord buildathon scaffold. The live demo case evaluates Pegasystems&apos; publicly
          published Data Processing Addendum (Revised August 2024); synthetic Northstar fixtures are
          labelled as fictional. Evidence checks are structural and integrity-bound: a quote occurs
          on the cited page and stored page text and bytes still match their recorded hashes. They
          do not certify truth, current practice, or compliance. Acceptance is human-owned.
        </footer>
      </body>
    </html>
  );
}
