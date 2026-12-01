"""Smoke test untuk Toko Buku (pengganti backend/test_api2.py).

Menyalakan server dari salinan sementara repo (jadi database asli tidak
ikut berubah), lalu memeriksa endpoint utama. Endpoint admin dipakai
di bagian kelola buku (login admin bawaan: admin@tokobuku.com /
admin123, di-seed otomatis saat database kosong).

Stdlib-only: urllib + subprocess.

Jalankan dari root repo:
    python backend/test_smoke.py

Butuh fastapi + uvicorn ter-install (misal: uv sync atau pip install
fastapi uvicorn). Keluar 0 kalau semua cek lolos, 1 kalau ada yang gagal.
"""

from __future__ import annotations

import json
import os
import shutil
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.request
import uuid
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
BACKEND = ROOT / "backend"
PORT = int(os.environ.get("SMOKE_PORT", "8123"))
BASE = f"http://127.0.0.1:{PORT}"

# Import harga server dari salinan repo yang sama, untuk membandingkan
# harga wishlist yang tersimpan (harus sama dengan hitungan server,
# bukan harga yang dikirim client).
sys.path.insert(0, str(BACKEND))
from utils import generate_price_from_id  # noqa: E402


def http(method, path, body=None, token=None):
    """Satu panggilan HTTP, kembalikan (status, json_atau_teks)."""
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(BASE + path, data=data, method=method)
    req.add_header("Content-Type", "application/json")
    if token:
        req.add_header("Authorization", f"Bearer {token}")
    try:
        with urllib.request.urlopen(req, timeout=10) as resp:
            return resp.status, json.loads(resp.read() or b"{}")
    except urllib.error.HTTPError as e:
        raw = e.read()
        try:
            return e.code, json.loads(raw or b"{}")
        except json.JSONDecodeError:
            return e.code, raw.decode(errors="replace")
    except urllib.error.URLError as e:
        return None, f"tidak bisa terhubung: {e}"


def wait_for_health(proc, timeout=30):
    deadline = time.time() + timeout
    while time.time() < deadline:
        if proc.poll() is not None:
            return False, f"server berhenti sendiri (exit {proc.returncode})"
        status, _ = http("GET", "/health")
        if status == 200:
            return True, ""
        time.sleep(0.5)
    return False, "server tidak menjawab /health dalam 30 detik"


