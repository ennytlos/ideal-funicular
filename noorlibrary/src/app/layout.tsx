import type { Metadata, Viewport } from "next";
import "./globals.css";
import { AppProvider } from "../context/AppContext";
import Navbar from "../components/Navbar";
import Footer from "../components/Footer";
import PwaInstallPrompt from "../components/PwaInstallPrompt";
import { APP_BASE_URL } from "../lib/links";

export const viewport: Viewport = {
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#ffffff" },
    { media: "(prefers-color-scheme: dark)", color: "#0b0f19" },
  ],
  width: "device-width",
  initialScale: 1,
};

export const metadata: Metadata = {
  metadataBase: new URL(APP_BASE_URL),
  title: "Noor Library | Authentic Islamic Knowledge",
  description:
    "A digital Islamic sanctuary dedicated to preserving and disseminating authentic Islamic knowledge—bringing the Noble Quran, authentic Hadith, daily Adhkar, verified prayer times, and classical treatises into modern daily life.",
  manifest: "/manifest.json",
  appleWebApp: {
    capable: true,
    title: "Noor Library",
    statusBarStyle: "default",
  },
  icons: {
    icon: [
      { url: "/icons/icon-192x192.png", sizes: "192x192", type: "image/png" },
      { url: "/icons/icon-512x512.png", sizes: "512x512", type: "image/png" },
    ],
    shortcut: "/icons/icon-192x192.png",
    apple: [
      { url: "/icons/apple-touch-icon.png", sizes: "180x180", type: "image/png" },
    ],
  },
  openGraph: {
    title: "Noor Library",
    description: "A digital Islamic sanctuary dedicated to preserving and disseminating authentic Islamic knowledge.",
    siteName: "Noor Library",
    type: "website",
    url: APP_BASE_URL,
    images: [
      {
        url: `${APP_BASE_URL}/noor_logo.png`,
        width: 512,
        height: 512,
        alt: "Noor Library Logo",
      },
    ],
  },
  twitter: {
    card: "summary_large_image",
    title: "Noor Library",
    description: "A digital Islamic sanctuary dedicated to preserving and disseminating authentic Islamic knowledge.",
    images: [`${APP_BASE_URL}/noor_logo.png`],
  },
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" data-scroll-behavior="smooth" suppressHydrationWarning>
      <head>
        <link rel="preconnect" href="https://fonts.googleapis.com" />
        <link rel="preconnect" href="https://fonts.gstatic.com" crossOrigin="anonymous" />
        <link
          rel="stylesheet"
          href="https://fonts.googleapis.com/css2?family=Outfit:wght@300;400;500;600;700;800&family=Inter:wght@300;400;500;600;700&family=Amiri:ital,wght@0,400;0,700;1,400;1,700&family=Amiri+Quran&family=Scheherazade+New:wght@400;700&family=Noto+Naskh+Arabic:wght@400;700&display=swap"
        />
        <script
          dangerouslySetInnerHTML={{
            __html: `
              (function() {
                try {
                  const savedTheme = localStorage.getItem('theme');
                  const theme = savedTheme || (window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
                  document.documentElement.setAttribute('data-theme', theme);
                  const themeColor = theme === 'dark' ? '#0b0f19' : '#ffffff';
                  document.querySelectorAll('meta[name="theme-color"]').forEach(function(m) {
                    m.setAttribute('content', themeColor);
                    m.removeAttribute('media');
                  });
                } catch (e) {}
              })();
            `,
          }}
        />
      </head>
      <body>
        <AppProvider>
          <Navbar />
          <main
            style={{
              minHeight: "100vh",
              display: "flex",
              flexDirection: "column",
            }}
          >
            {children}
          </main>
          <Footer />
          <PwaInstallPrompt />
        </AppProvider>
      </body>
    </html>
  );
}
