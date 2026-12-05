import Link from "next/link";
import { PublicNav } from "@/components/public-nav";

export const PUBLIC_CONTACT_EMAIL = "lintasecommerce@gmail.com";

export function PublicContactLink() {
  return <a href={`mailto:${PUBLIC_CONTACT_EMAIL}`}>{PUBLIC_CONTACT_EMAIL}</a>;
}

export function PublicFrame({ children }: { children: React.ReactNode }) {
  return (
    <div className="pub">
      <header className="pub-top">
        <Link href="/tentang" className="pub-brand">
          <span className="pub-mark" aria-hidden="true">JA</span>
          <span>
            <strong>Jubelio → Accurate</strong>
            <small>AsiaCommerce</small>
          </span>
        </Link>
        <PublicNav placement="header" />
      </header>
      <main>{children}</main>
      <footer className="pub-foot">
        <PublicNav placement="footer" />
        <p>
          Kontak: <PublicContactLink />
        </p>
        <p>AsiaCommerce · Jubelio → Accurate. Alat internal untuk admin, bukan toko untuk pembeli.</p>
      </footer>
    </div>
  );
}
