import type { Metadata } from "next";
import Link from "next/link";
import { APP_NAME } from "@/lib/brand";

export const metadata: Metadata = {
  title: "Halaman tidak ada",
};

export default function NotFound() {
  return (
    <div className="mx-auto max-w-md px-6 py-24">
      <p className="text-sm font-semibold text-primary">{APP_NAME}</p>
      <h1 className="mt-2 text-2xl font-semibold">Halaman tidak ada</h1>
      <p className="mt-2 text-sm text-muted">Tautan itu tidak mengarah ke batch atau menu yang dikenal.</p>
      <Link href="/" className="mt-4 inline-block text-sm text-primary">Kembali ke dasbor</Link>
    </div>
  );
}
