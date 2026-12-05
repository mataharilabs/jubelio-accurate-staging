import Link from "next/link";
import { PublicNav } from "@/components/public-nav";

/** No contact address is stored in this repository. Replace before the Accurate Store listing goes live. */
export const PUBLIC_CONTACT_TODO = "TODO: isi email kontak";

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
          Kontak: <span className="todo">{PUBLIC_CONTACT_TODO}</span>. Alamat email belum ada di repositori. Pemilik aplikasi mengisinya sebelum halaman ini dipakai di Accurate Store.
        </p>
        <p>AsiaCommerce · Jubelio → Accurate. Alat internal untuk admin, bukan toko untuk pembeli.</p>
      </footer>
    </div>
  );
}
