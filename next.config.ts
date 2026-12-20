import type { NextConfig } from "next";

/**
 * Baseline hardening headers (security audit F5). The app ships no inline-script CSP yet
 * (Next.js needs a nonce pipeline for that), but these cover the cheap wins: no MIME
 * sniffing, no framing, no referrer leakage to third parties, no device APIs.
 */
const SECURITY_HEADERS = [
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
];

const nextConfig: NextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  async headers() {
    return [{ source: "/:path*", headers: SECURITY_HEADERS }];
  },
};

export default nextConfig;
