import type { NextConfig } from "next";

const config: NextConfig = {
  // The container image copies only what the server needs; `next start` wants the normal output.
  ...(process.env.BUILD_STANDALONE === "1" ? { output: "standalone" as const } : {}),
  poweredByHeader: false,
  // This and agentUpgrade below: `next dev` would otherwise write into the AGENTS.md of whoever works on this folder.
  agentRules: false,
  reactStrictMode: true,
  // The pg driver and the queue use Node.js features that do not survive bundling.
  serverExternalPackages: ["pg", "pg-boss", "nodemailer", "better-auth"],
  experimental: {
    agentUpgrade: false,
    // Product files may have 5 MB; the importer checks that limit itself and says so in words.
    serverActions: { bodySizeLimit: "6mb" },
  },
  headers: async () => [
    {
      source: "/:path*",
      headers: [
        { key: "X-Content-Type-Options", value: "nosniff" },
        { key: "X-Frame-Options", value: "DENY" },
        // The sign-in link carries its token in the address, so the address must not travel to other pages.
        { key: "Referrer-Policy", value: "same-origin" },
        { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
      ],
    },
  ],
};

export default config;
