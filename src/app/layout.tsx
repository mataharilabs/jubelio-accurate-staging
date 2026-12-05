import type { Metadata } from "next";
import { IBM_Plex_Mono, Inter } from "next/font/google";
import { AppChrome } from "@/components/ui/feedback";
import { APP_NAME } from "@/lib/brand";
import "./globals.css";

const sans = Inter({
  subsets: ["latin"],
  variable: "--font-sans",
  weight: ["400", "500", "600", "700"],
});

const mono = IBM_Plex_Mono({
  subsets: ["latin"],
  variable: "--font-mono",
  weight: ["400", "500"],
});

const description = "Dashboard penjualan AsiaCommerce: tarik pesanan dari Jubelio, tinjau, lalu sinkron ke faktur Accurate.";

export const metadata: Metadata = {
  applicationName: APP_NAME,
  title: {
    default: APP_NAME,
    template: `%s · ${APP_NAME}`,
  },
  description,
  openGraph: {
    siteName: APP_NAME,
    title: APP_NAME,
    description,
    locale: "id_ID",
    type: "website",
  },
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="id">
      <body className={`${sans.variable} ${mono.variable} ${sans.className} antialiased`}><AppChrome />{children}</body>
    </html>
  );
}
