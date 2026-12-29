import type { Metadata, Viewport } from "next";
import { Inter, JetBrains_Mono, Space_Grotesk } from "next/font/google";
import type { ReactNode } from "react";
import { SiteAnalytics } from "@/components/site/SiteAnalytics";
import { analyticsEnabled, gaConfigScript, GA_MEASUREMENT_ID, SITE_TITLE } from "@/lib/site";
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

/**
 * Shared by the site pages (`app/(site)`, which add the site header) and the mini app's slim pages (`app/mini`).
 * The testnet notice is here so both show it.
 */
export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" className={`${inter.variable} ${spaceGrotesk.variable} ${jetbrainsMono.variable}`}>
      <head>{analyticsEnabled() ? <GoogleAnalytics /> : null}</head>
      <body>
        <a href="#main" className="skip-link">
          Skip to content
        </a>
        <p className="testnet-band">Testnet. Data may be reset at any time and has no financial value.</p>
        {children}
        {analyticsEnabled() ? <SiteAnalytics /> : null}
      </body>
    </html>
  );
}

/**
 * GA4, production only (analyticsEnabled). Plain script tags, not next/script or @next/third-parties:
 * Search Console verifies tagcaster.app by finding this snippet in the <head> of the served HTML, and
 * those add it from JavaScript after the page loads. Mini app pages load gtag.js but do not configure it
 * (gaConfigScript); their one event is a separate hit (lib/mini/analytics.ts).
 */
function GoogleAnalytics() {
  return (
    <>
      <script async src={`https://www.googletagmanager.com/gtag/js?id=${GA_MEASUREMENT_ID}`} />
      <script id="ga4" dangerouslySetInnerHTML={{ __html: gaConfigScript() }} />
    </>
  );
}
