import type { Metadata } from "next";
import Link from "next/link";
import { ACCURATE_SCOPE } from "@/lib/accurate/client";
import { APP_NAME } from "@/lib/brand";

export const metadata: Metadata = {
  title: "Penjelasan Integrasi",
  description: `Cara ${APP_NAME} membaca dan menulis data Accurate Online, termasuk scope OAuth dan alur integrasi dari Accurate Store.`,
};

const SCOPE_COPY: Record<string, string> = {
  sales_invoice_view: "Membaca faktur penjualan yang sudah ada, agar pembaruan dan penghapusan mengenai dokumen yang tepat.",
  sales_invoice_save: "Membuat, mengubah, dan menghapus faktur penjualan setelah admin menjalankan sync.",
  sales_invoice_delete: "Menghapus faktur penjualan untuk pesanan batal atau retur yang belum tutup buku, setelah admin mengonfirmasi ringkasan.",
  sales_return_view: "Membaca Retur Penjualan, agar retur yang sama tidak dibuat dua kali.",
  sales_return_save: "Membuat Retur Penjualan untuk pesanan retur yang sudah tutup buku, setelah admin mengonfirmasi ringkasan.",
  customer_view: "Membaca pelanggan untuk mencocokkan nama pembeli dengan nomor pelanggan yang sudah ada.",
  customer_save: "Membuat pelanggan baru bila nama pembeli belum ada di Accurate.",
  warehouse_view: "Membaca gudang, supaya baris faktur dapat merujuk gudang yang sudah ada.",
  branch_view: "Membaca cabang, supaya faktur dapat merujuk cabang yang sudah ada.",
};

const SCOPES = ACCURATE_SCOPE.split(/\s+/).filter(Boolean);

