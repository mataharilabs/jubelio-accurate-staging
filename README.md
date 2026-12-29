# E-Commerce Dashboard AsiaCommerce

Admin penjualan internal: impor ekspor Jubelio, rapikan ke 17 kolom yang sudah disetujui, tinjau di dashboard, lalu kirim sales invoice ke Accurate Online.

## Menjalankan

```bash
cp .env.example .env.local
npm install
npm test
npm run dev
```

Selama `SUPABASE_URL`, `SUPABASE_ANON_KEY`, dan `SUPABASE_SERVICE_ROLE_KEY` kosong, login memakai `DEMO_ADMIN_EMAIL` / `DEMO_ADMIN_PASSWORD` dan data tersimpan di `data/store-v2.json`. Pertama kali dibuka, mapping dan empat berkas rapi 26–29 Oktober 2026 dimuat.

## Migrasi Supabase

Jalankan berurutan di SQL Editor proyek `uqzzmrugbuxeivawqfld`. Jangan menganggap migrasi sudah terpasang.

1. `supabase/migrations/0001_init.sql` — token Accurate, pengaturan, tabel lama.
2. `supabase/migrations/0002_ecommerce.sql` — pesanan berversi, mapping, antrian sync, view `v_sales_current`, RPC `dashboard_report` dan `dashboard_options`.

`0002` menambahkan `order_lines.unit_cogs` dan tabel `sku_costs` (masih kosong) supaya laba kotor bisa ditambah nanti: revenue − unit COGS × qty.

## Variabel lingkungan

| Variabel | Fungsi |
| --- | --- |
| `NEXT_PUBLIC_APP_URL` | URL publik. Cookie dan redirect OAuth. |
| `AUTH_SECRET` | Menandatangani cookie sesi. |
| `DEMO_ADMIN_EMAIL` / `DEMO_ADMIN_PASSWORD` | Login saat Supabase kosong. |
| `SUPABASE_URL` | URL proyek. Alias: `NEXT_PUBLIC_SUPABASE_URL`. |
| `SUPABASE_ANON_KEY` | Login email. Alias: `NEXT_PUBLIC_SUPABASE_ANON_KEY`. |
| `SUPABASE_SERVICE_ROLE_KEY` | Akses server. Jangan diberi prefiks `NEXT_PUBLIC_`. |
| `ACCURATE_CLIENT_ID` / `ACCURATE_CLIENT_SECRET` | OAuth Accurate. Kosong = status belum terhubung. |
| `ACCURATE_REDIRECT_URI` | Opsional. Bawaan `{NEXT_PUBLIC_APP_URL}/api/accurate/callback`. |
| `ACCURATE_DATABASE_ID` | Opsional. Bisa diisi di Koneksi Accurate. |

## Pembersihan

`src/lib/cleanup/rapikan.ts` memport `scripts/rapikan.py`. Tes:

```bash
npm test
```

`src/lib/cleanup/rapikan.test.ts` membandingkan hasil pada `samples/laporan-penjualan-2026-10-27-30-raw.xlsx` untuk 2026-10-28 dan 2026-10-29 dengan `samples/rapi-penjualan-2026-10-28.xlsx` dan `samples/rapi-penjualan-2026-10-29.xlsx`.

Nilai channel, toko, provinsi, kota, atau bobot yang belum ada di tabel mapping ditandai untuk review. Tidak ada tebakan diam-diam. Kota kosong menjadi "Tanpa nama kota". Jubelio-POS memakai kota dari lokasi: Lintas Sby → Surabaya, Lintas Jkt → Jakarta.

Impor Excel yang sudah rapi (17 kolom) lewat Sync ke Accurate, selain unggah mentah.

## Fase 1

Migrasi tambahan, setelah `0002_ecommerce.sql`:

