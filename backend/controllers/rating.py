"""Rating dan ulasan buku (bintang 1-5 + komentar opsional).

Hanya pembeli buku yang bisa memberi rating — dicek lewat riwayat
transaksi, sama seperti endpoint check di transaction.py. Satu user
satu rating per buku; mengirim lagi berarti mengubah rating lama.
"""
from fastapi import APIRouter, HTTPException, Header
from typing import Optional
import sqlite3
import json
from models import DB_NAME, get_user_from_token
from utils import get_timestamp

router = APIRouter()

MAX_COMMENT_LENGTH = 1000


def _user_has_purchased(user_id: str, book_id: str) -> bool:
    """Cek apakah user pernah membeli buku ini (scan items transaksi)."""
    conn = sqlite3.connect(DB_NAME)
    cursor = conn.cursor()
    cursor.execute(
        "SELECT items FROM transactions WHERE user_id = ?",
        (user_id,)
    )
    rows = cursor.fetchall()
    conn.close()

    for row in rows:
        try:
            items = json.loads(row[0]) or []
        except (TypeError, ValueError):
            items = []
        for item in items:
            if str(item.get("id") or "").strip() == str(book_id).strip():
                return True
    return False


def _summary(cursor, book_id: str) -> dict:
    """Rata-rata, jumlah, dan sebaran bintang 1-5 untuk satu buku."""
    cursor.execute(
        "SELECT COUNT(*), AVG(rating) FROM ratings WHERE book_id = ?",
        (book_id,)
    )
    count, average = cursor.fetchone()
    cursor.execute(
        "SELECT rating, COUNT(*) FROM ratings WHERE book_id = ? GROUP BY rating",
        (book_id,)
    )
    distribution = {str(star): 0 for star in range(1, 6)}
    for star, n in cursor.fetchall():
        distribution[str(star)] = n
    return {
        "count": count,
        "average": round(average, 1) if average is not None else 0,
        "distribution": distribution,
    }


def _validate_rating(value) -> int:
    """Rating harus bilangan bulat 1-5 (float bernilai bulat diterima)."""
    if isinstance(value, bool):
        raise HTTPException(status_code=400, detail="Rating harus angka 1 sampai 5.")
    if isinstance(value, float) and value.is_integer():
        value = int(value)
    if not isinstance(value, int) or value < 1 or value > 5:
        raise HTTPException(status_code=400, detail="Rating harus angka 1 sampai 5.")
    return value


@router.get("/api/books/ratings/averages")
async def get_ratings_averages(ids: str = ""):
    """Rata-rata + jumlah rating untuk banyak buku sekaligus.

    Dipakai kartu katalog, keranjang, dan wishlist supaya cukup satu
    request untuk semua buku yang tampil. Buku tanpa rating ikut
    dikembalikan dengan average 0 dan count 0. Maks 100 id.
    """
    book_ids = []
    for raw in (ids or "").split(","):
        book_id = raw.strip()
        if book_id and book_id not in book_ids:
            book_ids.append(book_id)
    book_ids = book_ids[:100]

    result = {
        book_id: {"average": 0, "count": 0} for book_id in book_ids
    }
    if not book_ids:
        return {"ratings": result}

    conn = sqlite3.connect(DB_NAME)
    cursor = conn.cursor()
    placeholders = ",".join("?" for _ in book_ids)
    cursor.execute(
        f"SELECT book_id, COUNT(*), AVG(rating) FROM ratings "
        f"WHERE book_id IN ({placeholders}) GROUP BY book_id",
        book_ids,
    )
    for book_id, count, average in cursor.fetchall():
        result[book_id] = {
            "average": round(average, 1) if average is not None else 0,
            "count": count,
        }
    conn.close()

    return {"ratings": result}


@router.get("/api/books/{book_id}/ratings")
async def get_book_ratings(book_id: str, authorization: Optional[str] = Header(None)):
    """Daftar rating + rata-rata + sebaran untuk satu buku (publik).

    Kalau ada token, ikut mengembalikan rating milik user itu sendiri
    (myRating) supaya form bisa terisi nilai lamanya.
    """
    user = get_user_from_token(authorization)

    conn = sqlite3.connect(DB_NAME)
    cursor = conn.cursor()
    cursor.execute(
        "SELECT r.rating, r.comment, r.createdAt, u.fullName "
        "FROM ratings r JOIN users u ON u.id = r.user_id "
        "WHERE r.book_id = ? ORDER BY r.createdAt DESC",
        (book_id,)
    )
    ratings = [
        {
            "userName": row[3],
            "rating": row[0],
            "comment": row[1],
            "createdAt": row[2],
        }
        for row in cursor.fetchall()
    ]
    summary = _summary(cursor, book_id)

    my_rating = None
    if user:
        cursor.execute(
            "SELECT rating, comment FROM ratings WHERE book_id = ? AND user_id = ?",
            (book_id, user["id"])
        )
        row = cursor.fetchone()
        if row:
            my_rating = {"rating": row[0], "comment": row[1]}

    conn.close()
    return {
        "bookId": book_id,
        **summary,
        "myRating": my_rating,
        "ratings": ratings,
    }


@router.post("/api/books/{book_id}/ratings")
async def submit_rating(book_id: str, data: dict, authorization: Optional[str] = Header(None)):
    """Simpan atau ubah rating user untuk satu buku. [Auth]

    Hanya pembeli buku yang bisa memberi rating.
    """
    user = get_user_from_token(authorization)
    if not user:
        raise HTTPException(status_code=401, detail="Unauthorized")

    rating = _validate_rating(data.get("rating"))

    comment = data.get("comment")
    comment = str(comment).strip() if comment is not None else ""
    if len(comment) > MAX_COMMENT_LENGTH:
        raise HTTPException(
            status_code=400,
            detail=f"Komentar terlalu panjang (maks {MAX_COMMENT_LENGTH} karakter).",
        )

    if not _user_has_purchased(user["id"], book_id):
        raise HTTPException(
            status_code=403,
            detail="Hanya pembeli buku ini yang bisa memberi rating.",
        )

    now = get_timestamp()
    conn = sqlite3.connect(DB_NAME)
    cursor = conn.cursor()
    cursor.execute(
        "INSERT INTO ratings (book_id, user_id, rating, comment, createdAt, updatedAt) "
        "VALUES (?, ?, ?, ?, ?, ?) "
        "ON CONFLICT(book_id, user_id) DO UPDATE SET "
        "rating = excluded.rating, comment = excluded.comment, updatedAt = excluded.updatedAt",
        (book_id, user["id"], rating, comment or None, now, now)
    )
    conn.commit()
    summary = _summary(cursor, book_id)
    conn.close()

    return {
        "bookId": book_id,
        "rating": rating,
        "comment": comment or None,
        **summary,
    }


@router.delete("/api/books/{book_id}/ratings")
async def delete_rating(book_id: str, authorization: Optional[str] = Header(None)):
    """Hapus rating milik sendiri untuk satu buku. [Auth]"""
    user = get_user_from_token(authorization)
    if not user:
        raise HTTPException(status_code=401, detail="Unauthorized")

    conn = sqlite3.connect(DB_NAME)
    cursor = conn.cursor()
    cursor.execute(
        "DELETE FROM ratings WHERE book_id = ? AND user_id = ?",
        (book_id, user["id"])
    )
    if cursor.rowcount == 0:
        conn.close()
        raise HTTPException(
            status_code=404, detail="Belum ada rating dari kamu untuk buku ini."
        )
    conn.commit()
    summary = _summary(cursor, book_id)
    conn.close()

    return {"success": True, **summary}
