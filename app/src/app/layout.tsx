import type { Metadata, Viewport } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Urus Klip — AI Video Clipper Auto-Fokus Pembicara",
  description:
    "Urus Klip mengubah video panjang (YouTube, Google Drive, atau upload) menjadi klip pendek vertikal otomatis: deteksi poin penting, fokus pembicara aktif, judul & subtitle kustom.",
  applicationName: "Urus Klip",
  manifest: "/manifest.webmanifest",
  icons: {
    icon: [
      { url: "/favicon.ico", sizes: "any" },
      { url: "/favicon-32.png", type: "image/png", sizes: "32x32" },
    ],
    apple: [{ url: "/apple-touch-icon.png", sizes: "180x180", type: "image/png" }],
  },
  appleWebApp: { capable: true, title: "Urus Klip", statusBarStyle: "default" },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#3E2723" },
    { media: "(prefers-color-scheme: dark)", color: "#180F0C" },
  ],
};

const themeInitScript = `
(function() {
  try {
    var stored = localStorage.getItem('urus-klip-theme');
    var prefersDark = window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches;
    if (stored === 'dark' || (!stored && prefersDark)) {
      document.documentElement.classList.add('dark');
    } else {
      document.documentElement.classList.remove('dark');
    }
  } catch (e) {}
})();
`;

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="id" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: themeInitScript }} />
      </head>
      <body className="min-h-screen bg-[#FBF8F4] text-[#3E2723] antialiased transition-colors duration-200 dark:bg-[#180F0C] dark:text-[#FBF8F4]">
        {children}
      </body>
    </html>
  );
}
