import type { Metadata } from "next";
import Link from "next/link";

export const metadata: Metadata = {
  title: "Pengenalan Aplikasi · Jubelio → Accurate",
  description: "Aplikasi internal AsiaCommerce untuk menarik pesanan Jubelio, meninjau data, dan mengirim faktur penjualan ke Accurate Online.",
};

export default function TentangPage() {
  return (
    <>
      <h1>Pengenalan Aplikasi</h1>
      <p className="lede">
        Jubelio → Accurate membantu admin AsiaCommerce menarik pesanan marketplace dari Jubelio, merapikan dan meninjau angkanya, lalu mengirimnya sebagai Faktur Penjualan di Accurate Online.
      </p>

      <section>
        <h2>Apa yang dilakukan aplikasi ini</h2>
        <ul>
          <li>Menarik pesanan dari Jubelio, termasuk jadwal tarikan dan tarikan manual oleh admin.</li>
          <li>Merapikan baris penjualan, memecah paket sesuai bobot, dan menandai data yang masih perlu dipetakan.</li>
          <li>Menyediakan antrean tinjauan sebelum ada yang dikirim ke Accurate. Admin yang memutuskan pesanan mana yang disinkronkan.</li>
          <li>Membuat, mengubah, atau menghapus Faktur Penjualan di Accurate sesuai status pesanan dan tanggal tutup buku.</li>
          <li>Membaca HPP barang dari Accurate untuk laporan laba. Nilai HPP tidak ditulis kembali ke Accurate dari aplikasi ini.</li>
          <li>Menyusun laporan toko dan produk: revenue, HPP, biaya platform, marketing, dan profit.</li>
        </ul>
      </section>

      <section>
        <h2>Untuk siapa</h2>
        <p>
          Aplikasi ini untuk admin internal AsiaCommerce yang mengurus penjualan marketplace dan pencatatan ke Accurate Online. Bukan toko untuk pembeli, dan bukan aplikasi yang dibuka oleh pelanggan marketplace.
        </p>
        <p>
          Setiap orang masuk dengan akun yang diberikan admin. Tindakan seperti menghubungkan Accurate, mengubah pengaturan, dan menjalankan sync mengikuti izin peran.
        </p>
      </section>

      <section>
        <h2>Fitur utama</h2>
        <ul>
          <li>Dashboard toko dan produk untuk memantau penjualan pada periode yang dipilih.</li>
          <li>Daftar pesanan dengan status pembayaran, HPP, biaya, dan status sync.</li>
          <li>Master produk, merek, kategori, dan HPP.</li>
          <li>Antrean Sinkron ke Accurate, dengan pratinjau faktur sebelum pengiriman.</li>
          <li>Koneksi Jubelio dan koneksi Accurate yang terpisah. Rahasia aplikasi tidak ditampilkan di halaman.</li>
          <li>Pengguna, peran, dan jejak audit untuk tindakan yang mengubah data.</li>
        </ul>
      </section>

      <section>
        <h2>Integrasi Accurate</h2>
        <p>
          Penjelasan data yang dibaca dan ditulis, izin OAuth, serta cara menghubungkan atau memutuskan database ada di halaman <Link href="/integrasi">Penjelasan Integrasi</Link>.
          Ketentuan pemakaian ada di <Link href="/syarat-ketentuan">Syarat & Ketentuan</Link>.
        </p>
      </section>
    </>
  );
}
