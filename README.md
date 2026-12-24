# Gaboto

Aplikasi Overwolf untuk Valorant. Musik diam saat ronde berjalan dan kembali saat kamu mati atau di fase belanja. Momen bagus tersimpan jadi klip. Tanpa iklan dan tanpa fitur berbayar.

## Pasang

1. Unduh repo ini (Code > Download ZIP), lalu ekstrak ke folder tetap, misalnya `C:\Gaboto`.
2. Buka Overwolf dan login dengan akun yang sudah disetujui sebagai developer.
3. Buka Settings > About > Development options, lalu klik Load unpacked extension.
4. Pilih folder `app` (folder yang berisi `manifest.json`).
5. Jalankan Gaboto dari dock Overwolf. Setelah itu aplikasi menyala sendiri setiap Valorant dibuka.

Kalau versi lama bernama Auto Mute Music masih terpasang, hapus dulu dari daftar Development options. Dua versi yang jalan bersamaan akan berebut mengatur musik.

Kalau muncul "Unauthorized App", berarti kamu belum login di Overwolf dengan akun developer.

Coba dulu di Range: tekan F8 untuk menyimpan klip.

## Tombol

| Tombol | Fungsi |
| --- | --- |
| F8 | Simpan klip |
| F7 | Screenshot |
| Alt+M | Nyalakan atau matikan auto mute |
| Alt+N | Tunda auto mute |
| Alt+J | Buka atau tutup Gaboto, juga di dalam game |

Semua bisa diganti di halaman Settings.

## Yang perlu diketahui

- Browser diatur satu aplikasi penuh. Kalau YouTube di Chrome didiamkan, semua tab Chrome ikut diam.
- Merekam selalu memakai sedikit tenaga kartu grafis. Halaman Recorder punya tes untuk mengukur dampaknya di PC-mu, dan perekam bisa dimatikan.
- Buffer Overwolf menyimpan paling lama 40 detik ke belakang. Kalau pertarungan satu ronde lebih lama dari itu, bagian-bagiannya disambung jadi satu klip setelah kamu selesai bertarung.
- Overwolf membatasi rekaman sampai 120 FPS.
- Kalau PC menolak setelan perekam, Gaboto mencoba setelan yang lebih sederhana sendiri. Tombol Copy report di halaman Recorder menyalin penyebabnya.
- Klip merekam suara game saja (perlu Windows 10 versi 2004 ke atas). Musikmu tidak ikut terekam.

## Untuk pengembangan

| Folder | Isi |
| --- | --- |
| `app/` | Aplikasi yang dimuat Overwolf. Tidak perlu di-build. |
| `app/js/` | Logika: fase game, volume, klip, perekam |
| `plugin/src/` | Plugin C# yang mengatur volume per aplikasi di Windows |

```
npm test                                                    # logika aplikasi
node tests/ui/run.mjs                                       # tampilan (perlu Playwright)
dotnet run --project plugin/tests                           # logika fade volume
dotnet run --project plugin/smoke                           # plugin di Windows sungguhan
dotnet build -c Release plugin/src -o build                 # lalu salin DLL ke app/plugins
```
