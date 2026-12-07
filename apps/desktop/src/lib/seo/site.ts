import { RELEASE } from "../release";

/** The one public origin. Canonicals, Open Graph URLs and the sitemap all use it. */
export const SITE_URL = "https://editfiles.app";
export const SITE_NAME = "EditFiles";

const LICENSE_URL = `${RELEASE.repo}/blob/main/LICENSE`;
const FREE = { "@type": "Offer", price: "0", priceCurrency: "USD" };

/** Structured data for the browser app at /desk. */
export const webAppJsonLd = {
  "@context": "https://schema.org",
  "@type": "WebApplication",
  name: SITE_NAME,
  url: `${SITE_URL}/desk`,
  description:
    "Edit and convert PDFs, images, spreadsheets, text, video and archives in the browser. Files stay on the device: no account, no upload, no telemetry.",
  applicationCategory: "UtilitiesApplication",
  operatingSystem: "Any (modern web browser)",
  browserRequirements: "Requires JavaScript and WebAssembly.",
  isAccessibleForFree: true,
  offers: FREE,
  license: LICENSE_URL,
  image: `${SITE_URL}/og/editfiles-web-app.jpg`,
  sameAs: [RELEASE.repo],
};

export const websiteJsonLd = {
  "@context": "https://schema.org",
  "@type": "WebSite",
  name: SITE_NAME,
  url: `${SITE_URL}/`,
};

/** Structured data for the macOS app on /download. */
export const desktopAppJsonLd = {
  "@context": "https://schema.org",
  "@type": "SoftwareApplication",
  name: SITE_NAME,
  url: `${SITE_URL}/download`,
  description:
    "A local-first file suite for macOS: edit PDFs, images, spreadsheets, text, video and archives in real folders. Open source under GPL-3.0.",
  applicationCategory: "UtilitiesApplication",
  operatingSystem: "macOS 14.4 or later (Apple Silicon)",
  softwareVersion: RELEASE.version,
  downloadUrl: RELEASE.dmg,
  releaseNotes: RELEASE.page,
  isAccessibleForFree: true,
  offers: FREE,
  license: LICENSE_URL,
  image: `${SITE_URL}/og/editfiles-download.jpg`,
  sameAs: [RELEASE.repo],
};