3. `supabase/migrations/0003_phase1.sql` — peran, pengguna aplikasi, audit, notifikasi, job tarikan Jubelio. Tidak membuat user auth dan tidak menyentuh `batches` / `sales_lines`.
4. `supabase/migrations/0004_jubelio_job_lease.sql` — status `queued`, kolom sewa `lease_token` / `lease_until`, fungsi `claim_jubelio_job`, dan satu job `running` pada satu waktu. Wajib sebelum cron harian berikutnya. Tidak mengubah `batches` / `sales_lines`.
5. `supabase/migrations/0005_products.sql` — kategori, brand, produk, snapshot HPP per bulan (`sku`, `period_month`, `source`; manual mengalahkan Accurate di bulan yang sama), sync HPP, RPC `orders_page`, `product_report`, dan `effective_product_cost`. Mengisi produk dari SKU yang sudah terjual. Tidak menghapus `sku_costs` dan tidak menyentuh `batches` / `sales_lines`. Izin baru: `products.view`, `products.manage`, `hpp.sync` (Super Admin dan peran Admin). Env baru: `ACCURATE_API_TOKEN`, `ACCURATE_SIGNATURE_KEY`. Sync HPP bukan cron sendiri. Setelah tarikan harian selesai dan tidak ada job Jubelio yang berjalan, `pg_cron` melanjutkan HPP tanpa fetch ke deployment sendiri. `transDate` Accurate adalah tanggal 1 bulan itu.
6. `supabase/migrations/0006_jubelio_continue_cron.sql` — `pg_cron` tiap 5 menit memanggil `GET /api/cron/jubelio/continue`. Tidak mengubah data pesanan. Aktifkan dulu ekstensi `pg_cron` dan `pg_net`. Secret tidak ada di file ini. Setelah migrasi, masukkan sendiri (jangan dicetak):

```sql
select vault.create_secret('<<CRON_SECRET dari Vercel>>', 'cron_secret', 'Jubelio continue cron');
```

7. `supabase/migrations/0007_product_names.sql` — kolom `products.name_source` dan tabel `product_name_runs`. Nama produk baru diambil dari master item Jubelio. Daftar item Jubelio memakai `page`, `pageSize`, dan `q`, dan menyimpan SKU di `variants`. Setelah satu run selesai, cron tidak mengulang SKU `name_source = line` yang sudah dicoba, kecuali ada SKU baru atau tombol/manual. Tiga run berturut-turut yang hanya berisi error HTTP menghentikan cron sampai dipicu manual atau deploy berikutnya. `Waktu langkah habis` tidak dihitung sebagai error. Jalan otomatis lewat `GET /api/cron/jubelio/continue` saat tidak ada job Jubelio dan HPP sedang diam, atau lewat `POST /api/products/names` (izin `products.manage`, atau `Authorization: Bearer $CRON_SECRET`). Tidak menyentuh `product_costs`, `batches`, atau `sales_lines`.
8. `supabase/migrations/0008_phase3.sql` — tanggal mapping, HPP `updated_at`, `synced_at`, status data pesanan, kasus retur, tautan pesanan `-R`, dan `sync_log`. Tidak menghapus data dan tidak menyentuh `batches` / `sales_lines`. Pengiriman jual/retur ke Accurate tetap mati sampai `ACCURATE_SALES_PUSH=enabled`.
9. `supabase/migrations/0009_order_filters.sql` — filter channel, toko, dan antrean sync pada `orders_page`.
10. `supabase/migrations/0010_manual_master.sql` — sumber pesanan `manual`, kolom kode brand dan keterangan kategori, serta izin `orders.edit` untuk peran Admin. Jalankan manual di SQL Editor setelah 0009. Jangan lewat aplikasi dan jangan memanggil `/api/seed`. Tidak menyentuh `batches` / `sales_lines`. Sebelum file ini dijalankan, simpan pesanan manual di Supabase ditolak oleh check constraint.
11. `supabase/migrations/0019_orders_master.sql` — daftar pesanan tetap satu baris per SKU, dengan Profit Produk, Profit Pesanan, status pembayaran (termasuk Lunas ada selisih), filter provinsi/kota/merek, dan urutan di server. Juga `order_detail` untuk tampilan Lihat, plus `places` dan `brands` pada `dashboard_options`. Jalankan manual di SQL Editor setelah 0018. Jangan lewat aplikasi dan jangan memanggil `/api/seed`. Tidak menyentuh `batches` / `sales_lines`. Sebelum file ini dijalankan, filter baru dan kolom pembayaran di Supabase belum aktif.
12. `supabase/migrations/0045_sku_sync_map.sql` — mapping SKU Web/Jubelio ke Accurate (unit, Group, sumber HPP, rasio HPP). Isi awal: MRI001002L (Box, rasio 3) dan 11 SKU warna Bagus (Group, HPP dari SKU induk). Soft-delete saja. Fungsi `effective_product_cost` mengabaikan HPP Accurate 0; HPP manual 0 tetap dipakai. Jalankan manual di SQL Editor setelah 0044. Jangan lewat aplikasi, jangan dari CI, dan jangan memanggil `/api/seed`. Tidak menyentuh `batches` / `sales_lines`.
13. `supabase/migrations/0046_sku_sync_map_bagus_unit.sql` — 11 SKU Group Bagus memakai unit dasar Accurate (`accurate_unit_name` kosong), jadi faktur tidak mengirim `itemUnitName`. Hanya baris yang masih bernilai seed lama `Pcs` yang diubah. MRI001002L tetap `Box`. Seed aplikasi juga memakai unit kosong untuk SKU Bagus. Jalankan manual di SQL Editor setelah 0045. Jangan lewat aplikasi, jangan dari CI, dan jangan memanggil `/api/seed`. Tidak menyentuh `batches` / `sales_lines`.
14. `supabase/migrations/0047_settlement_indexes.sql` — indeks pendukung halaman Settlement. `CREATE INDEX CONCURRENTLY` harus dijalankan satu per satu di luar transaksi. Jalankan manual setelah 0046, sebelum 0048. Jangan lewat aplikasi dan jangan dari CI.
15. `supabase/migrations/0048_settlement_performance.sql` — menulis ulang `settlement_summary`, `settlements_page`, dan `fee_report` tanpa mengubah nama, parameter, bentuk hasil, atau grant. Menambah `settlement_options()` untuk filter Settlement. Terapkan setelah 0047, lalu deploy kode. Jangan menaikkan `statement_timeout`.