def main():
    # Cek dependensi server dulu, supaya gagalnya jelas.
    try:
        import fastapi  # noqa: F401
        import uvicorn  # noqa: F401
    except ImportError:
        print("SKIP: fastapi/uvicorn belum ter-install. Jalankan: uv sync")
        print("      atau: pip install fastapi uvicorn")
        return 2

    results = []

    def check(name, ok, detail=""):
        results.append((name, ok, detail))
        print(f"[{'OK' if ok else 'GAGAL'}] {name}" + (f" — {detail}" if detail and not ok else ""))

    # Salin repo ke folder sementara supaya database asli tidak berubah.
    tmp = Path(tempfile.mkdtemp(prefix="tokobuku-smoke-"))
    proc = None
    try:
        shutil.copytree(
            ROOT, tmp / "toko-buku",
            ignore=shutil.ignore_patterns(".git", "__pycache__", ".venv", "*.db"),
        )
        workdir = tmp / "toko-buku"
        env = dict(os.environ, PORT=str(PORT))
        proc = subprocess.Popen(
            [sys.executable, "run.py", "--no-browser"],
            cwd=workdir, env=env,
            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
        )

        ok, why = wait_for_health(proc)
        check("server menyala & /health menjawab", ok, why)
        if not ok:
            return 1

        status, body = http("GET", "/health")
        check("/health mengembalikan status healthy",
              status == 200 and body.get("status") == "healthy",
              f"status={status}, body={body}")

        # Akun uji dengan email unik supaya tidak bentrok dengan data lama.
        email = f"smoke-{uuid.uuid4().hex[:8]}@contoh.id"
        status, body = http("POST", "/api/auth/register", {
            "fullName": "Smoke Test", "email": email, "password": "rahasia123",
        })
        check("register akun baru berhasil",
              status == 200 and body.get("success") is True,
              f"status={status}, body={body}")

        status, body = http("POST", "/api/auth/login", {
            "emailOrUsername": email, "password": "rahasia123",
        })
        token = body.get("token") if isinstance(body, dict) else None
        check("login berhasil dan token didapat",
              status == 200 and bool(token),
              f"status={status}, body={body}")
        if not token:
            return 1

        # Katalog metode pembayaran (Gramedia: QRIS, VA).
        status, methods = http("GET", "/api/payment-methods")
        ids = [m.get("id") for m in methods] if isinstance(methods, list) else []
        check("GET /api/payment-methods mengembalikan katalog",
              status == 200 and set(ids) == {
                  "qris", "va_bca", "va_mandiri", "va_bri", "va_bni", "va_permata"},
              f"status={status}, ids={ids}")

        # Metode di luar katalog harus ditolak 400.
        status, body = http("POST", "/api/transactions", {
            "items": [{"id": "OL45804W", "title": "Buku Uji", "authors": ["Penulis Uji"]}],
            "paymentMethod": "tidak-ada",
            "buyer": {"name": "Smoke Test", "email": email},
        }, token=token)
        check("POST /api/transactions metode tidak dikenal ditolak 400",
              status == 400, f"status={status}, body={body}")

        # ID lama "bca" sudah tidak berlaku sejak jadi "va_bca".
        status, body = http("POST", "/api/transactions", {
            "items": [{"id": "OL45804W", "title": "Buku Uji", "authors": ["Penulis Uji"]}],
            "paymentMethod": "bca",
            "buyer": {"name": "Smoke Test", "email": email},
        }, token=token)
        check("POST /api/transactions id lama 'bca' ditolak 400",
              status == 400, f"status={status}, body={body}")

        # Metode yang sudah dihapus (e-wallet) juga harus ditolak 400.
        status, body = http("POST", "/api/transactions", {
            "items": [{"id": "OL45804W", "title": "Buku Uji", "authors": ["Penulis Uji"]}],
            "paymentMethod": "gopay",
            "buyer": {"name": "Smoke Test", "email": email},
        }, token=token)
        check("POST /api/transactions metode e-wallet yang dihapus ditolak 400",
              status == 400, f"status={status}, body={body}")

        # Transaksi QRIS berhasil dan menyimpan metodenya.
        status, body = http("POST", "/api/transactions", {
            "items": [{"id": "OL45804W", "title": "Buku Uji", "authors": ["Penulis Uji"]}],
            "paymentMethod": "qris",
            "buyer": {"name": "Smoke Test", "email": email},
        }, token=token)
        check("POST /api/transactions dengan QRIS berhasil",
              status == 200 and body.get("paymentMethod") == "qris",
              f"status={status}, body={body}")

        # Rating: buku baru belum punya penilaian.
        status, body = http("GET", "/api/books/OL45804W/ratings", token=token)
        check("GET rating buku baru: 0 penilaian",
              status == 200 and body.get("count") == 0 and body.get("average") == 0
              and body.get("ratings") == [] and body.get("myRating") is None,
              f"status={status}, body={body}")

        # Rating buku yang belum dibeli harus ditolak 403.
        status, body = http("POST", "/api/books/OL99999W/ratings",
                            {"rating": 5, "comment": "Bagus"}, token=token)
        check("POST rating buku yang belum dibeli ditolak 403",
              status == 403, f"status={status}, body={body}")

        # Rating di luar 1-5 harus ditolak 400.
        for nilai in (0, 6, "lima"):
            status, body = http("POST", "/api/books/OL45804W/ratings",
                                {"rating": nilai}, token=token)
            check(f"POST rating {nilai!r} ditolak 400",
                  status == 400, f"status={status}, body={body}")

        # Rating tanpa login harus ditolak 401.
        status, body = http("POST", "/api/books/OL45804W/ratings", {"rating": 5})
        check("POST rating tanpa token ditolak 401",
              status == 401, f"status={status}, body={body}")

        # Komentar lebih dari 1000 karakter ditolak 400.
        status, body = http("POST", "/api/books/OL45804W/ratings",
                            {"rating": 5, "comment": "x" * 1001}, token=token)
        check("POST rating komentar >1000 karakter ditolak 400",
              status == 400, f"status={status}, body={body}")

        # Rating 5 dari pembeli berhasil, rata-rata 5.0, jumlah 1.
        status, body = http("POST", "/api/books/OL45804W/ratings",
                            {"rating": 5, "comment": "Bukunya bagus!"}, token=token)
        check("POST rating 5 oleh pembeli berhasil",
              status == 200 and body.get("average") == 5.0 and body.get("count") == 1,
              f"status={status}, body={body}")

        # Kirim lagi = ubah rating, bukan dobel: rata-rata 4.0, jumlah tetap 1.
        status, body = http("POST", "/api/books/OL45804W/ratings",
                            {"rating": 4, "comment": "Setelah dibaca ulang, 4 saja."},
                            token=token)
        check("POST rating kedua mengubah rating lama",
              status == 200 and body.get("average") == 4.0 and body.get("count") == 1,
              f"status={status}, body={body}")

        # User kedua membeli buku yang sama lalu memberi rating 2:
        # rata-rata (4+2)/2 = 3.0, jumlah 2, sebaran 4:1 dan 2:1.
        email2 = f"smoke-{uuid.uuid4().hex[:8]}@contoh.id"
        status, body = http("POST", "/api/auth/register", {
            "fullName": "Smoke Kedua", "email": email2, "password": "rahasia123",
        })
        check("register akun kedua berhasil",
              status == 200 and body.get("success") is True,
              f"status={status}, body={body}")
        status, body = http("POST", "/api/auth/login", {
            "emailOrUsername": email2, "password": "rahasia123",
        })
        token2 = body.get("token") if isinstance(body, dict) else None
        check("login akun kedua berhasil",
              status == 200 and bool(token2), f"status={status}, body={body}")
        if token2:
            status, body = http("POST", "/api/transactions", {
                "items": [{"id": "OL45804W", "title": "Buku Uji", "authors": ["Penulis Uji"]}],
                "paymentMethod": "qris",
                "buyer": {"name": "Smoke Kedua", "email": email2},
            }, token=token2)
            check("akun kedua membeli buku yang sama",
                  status == 200, f"status={status}, body={body}")
            status, body = http("POST", "/api/books/OL45804W/ratings",
                                {"rating": 2}, token=token2)
            check("akun kedua memberi rating 2",
                  status == 200 and body.get("average") == 3.0
                  and body.get("count") == 2,
                  f"status={status}, body={body}")

        status, body = http("GET", "/api/books/OL45804W/ratings", token=token)
        check("GET rating: rata-rata 3.0, sebaran 4:1 dan 2:1, myRating 4",
              status == 200 and body.get("average") == 3.0 and body.get("count") == 2
              and body.get("distribution") == {"1": 0, "2": 1, "3": 0, "4": 1, "5": 0}
              and (body.get("myRating") or {}).get("rating") == 4
              and len(body.get("ratings") or []) == 2,
              f"status={status}, body={body}")

        # Hapus rating sendiri: jumlah 1, rata-rata tinggal 2.0.
        status, body = http("DELETE", "/api/books/OL45804W/ratings", token=token)
        check("DELETE rating sendiri berhasil",
              status == 200 and body.get("count") == 1 and body.get("average") == 2.0,
              f"status={status}, body={body}")
        status, body = http("DELETE", "/api/books/OL45804W/ratings", token=token)
        check("DELETE rating yang sudah tidak ada ditolak 404",
              status == 404, f"status={status}, body={body}")

        # Endpoint batch untuk kartu katalog/keranjang/wishlist.
        status, body = http(
            "GET", "/api/books/ratings/averages?ids=OL45804W,OL99999W", token=token)
        ratings = body.get("ratings") if isinstance(body, dict) else None
        check("GET averages batch: buku berating + buku tanpa rating",
              status == 200 and ratings is not None
              and ratings.get("OL45804W") == {"average": 2.0, "count": 1}
              and ratings.get("OL99999W") == {"average": 0, "count": 0},
              f"status={status}, body={body}")
        status, body = http("GET", "/api/books/ratings/averages", token=token)
        check("GET averages tanpa ids mengembalikan map kosong",
              status == 200 and body.get("ratings") == {},
              f"status={status}, body={body}")

        # Wishlist tanpa id harus ditolak 400.
        status, body = http("POST", "/api/wishlist",
                            {"title": "Tanpa ID"}, token=token)
        check("POST /api/wishlist tanpa id ditolak 400",
              status == 400, f"status={status}, body={body}")

        # Harga dari client harus diabaikan; server yang menghitung.
        book_id = "OL45804W"
        harga_client = 999999999
        status, body = http("POST", "/api/wishlist", {
            "id": book_id, "title": "Buku Uji", "authors": ["Penulis Uji"],
            "price": harga_client, "thumbnail": "", "category": "Fiksi",
        }, token=token)
        check("POST /api/wishlist dengan id berhasil",
              status == 200 and body.get("success") is True,
              f"status={status}, body={body}")

        status, items = http("GET", "/api/wishlist", token=token)
        harga_server = generate_price_from_id(book_id)
        tersimpan = None
        if isinstance(items, list):
            for item in items:
                if item.get("id") == book_id:
                    tersimpan = item.get("price")
        check("harga wishlist dihitung server, bukan dari client",
              tersimpan == harga_server and tersimpan != harga_client,
              f"harga tersimpan={tersimpan}, harga server={harga_server}, "
              f"harga client={harga_client}")

        # Duplikat harus ditolak dengan pesan, bukan dobel tersimpan.
        status, body = http("POST", "/api/wishlist", {
            "id": book_id, "title": "Buku Uji",
        }, token=token)
        check("wishlist duplikat ditolak",
              status == 200 and body.get("success") is False,
              f"status={status}, body={body}")

        # --- Kelola buku (admin) ---
        # Login sebagai admin (di-seed otomatis saat database kosong).
        status, body = http("POST", "/api/auth/login", {
            "emailOrUsername": "admin@tokobuku.com", "password": "admin123",
        })
        token_admin = body.get("token") if isinstance(body, dict) else None
        check("login admin berhasil",
              status == 200 and bool(token_admin),
              f"status={status}, body={body}")
        if token_admin:
            # Tanpa token -> 401; user biasa -> 403.
            status, body = http("POST", "/api/admin/books", {
                "is_local": True, "title": "Buku Lokal Uji", "price": 15000,
            })
            check("POST /api/admin/books tanpa token ditolak 401",
                  status == 401, f"status={status}, body={body}")
            status, body = http("POST", "/api/admin/books", {
                "is_local": True, "title": "Buku Lokal Uji", "price": 15000,
            }, token=token)
            check("POST /api/admin/books user biasa ditolak 403",
                  status == 403, f"status={status}, body={body}")

            # Buku lokal tanpa judul -> 400; tanpa harga -> 400.
            status, body = http("POST", "/api/admin/books", {
                "is_local": True, "price": 15000,
            }, token=token_admin)
            check("POST buku lokal tanpa judul ditolak 400",
                  status == 400, f"status={status}, body={body}")
            status, body = http("POST", "/api/admin/books", {
                "is_local": True, "title": "Buku Lokal Uji",
            }, token=token_admin)
            check("POST buku lokal tanpa harga ditolak 400",
                  status == 400, f"status={status}, body={body}")

            # Buku lokal valid -> tersimpan, id diawali "local-".
            status, body = http("POST", "/api/admin/books", {
                "is_local": True, "title": "Buku Lokal Uji", "authors": ["Penulis Uji"],
                "category": "Fiction", "price": 15000, "description": "Buku uji admin.",
            }, token=token_admin)
            local_book = body.get("book") if isinstance(body, dict) else None
            local_id = local_book.get("book_id") if isinstance(local_book, dict) else None
            check("POST buku lokal berhasil",
                  status == 200 and bool(local_id) and local_id.startswith("local-")
                  and local_book.get("price") == 15000
                  and local_book.get("category") == "Fiction",
                  f"status={status}, body={body}")

            # Endpoint publik memuat buku lokal itu.
            status, body = http("GET", "/api/books/managed")
            local_ids = [b.get("id") for b in body.get("local", [])] if isinstance(body, dict) else []
            check("GET /api/books/managed memuat buku lokal",
                  status == 200 and local_id in local_ids,
                  f"status={status}, body={body}")

            # Ubah harga buku lokal (15000 -> 12000); kategori harus
            # tetap "Fiction", bukan tertimpa default.
            status, body = http("PUT", f"/api/admin/books/{local_id}", {
                "price": 12000,
            }, token=token_admin)
            check("PUT buku lokal mengubah harga tanpa menimpa kategori",
                  status == 200 and (body.get("book") or {}).get("price") == 12000
                  and (body.get("book") or {}).get("category") == "Fiction",
                  f"status={status}, body={body}")

            # Override buku Open Library: ubah harga OL45804W.
            status, body = http("POST", "/api/admin/books", {
                "book_id": "OL45804W", "price": 12345,
            }, token=token_admin)
            check("POST override harga buku OL berhasil",
                  status == 200 and (body.get("book") or {}).get("price") == 12345,
                  f"status={status}, body={body}")

            # Override yang sama lagi -> 409 (pakai PUT untuk mengubah).
            status, body = http("POST", "/api/admin/books", {
                "book_id": "OL45804W", "price": 9999,
            }, token=token_admin)
            check("POST override yang sudah ada ditolak 409",
                  status == 409, f"status={status}, body={body}")

            # Endpoint publik memuat override itu.
            status, body = http("GET", "/api/books/managed")
            ov = body.get("overrides", {}).get("OL45804W") if isinstance(body, dict) else None
            check("GET /api/books/managed memuat override harga",
                  status == 200 and ov is not None and ov.get("price") == 12345,
                  f"status={status}, body={body}")

            # Sembunyikan buku OL lain, lalu cek daftar hidden.
            status, body = http("POST", "/api/admin/books", {
                "book_id": "OL99999W", "is_hidden": True,
            }, token=token_admin)
            check("POST sembunyikan buku OL berhasil",
                  status == 200 and (body.get("book") or {}).get("is_hidden") is True,
                  f"status={status}, body={body}")
            status, body = http("GET", "/api/books/managed")
            check("GET /api/books/managed memuat daftar hidden",
                  status == 200 and "OL99999W" in (body.get("hidden") or []),
                  f"status={status}, body={body}")

            # Tampilkan lagi buku yang disembunyikan -> barisnya hilang
            # (tidak ada override lain), jadi tidak ada di daftar lagi.
            status, body = http("PUT", "/api/admin/books/OL99999W", {
                "is_hidden": False,
            }, token=token_admin)
            check("PUT tampilkan lagi buku yang disembunyikan menghapus barisnya",
                  status == 200 and body.get("deleted") is True,
                  f"status={status}, body={body}")
            status, body = http("GET", "/api/books/managed")
            check("buku yang ditampilkan lagi hilang dari daftar hidden",
                  status == 200 and "OL99999W" not in (body.get("hidden") or []),
                  f"status={status}, body={body}")

            # Harga tidak valid ditolak 400.
            status, body = http("POST", "/api/admin/books", {
                "book_id": "OL77777W", "price": -100,
            }, token=token_admin)
            check("POST override harga negatif ditolak 400",
                  status == 400, f"status={status}, body={body}")

            # Hapus override OL45804W dan buku lokal.
            status, body = http("DELETE", "/api/admin/books/OL45804W", token=token_admin)
            check("DELETE override buku OL berhasil",
                  status == 200, f"status={status}, body={body}")
            status, body = http("DELETE", f"/api/admin/books/{local_id}", token=token_admin)
            check("DELETE buku lokal berhasil",
                  status == 200, f"status={status}, body={body}")
            status, body = http("DELETE", "/api/admin/books/OL45804W", token=token_admin)
            check("DELETE buku yang sudah tidak ada ditolak 404",
                  status == 404, f"status={status}, body={body}")
            status, body = http("GET", "/api/books/managed")
            check("endpoint publik kosong sesudah semua dihapus",
                  status == 200 and body.get("overrides") == {}
                  and body.get("hidden") == [] and body.get("local") == [],
                  f"status={status}, body={body}")
    finally:
        if proc is not None:
            proc.terminate()
            try:
                proc.wait(timeout=5)
            except subprocess.TimeoutExpired:
                proc.kill()
        shutil.rmtree(tmp, ignore_errors=True)

    gagal = [r for r in results if not r[1]]
    print(f"\n{len(results) - len(gagal)}/{len(results)} cek lolos.")
    if gagal:
        print("Yang gagal:")
        for name, _, detail in gagal:
            print(f"  - {name} {detail}")
        return 1
    print("Smoke test lolos.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
