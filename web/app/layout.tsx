import { GoogleAnalytics } from "@next/third-parties/google";
import { Analytics } from "@vercel/analytics/next";
import type { Metadata, Viewport } from "next";
import { Inter, JetBrains_Mono, Space_Grotesk } from "next/font/google";
import type { ReactNode } from "react";
import { SiteHeader } from "@/components/site/SiteHeader";
import { analyticsEnabled, GA_MEASUREMENT_ID, SITE_TITLE } from "@/lib/site";
import { pageMetadata, SITE_URL } from "@/lib/site-metadata";
import "./globals.css";

const inter = Inter({ subsets: ["latin", "latin-ext", "vietnamese"], variable: "--font-inter", display: "swap" });
const spaceGrotesk = Space_Grotesk({
  subsets: ["latin", "latin-ext", "vietnamese"],
  weight: ["500", "700"],
  variable: "--font-space-grotesk",
  display: "swap",
});
const jetbrainsMono = JetBrains_Mono({
  subsets: ["latin"],
  weight: ["400", "500"],
  variable: "--font-jetbrains-mono",
  display: "swap",
});

export const metadata: Metadata = {
  // Absolute URLs for the canonical links and the link-preview images.
  metadataBase: new URL(SITE_URL),
  ...pageMetadata(SITE_TITLE, "/"),
  title: { default: SITE_TITLE, template: `%s · ${SITE_TITLE}` },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  themeColor: "#ffffff",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" className={`${inter.variable} ${spaceGrotesk.variable} ${jetbrainsMono.variable}`}>
      <body>
        <a href="#main" className="skip-link">
          Skip to content
        </a>
        <p className="testnet-band">Testnet. Data may be reset at any time and has no financial value.</p>
        <SiteHeader />
        {children}
        {analyticsEnabled() ? <Analytics /> : null}
      </body>
      {analyticsEnabled() ? <GoogleAnalytics gaId={GA_MEASUREMENT_ID} /> : null}
    </html>
  );
}
