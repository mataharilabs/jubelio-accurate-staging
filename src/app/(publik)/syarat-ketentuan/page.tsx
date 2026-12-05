import type { Metadata } from "next";
import Link from "next/link";
import { PUBLIC_CONTACT_TODO } from "@/components/public-frame";

export const metadata: Metadata = {
  title: "Syarat & Ketentuan · Jubelio → Accurate",
  description: "Syarat pemakaian dan ringkasan kebijakan privasi aplikasi internal Jubelio → Accurate milik AsiaCommerce.",
};

export default function SyaratPage() {
  return (
    <>
      <h1>Syarat & Ketentuan</h1>
      <p className="lede">
        Syarat ini mengatur pemakaian aplikasi internal Jubelio → Accurate yang dioperasikan oleh AsiaCommerce. Aplikasi ini adalah alat kerja untuk admin, untuk menarik pesanan Jubelio dan mencatat Faktur Penjualan di Accurate Online.
      </p>

      <section>
        <h2>Ruang lingkup</h2>
        <p>
          Aplikasi disediakan bagi orang yang diberi akun oleh AsiaCommerce. Orang di luar organisasi tidak menjadi pengguna hanya karena melihat halaman publik ini. Menghubungkan database Accurate berarti admin yang berwenang mengizinkan aplikasi membaca dan menulis data sesuai halaman <Link href="/integrasi">Penjelasan Integrasi</Link>.
        </p>
      </section>

      <section>
        <h2>Akun</h2>
        <ul>
          <li>Akun bersifat pribadi. Sandi tidak dibagikan.</li>
          <li>Izin pada peran membatasi menu dan tindakan. Mengubah koneksi Accurate membutuhkan izin mengelola pengaturan.</li>
          <li>AsiaCommerce dapat menonaktifkan akun yang tidak lagi diperlukan.</li>
        </ul>
      </section>

      <section>
        <h2>Pemakaian</h2>
        <ul>
          <li>Aplikasi dipakai untuk operasional penjualan dan pencatatan akuntansi AsiaCommerce.</li>
          <li>Admin meninjau antrean sebelum sync. Angka yang dikirim ke Accurate adalah angka yang admin setujui pada saat itu.</li>
          <li>Pengguna tidak memakai aplikasi untuk mengakses database Accurate atau akun Jubelio yang tidak menjadi bagian dari kerja ini.</li>
          <li>Pengguna tidak mencoba menembus pembatasan izin, sesi, atau koneksi.</li>
        </ul>
      </section>

      <section>
        <h2>Data integrasi</h2>
        <p>
          Pesanan, nama pembeli, SKU, nilai, HPP, dan faktur diproses agar laporan dan pencatatan akurat. Kredensial Jubelio, client secret Accurate, dan token akses disimpan di server. Token tidak ditampilkan di halaman dan tidak disimpan di peramban.
        </p>
        <p>
          Ketersediaan Jubelio dan Accurate Online berada di luar kendali aplikasi ini. Gangguan pada layanan tersebut dapat menunda tarikan atau sync. Admin memeriksa hasil sync dan jejak yang tersedia di aplikasi.
        </p>
      </section>

      <section>
        <h2>Batasan</h2>
        <p>
          Aplikasi disediakan sebagai alat bantu internal. AsiaCommerce menjaga agar alat ini dipakai sesuai tujuan di atas, tetapi admin tetap bertanggung jawab meninjau pesanan sebelum data dikirim ke Accurate. Ketentuan ini tidak menambah janji di luar fungsi yang memang tersedia di aplikasi.
        </p>
      </section>

      <section>
        <h2>Penghentian</h2>
        <p>
          Akses dapat dihentikan bila akun dinonaktifkan, integrasi diputus dari Koneksi Accurate, atau izin aplikasi dicabut di Accurate Online. Memutus koneksi menghapus token yang tersimpan di server aplikasi.
        </p>
      </section>

      <section>
        <h2>Perubahan syarat</h2>
        <p>
          AsiaCommerce dapat memperbarui syarat ini bila cara kerja aplikasi berubah. Versi yang tampil di halaman ini adalah versi yang berlaku. Pemakaian aplikasi setelah pembaruan berarti admin memakai versi tersebut.
        </p>
      </section>

      <section>
        <h2>Hukum yang berlaku</h2>
        <p>
          Syarat ini diatur oleh hukum Republik Indonesia. Sengketa diupayakan diselesaikan secara musyawarah. Halaman ini tidak mencantumkan alamat kantor atau nomor telepon karena data itu tidak disimpan di aplikasi.
        </p>
      </section>

      <section>
        <h2>Kebijakan Privasi</h2>
        <p>Bagian ini menjelaskan data yang aplikasi proses, secara ringkas.</p>
        <ul>
          <li>Data akun: email admin, peran, dan jejak audit tindakan pengelolaan.</li>
          <li>Data operasional: pesanan marketplace dari Jubelio, termasuk nomor pesanan, toko, channel, SKU, jumlah, nilai, status, nama pembeli, serta kota dan provinsi yang dipakai laporan.</li>
          <li>Data Accurate: pelanggan dan faktur yang dibaca atau ditulis saat sync, serta HPP barang yang dibaca untuk laporan.</li>
          <li>Tujuan: menjalankan penjualan, meninjau laba, dan mencatat faktur. Data tidak dijual.</li>
          <li>Penyimpanan: di sistem yang dipakai AsiaCommerce untuk aplikasi ini, dan di Accurate Online untuk data yang memang dikirim ke sana.</li>
          <li>Akses: terbatas pada admin yang punya izin, dan pada layanan Jubelio serta Accurate yang dihubungkan oleh admin.</li>
          <li>Cookie: cookie sesi httpOnly untuk status masuk, cookie singkat untuk state OAuth, dan cookie singkat untuk ID database bila integrasi dimulai dari Accurate Store.</li>
        </ul>
        <p>
          Pertanyaan tentang data dapat dikirim ke <span className="todo">{PUBLIC_CONTACT_TODO}</span>. Alamat email kontak belum diisi di repositori.
        </p>
      </section>
    </>
  );
}