Peran `Super Admin` ikut terisi. Untuk mengangkat login yang sudah ada (ganti emailnya):

```sql
insert into public.app_users (email, role_id, active)
select 'admin@example.com', id, true from public.roles where name = 'Super Admin'
on conflict (email) do update set role_id = excluded.role_id, active = true, updated_at = now();
```

Atau set `BOOTSTRAP_SUPER_ADMIN_EMAIL` ke email itu. Saat orang itu masuk, aplikasi memasangkannya ke Super Admin. Mode demo lokal, bila belum ada pengguna, akun demo diperlakukan sebagai Super Admin.

| Variabel | Fungsi |
| --- | --- |
| `JUBELIO_EMAIL` / `JUBELIO_PASSWORD` | Login API Jubelio. Tidak dicatat di log. |
| `CRON_SECRET` | Vercel mengirim `Authorization: Bearer` ini ke cron. |
| `BOOTSTRAP_SUPER_ADMIN_EMAIL` | Opsional. Mengangkat email yang sudah bisa masuk. |

Jadwal cron (UTC, karena Vercel Cron memakai UTC; WIB = UTC+7):

| Jadwal | WIB | UTC |
| --- | --- | --- |
| Harian, tarik ulang H-1 s/d H-3 | 16:00 | `0 9 * * *` |
| Mingguan, Minggu, tarik ulang H-4 s/d H-28 | 23:59 | `59 16 * * 0` |
| Lanjutkan job yang masih terbuka | tiap 5 menit | `pg_cron`, bukan Vercel |

Dua cron Vercel saja yang membuka jendela tanggal baru. `pg_cron` hanya melanjutkan job `running` (termasuk yang tidak tersimpan selama 10 menit) atau menaikkan job `queued` bila tidak ada yang berjalan. Kalau tidak ada job terbuka, hit itu langsung selesai. Daftar pesanan disaring `transaction_date`. Harian dan mingguan bersama-sama menutup H-1 s/d H-28.

Tombol **Tarik dari Jubelio** di halaman Sync menjalankan rentang yang dipilih lewat pipeline impor (`source = api`). Satu langkah bekerja 150 detik dan berhenti 20 detik sebelum habis. Aplikasi tidak memanggil dirinya sendiri: `fetch` ke deployment yang sama ditolak Vercel dengan HTTP 508. Langkah berikutnya datang dari `pg_cron`. Sewa di `jubelio_jobs` menolak dua langkah sekaligus. Jendela mingguan yang datang saat harian masih jalan masuk antrean, bukan ditimpa. Job yang masih `running` setelah 36 jam ditutup agar jadwal berikutnya tidak tertahan. Batch tanpa versi baru tidak menulis baris `imports`. Satu pesanan tetap punya satu versi berjalan.

Undangan dan lupa password memakai Supabase Auth. Redirect yang didaftarkan harus mencakup `{asal}/masuk` (asal dari host permintaan, atau `NEXT_PUBLIC_APP_URL`), misalnya `https://jubelio-accurate-staging.vercel.app/masuk` dan nanti `https://ecommerce.asiacommerce.net/masuk`. Tautan itu dibuka di `/masuk` lalu diteruskan ke `/atur-sandi`.
