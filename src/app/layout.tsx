import "@fontsource-variable/archivo/wdth.css";
import "./globals.css";
import type { Metadata } from "next";
import { connection } from "next/server";
import type { ReactNode } from "react";

export const metadata: Metadata = {
  title: { default: "Factseam", template: "%s, Factseam" },
  description: "Product copy in which every statement is tied to your product data.",
  robots: { index: false },
};

export default async function RootLayout({ children }: { children: ReactNode }) {
  // Every page is rendered per request: the content security policy needs a fresh nonce.
  await connection();
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