export default function IntegrasiPage() {
  return (
    <>
      <h1>Penjelasan Integrasi</h1>
      <p className="lede">
        Integrasi ini menghubungkan satu database Accurate Online dengan {APP_NAME}. Sync tidak berjalan sendiri: admin meninjau antrean, lalu mengirim faktur yang sudah diperiksa.
      </p>

      <section>
        <h2>Data yang dibaca</h2>
        <ul>
          <li>Pelanggan, lewat pencarian nama pada customer/list.</li>
          <li>Faktur penjualan yang sudah ada, lewat sales-invoice/detail dan sales-invoice/list, supaya pembaruan memakai dokumen yang sama.</li>
          <li>Gudang dan cabang. Aplikasi meminta izin baca keduanya dan mengisi nama gudang pada baris faktur dari pengaturan yang sudah dipetakan. Aplikasi tidak membuat gudang atau cabang baru.</li>
          <li>
            Barang, hanya untuk HPP. Pembacaan memakai token API Accurate pada endpoint item/get-nearest-cost.do dan, bila diperlukan, item/detail.do.
            Di Accurate, pembacaan barang itu memakai izin <code>item_view</code>. Izin ini tidak diminta pada URL otorisasi OAuth di bawah, dan aplikasi tidak menulis data barang.
          </li>
        </ul>
      </section>

      <section>
        <h2>Data yang ditulis</h2>
        <ul>
          <li>Pelanggan baru, lewat customer/save, hanya bila nama pembeli pada pesanan belum ada.</li>
          <li>Faktur penjualan, lewat sales-invoice/save. Nomor faktur memakai nomor pesanan.</li>
          <li>Penghapusan faktur penjualan, lewat sales-invoice/delete, untuk pesanan batal atau retur yang belum tutup buku dan memang harus dihapus menurut aturan sync. Sebelum menghapus, aplikasi membaca faktur dulu untuk memastikan faktur masih ada.</li>
          <li>Retur Penjualan, lewat sales-return/save, untuk pesanan retur yang sudah tutup buku. Retur merujuk nomor faktur asal.</li>
        </ul>
        <p>Gudang, cabang, dan master barang tidak dibuat atau diubah oleh aplikasi ini.</p>
      </section>

      <section>
        <h2>Scope OAuth</h2>
        <p>
          Tombol Hubungkan Accurate membuka otorisasi Accurate dengan scope berikut, sesuai konstanta <code>ACCURATE_SCOPE</code> pada kode aplikasi:
        </p>
        <ul>
          {SCOPES.map((scope) => (
            <li key={scope}><code>{scope}</code> — {SCOPE_COPY[scope] ?? "Izin ini diminta pada URL otorisasi."}</li>
          ))}
        </ul>
        <p>
          Selain scope OAuth itu, pembacaan HPP memakai token API Accurate dan izin baca barang (<code>item_view</code>) pada token tersebut. Token API tidak disimpan di peramban.
        </p>
      </section>

      <section>
        <h2>Alur dari Accurate Store</h2>
        <ol>
          <li>Admin menekan tombol Integrasi pada halaman aplikasi di Accurate Store.</li>
          <li>Accurate membuka URL integrasi aplikasi, yaitu <code>/integrasi/accurate?databaseId=...</code>, dan menyertakan ID database yang dipilih.</li>
          <li>Halaman itu hanya melanjutkan admin yang sudah masuk dan punya izin pengaturan, dan hanya bila ID database sudah dikonfigurasi untuk AsiaCommerce. Pengunjung lain melihat pemberitahuan bahwa aplikasi ini untuk pemakaian internal. Tidak ada tombol daftar akun dan tidak ada tombol otorisasi di halaman itu.</li>
          <li>Admin yang diizinkan menekan Lanjutkan Integrasi. Aplikasi membuka Koneksi Accurate dan mengingat ID database tersebut.</li>
          <li>Bila koneksi belum ada, admin menekan Hubungkan Accurate di halaman pengaturan. Accurate menampilkan layar otorisasi. Setelah diizinkan, aplikasi kembali ke pengaturan.</li>
          <li>Database dari tautan integrasi diutamakan pada pilihan database bila ID-nya diizinkan. Admin memeriksanya, lalu menyimpan.</li>
          <li>Setelah itu, sync pesanan tetap dilakukan manual dari antrean Sinkron ke Accurate.</li>
        </ol>
        <p>
          Halaman penerimaan URL integrasi ada di <Link href="/integrasi/accurate">/integrasi/accurate</Link>. Nilai yang diisi pada Accurate sebagai URL Integrasi adalah alamat publik halaman itu, tanpa parameter.
        </p>
      </section>

      <section>
        <h2>Sync ditinjau admin</h2>
        <p>
          Tidak ada sync otomatis ke faktur. Pesanan yang berubah masuk antrean. Admin melihat alasan, tindakan yang akan terjadi (buat, ubah, hapus, atau retur), dan pratinjau total faktur. Baru setelah itu admin menekan Sync. Pesanan yang tidak perlu dikirim dapat diabaikan. Pesanan yang sudah tutup buku tidak diproses otomatis.
        </p>
      </section>

      <section>
        <h2>Memutus integrasi</h2>
        <p>
          Admin yang memiliki izin pengaturan membuka Pengaturan, lalu Koneksi Accurate, dan menekan Putuskan. Tindakan itu menghapus token OAuth yang tersimpan di server aplikasi. Akses di sisi Accurate dapat dicabut dari pengaturan akun Accurate Online atau dari daftar aplikasi yang diizinkan pada database tersebut.
        </p>
      </section>

      <section>
        <h2>Keamanan data</h2>
        <ul>
          <li>Client secret Accurate dan token akses disimpan di server. Keduanya tidak ditulis ke peramban.</li>
          <li>Sesi admin memakai cookie httpOnly. ID database dari Accurate Store disimpan di cookie httpOnly selama 30 menit hanya bila ID itu sudah dikonfigurasi untuk perusahaan ini.</li>
          <li>Menghubungkan, menguji, dan memutus Accurate membutuhkan izin mengelola pengaturan.</li>
          <li>Pengiriman faktur hanya terjadi ketika admin menjalankan sync, dan hanya untuk pesanan yang lolos aturan tutup buku.</li>
          <li>Data pesanan dipakai untuk operasional penjualan dan pencatatan akuntansi AsiaCommerce. Aplikasi ini tidak menjual data tersebut.</li>
        </ul>
        <p>
          Ringkasan pemakaian dan privasi ada di <Link href="/syarat-ketentuan">Syarat & Ketentuan</Link>.
        </p>
      </section>
    </>
  );
}
