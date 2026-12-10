# Full Page Shot

Extension Chrome (Manifest V3) untuk screenshot satu halaman penuh jadi satu file PNG.
Halaman di-scroll otomatis dulu supaya konten lazy-load / animasi ikut ter-render, lalu
semua potongan viewport digabung jadi satu gambar.

## Pasang

1. Buka `chrome://extensions`
2. Aktifkan **Developer mode** (kanan atas)
3. Klik **Load unpacked**, pilih folder ini
4. Pin ikon ekstensinya

Untuk halaman `file://` (HTML lokal), buka detail ekstensi lalu aktifkan
**Allow access to file URLs**.

## Pakai

1. Buka halaman yang mau di-capture
2. Klik ikon ekstensi
3. Klik **Capture Full Page**

Opsi:

| Opsi | Fungsi |
| --- | --- |
| Auto-scroll sebelum capture | Scroll dari atas ke bawah + balik ke atas untuk memicu lazy-load |
| Sembunyikan elemen fixed/sticky | Biar header/navbar nggak muncul berulang di tiap potongan (potongan ke-2 dst) |
| Potong ke lebar konten | Khusus mode kontainer internal: buang area kosong di kiri/kanan konten |
| Auto-download hasil | Langsung simpan ke folder `Download` |

## Modal / dialog

Kalau ada dialog terbuka (modal di atas halaman), yang di-capture adalah isi dialog itu:
header dialog ikut di atas, isi yang scroll dijahit jadi satu, dan baris tombol/footer dialog
(area statis di bawah area scroll) ditempel di paling bawah. Kontainer yang ketutup overlay
(pane halaman di belakang modal) otomatis diabaikan.

Hasil juga tampil sebagai preview, bisa di-download ulang atau dibuka di tab baru.

## Batasan

- Halaman `chrome://`, Chrome Web Store, dan PDF viewer internal tidak bisa di-capture.
- Dua jenis layout didukung: halaman yang scroll di window, dan app-shell (`body{overflow:hidden}`)
  yang scroll di satu kontainer internal. Kontainer dideteksi otomatis; kalau ada modal, isi modal
  yang dipakai.
- Pada app-shell tanpa modal, header/sidebar hanya muncul sekali di potongan pertama. Kalau opsi
  **Potong ke lebar konten** dimatikan, area di samping konten dibiarkan putih.
- Elemen di dalam area scroll yang `position: fixed/sticky` disembunyikan di potongan ke-2 dst
  supaya tidak dobel. Kalau ada yang hilang padahal penting, matikan opsi itu.
- Popup harus tetap terbuka selama proses (jangan klik di luar popup).
- Per potongan ada jeda ±0.6 detik karena limit `captureVisibleTab` (±2 capture/detik).
  Halaman 20 layar ≈ 13 detik.
- Gambar lebih tinggi dari 32.000 px otomatis diperkecil supaya masih bisa dibuat.
- Elemen dengan animasi scroll (AOS, parallax) kadang tampil beda dari aslinya.
- Kalau halaman punya scroll horizontal, hasil hanya mengambil area vertikal.

## Struktur

```
manifest.json   konfigurasi MV3
content.js      helper halaman: metrics, auto-scroll, scroll instan, hide fixed
popup.html/css  UI
popup.js        orkestrasi capture, stitching canvas, download
```
