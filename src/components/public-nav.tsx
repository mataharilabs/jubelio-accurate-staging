"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

const LINKS = [
  { href: "/tentang", label: "Tentang" },
  { href: "/integrasi", label: "Integrasi" },
  { href: "/syarat-ketentuan", label: "Syarat & Ketentuan" },
];

export function PublicNav({ placement }: { placement: "header" | "footer" }) {
  const pathname = usePathname();
  const internalGate = pathname === "/integrasi/accurate";
  return (
    <nav aria-label={placement === "header" ? "Halaman publik" : "Tautan bawah"}>
      {LINKS.map((link) => (
        <Link key={link.href} href={link.href}>{link.label}</Link>
      ))}
      {internalGate ? null : <Link href="/masuk">Masuk</Link>}
    </nav>
  );
}
