import type { Metadata } from "next";
import { Syne, DM_Sans, JetBrains_Mono } from "next/font/google";
import "./globals.css";

const syne = Syne({
  variable: "--font-display",
  subsets: ["latin"],
  weight: ["600", "700", "800"],
});

const dmSans = DM_Sans({
  variable: "--font-sans",
  subsets: ["latin"],
  weight: ["400", "500", "600", "700"],
});

const jetbrainsMono = JetBrains_Mono({
  variable: "--font-mono",
  subsets: ["latin"],
  weight: ["400", "500", "600"],
});

export const metadata: Metadata = {
  title: "Kino — Ultra-Low-Latency Cinema Video Calling",
  description:
    "Direct P2P 60fps video calling built for watching movies, YouTube, and Netflix together with instant tab video detection, Rave playback controls, online subtitles, and on-device voice syncing.",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html
      lang="en"
      data-kino-app="true"
      className={`${syne.variable} ${dmSans.variable} ${jetbrainsMono.variable} h-full dark antialiased`}
    >
      <body className="min-h-full bg-[#08090B] text-[#F3F4F6] font-sans selection:bg-amber-500/30 selection:text-amber-100">
        {children}
      </body>
    </html>
  );
}
