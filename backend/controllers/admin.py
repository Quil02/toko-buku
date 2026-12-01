"""Admin dashboard endpoints."""
from fastapi import APIRouter, Depends, HTTPException
import re
import secrets
import sqlite3
import json
from datetime import datetime, timedelta
from models.database import DB_NAME
from utils import get_timestamp
from utils.auth import require_admin

router = APIRouter()

# ----------------------------------------------------------------
# Kelola buku (admin): override buku Open Library, buku lokal,
# dan sembunyikan buku. Buku katalog sendiri TIDAK disimpan di
# database — katalog diambil langsung dari Open Library — jadi yang
# dikelola di sini hanya override/sembunyikan/tambahan lokal.
# ----------------------------------------------------------------

_BOOK_ID_RE = re.compile(r"^[\w\-]{1,100}$")
_CATEGORIES = {"Computers", "Fiction", "Business", "Science", "History", "Umum"}
_COLUMNS = (
    "book_id, title, authors, publisher, published_date, description, "
    "thumbnail, category, price, language, page_count, "
    "is_local, is_hidden, created_at, updated_at"
)
# Field yang boleh dikelola (selain is_local/is_hidden).
_MANAGEABLE_FIELDS = {
    "title", "authors", "publisher", "published_date", "description",
    "thumbnail", "category", "price", "language", "page_count",
}
_MAX_LEN = {
    "title": 300, "publisher": 200, "published_date": 20,
    "description": 5000, "thumbnail": 500, "language": 50,
}
_DEFAULT_COVER = (
    "https://images.unsplash.com/photo-1544716278-ca5e3f4abd8c?"
    "w=400&auto=format&fit=crop&q=80"
)


def _row_to_book(row) -> dict:
    """Satu baris admin_books -> dict API (authors sebagai array)."""
    try:
        authors = json.loads(row[2]) if row[2] else None
        if not isinstance(authors, list):
            authors = None
    except (TypeError, ValueError, json.JSONDecodeError):
        authors = None
    return {
        "book_id": row[0],
        "title": row[1],
        "authors": authors,
        "publisher": row[3],
        "published_date": row[4],
        "description": row[5],
        "thumbnail": row[6],
        "category": row[7],
        "price": row[8],
        "language": row[9],
        "page_count": row[10],
        "is_local": bool(row[11]),
        "is_hidden": bool(row[12]),
        "created_at": row[13],
        "updated_at": row[14],
    }


def _public_local_book(row) -> dict:
    """Buku lokal dalam bentuk yang sama seperti normalizeBookData
    di frontend, supaya katalog/detail bisa memakainya langsung."""
    book = _row_to_book(row)
    authors = book["authors"] or ["Penulis Tidak Diketahui"]
    category = book["category"] or "Umum"
    return {
        "id": book["book_id"],
        "workKey": book["book_id"],
        "title": book["title"] or "Judul Tidak Tersedia",
        "subtitle": "",
        "authors": authors,
        "publisher": book["publisher"] or "Penerbit Terkemuka",
        "publishedDate": book["published_date"] or "-",
        "description": book["description"] or "Deskripsi buku tersedia di halaman detail lengkap.",
        "thumbnail": book["thumbnail"] or _DEFAULT_COVER,
        "categories": [category],
        "category": category,
        "pageCount": book["page_count"] or 0,
        "isbn": "",
        "language": book["language"] or "-",
        "rating": 4.5,
        "ratingsCount": (ord(book["book_id"][0]) % 15) + 3,
        "price": book["price"] or 0,
        "hasRealCover": bool(book["thumbnail"]),
        "previewLink": "",
    }


def _clean_str(value, max_len: int):
    """String bersih (strip) atau None kalau kosong. Bukan string -> 400."""
    if value is None:
        return None
    if not isinstance(value, str):
        raise HTTPException(status_code=400, detail="Nilai teks tidak valid.")
    value = value.strip()
    if not value:
        return None
    if len(value) > max_len:
        raise HTTPException(
            status_code=400, detail=f"Teks terlalu panjang (maks {max_len} karakter).")
    return value


def _clean_authors(value):
    """Penulis: array string atau string dipisah koma. Maks 5 nama."""
    if value is None:
        return None
    if isinstance(value, str):
        items = [part.strip() for part in value.split(",")]
    elif isinstance(value, list):
        items = value
    else:
        raise HTTPException(status_code=400, detail="Penulis tidak valid.")
    names = []
    for item in items:
        if not isinstance(item, str):
            raise HTTPException(status_code=400, detail="Penulis tidak valid.")
        name = item.strip()
        if name:
            if len(name) > 100:
                raise HTTPException(
                    status_code=400, detail="Nama penulis terlalu panjang.")
            names.append(name)
    if len(names) > 5:
        raise HTTPException(status_code=400, detail="Maksimal 5 penulis.")
    return names or None


def _clean_price(value):
    """Harga rupiah: bilangan bulat 0..10.000.000."""
    if value is None:
        return None
    if isinstance(value, bool):
        raise HTTPException(status_code=400, detail="Harga harus angka.")
    if isinstance(value, float) and value.is_integer():
        value = int(value)
    if not isinstance(value, int) or value < 0 or value > 10_000_000:
        raise HTTPException(
            status_code=400, detail="Harga harus angka 0 sampai 10.000.000.")
    return value


def _clean_page_count(value):
    """Jumlah halaman: bilangan bulat 0..100.000."""
    if value is None:
        return None
    if isinstance(value, bool):
        raise HTTPException(status_code=400, detail="Jumlah halaman harus angka.")
    if isinstance(value, float) and value.is_integer():
        value = int(value)
    if not isinstance(value, int) or value < 0 or value > 100_000:
        raise HTTPException(
            status_code=400, detail="Jumlah halaman harus angka 0 sampai 100.000.")
    return value


def _clean_bool(value):
    if value is None:
        return None
    if not isinstance(value, bool):
        raise HTTPException(status_code=400, detail="Nilai harus true/false.")
    return value


def _clean_category(value):
    if value is None:
        return None
    if not isinstance(value, str):
        raise HTTPException(status_code=400, detail="Kategori tidak valid.")
    value = value.strip()
    if not value:
        return None
    if value not in _CATEGORIES:
        raise HTTPException(status_code=400, detail="Kategori tidak dikenal.")
    return value


def _clean_thumbnail(value):
    url = _clean_str(value, _MAX_LEN["thumbnail"])
    if url and not (url.startswith("http://") or url.startswith("https://")):
        raise HTTPException(
            status_code=400, detail="Cover harus berupa URL http:// atau https://.")
    return url


def _field(data: dict, *names):
    """Ambil field dari payload, terima ejaan snake_case dan camelCase."""
    for name in names:
        if name in data:
            return data[name]
    return None


def _has_field(data: dict, *names) -> bool:
    return any(name in data for name in names)


def _validate_payload(data: dict, *, is_local: bool, is_update: bool) -> dict:
    """Bersihkan payload tambah/ubah buku. Kembalikan dict kolom DB
    (hanya field yang ada di payload). Nilai kosong berarti hapus
    override field itu (kembali ke nilai Open Library)."""
    if not isinstance(data, dict):
        raise HTTPException(status_code=400, detail="Data buku tidak valid.")

    cleaned = {}
    if _has_field(data, "title"):
        cleaned["title"] = _clean_str(_field(data, "title"), _MAX_LEN["title"])
    if _has_field(data, "authors"):
        cleaned["authors"] = _clean_authors(_field(data, "authors"))
    if _has_field(data, "publisher"):
        cleaned["publisher"] = _clean_str(_field(data, "publisher"), _MAX_LEN["publisher"])
    if _has_field(data, "published_date", "publishedDate"):
        cleaned["published_date"] = _clean_str(
            _field(data, "published_date", "publishedDate"), _MAX_LEN["published_date"])
    if _has_field(data, "description"):
        cleaned["description"] = _clean_str(_field(data, "description"), _MAX_LEN["description"])
    if _has_field(data, "thumbnail"):
        cleaned["thumbnail"] = _clean_thumbnail(_field(data, "thumbnail"))
    if _has_field(data, "category"):
        cleaned["category"] = _clean_category(_field(data, "category"))
    if _has_field(data, "price"):
        cleaned["price"] = _clean_price(_field(data, "price"))
    if _has_field(data, "language"):
        cleaned["language"] = _clean_str(_field(data, "language"), _MAX_LEN["language"])
    if _has_field(data, "page_count", "pageCount"):
        cleaned["page_count"] = _clean_page_count(_field(data, "page_count", "pageCount"))
    if _has_field(data, "is_hidden"):
        cleaned["is_hidden"] = _clean_bool(_field(data, "is_hidden"))

    if is_local:
        # Buku lokal harus selalu punya judul dan harga.
        if not is_update:
            if not cleaned.get("title"):
                raise HTTPException(status_code=400, detail="Judul wajib diisi.")
            if cleaned.get("price") is None:
                raise HTTPException(status_code=400, detail="Harga wajib diisi.")
            # Kategori kosong saat buat = "Umum".
            if "category" not in cleaned or cleaned["category"] is None:
                cleaned["category"] = "Umum"
        else:
            if "title" in cleaned and not cleaned["title"]:
                raise HTTPException(status_code=400, detail="Judul wajib diisi.")
            if "price" in cleaned and cleaned["price"] is None:
                raise HTTPException(status_code=400, detail="Harga wajib diisi.")
            # Kategori dikosongkan saat ubah = kembali ke "Umum".
            # (Jangan pakai default di sini: update sebagian field
            # tidak boleh menimpa kategori yang sudah tersimpan.)
            if "category" in cleaned and cleaned["category"] is None:
                cleaned["category"] = "Umum"
    return cleaned


def _insert_admin_book(cursor, book_id: str, cleaned: dict, *, is_local: bool, now: str):
    authors = cleaned.get("authors")
    cursor.execute(
        "INSERT INTO admin_books (book_id, title, authors, publisher, "
        "published_date, description, thumbnail, category, price, language, "
        "page_count, is_local, is_hidden, created_at, updated_at) "
        "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        (
            book_id,
            cleaned.get("title"),
            json.dumps(authors, ensure_ascii=False) if authors is not None else None,
            cleaned.get("publisher"),
            cleaned.get("published_date"),
            cleaned.get("description"),
            cleaned.get("thumbnail"),
            cleaned.get("category"),
            cleaned.get("price"),
            cleaned.get("language"),
            cleaned.get("page_count"),
            1 if is_local else 0,
            1 if cleaned.get("is_hidden") else 0,
            now, now,
        ),
    )


def _fetch_admin_book(cursor, book_id: str):
    cursor.execute(f"SELECT {_COLUMNS} FROM admin_books WHERE book_id = ?", (book_id,))
    row = cursor.fetchone()
    return _row_to_book(row) if row else None


@router.get("/api/admin/books")
async def get_admin_books(user = Depends(require_admin)):
    """Daftar semua buku yang dikelola admin (override + lokal + sembunyi)."""
    conn = sqlite3.connect(DB_NAME)
    cursor = conn.cursor()
    cursor.execute(f"SELECT {_COLUMNS} FROM admin_books ORDER BY updated_at DESC")
    books = [_row_to_book(row) for row in cursor.fetchall()]
    conn.close()
    return books


@router.post("/api/admin/books")
async def create_admin_book(data: dict, user = Depends(require_admin)):
    """Tambah buku lokal baru, atau kelola (override/sembunyikan)
    satu buku Open Library."""
    if "is_local" in data and not isinstance(data["is_local"], bool):
        raise HTTPException(status_code=400, detail="is_local harus true/false.")
    is_local = data.get("is_local") is True

    if is_local:
        book_id = "local-" + secrets.token_hex(6)
        cleaned = _validate_payload(data, is_local=True, is_update=False)
    else:
        raw_id = data.get("book_id")
        if not isinstance(raw_id, str) or not _BOOK_ID_RE.match(raw_id.strip()):
            raise HTTPException(status_code=400, detail="book_id tidak valid.")
        book_id = raw_id.strip()
        cleaned = _validate_payload(data, is_local=False, is_update=False)
        changed = [k for k in cleaned if k in _MANAGEABLE_FIELDS]
        # Sembunyikan saja sudah dihitung sebagai perubahan.
        if cleaned.get("is_hidden"):
            changed.append("is_hidden")
        if not changed:
            raise HTTPException(status_code=400, detail="Tidak ada yang diubah.")

    now = get_timestamp()
    conn = sqlite3.connect(DB_NAME)
    cursor = conn.cursor()
    cursor.execute("SELECT 1 FROM admin_books WHERE book_id = ?", (book_id,))
    if cursor.fetchone():
        conn.close()
        raise HTTPException(
            status_code=409,
            detail="Buku ini sudah dikelola. Ubah lewat tombol Ubah.",
        )
    _insert_admin_book(cursor, book_id, cleaned, is_local=is_local, now=now)
    conn.commit()
    book = _fetch_admin_book(cursor, book_id)
    conn.close()
    return {"success": True, "book": book}


@router.put("/api/admin/books/{book_id}")
async def update_admin_book(book_id: str, data: dict, user = Depends(require_admin)):
    """Ubah buku yang dikelola admin (sebagian field boleh).
    Field yang dikirim kosong (null/"") berarti hapus override field itu."""
    conn = sqlite3.connect(DB_NAME)
    cursor = conn.cursor()
    existing = _fetch_admin_book(cursor, book_id)
    if not existing:
        conn.close()
        raise HTTPException(status_code=404, detail="Buku tidak ditemukan.")

    cleaned = _validate_payload(data, is_local=existing["is_local"], is_update=True)
    if not cleaned:
        conn.close()
        raise HTTPException(status_code=400, detail="Tidak ada yang diubah.")

    # Kalau hasil akhirnya tidak punya override apa pun dan tidak
    # disembunyikan (buku Open Library), hapus saja baris kelolanya —
    # buku kembali normal tanpa sisa baris kosong.
    if not existing["is_local"]:
        merged = dict(existing)
        merged.update(cleaned)
        still_managed = any(
            merged.get(field) is not None for field in _MANAGEABLE_FIELDS
        ) or merged.get("is_hidden")
        if not still_managed:
            cursor.execute("DELETE FROM admin_books WHERE book_id = ?", (book_id,))
            conn.commit()
            conn.close()
            return {"success": True, "deleted": True, "book": None}

    assignments = []
    values = []
    for column, value in cleaned.items():
        if column == "authors":
            assignments.append("authors = ?")
            values.append(
                json.dumps(value, ensure_ascii=False) if value is not None else None)
        elif column == "is_hidden":
            assignments.append("is_hidden = ?")
            values.append(1 if value else 0)
        else:
            assignments.append(f"{column} = ?")
            values.append(value)
    assignments.append("updated_at = ?")
    values.append(get_timestamp())
    values.append(book_id)
    cursor.execute(
        f"UPDATE admin_books SET {', '.join(assignments)} WHERE book_id = ?",
        values,
    )
    conn.commit()
    book = _fetch_admin_book(cursor, book_id)
    conn.close()
    return {"success": True, "book": book}


@router.delete("/api/admin/books/{book_id}")
async def delete_admin_book(book_id: str, user = Depends(require_admin)):
    """Hapus data kelola admin. Buku Open Library kembali normal;
    buku lokal hilang dari katalog."""
    conn = sqlite3.connect(DB_NAME)
    cursor = conn.cursor()
    cursor.execute("DELETE FROM admin_books WHERE book_id = ?", (book_id,))
    if cursor.rowcount == 0:
        conn.close()
        raise HTTPException(status_code=404, detail="Buku tidak ditemukan.")
    conn.commit()
    conn.close()
    return {"success": True}


@router.get("/api/books/managed")
async def get_managed_books():
    """Data kelola admin untuk katalog & halaman detail (publik).

    overrides: {book_id: {field yang di-override}} untuk buku Open Library.
    hidden: [book_id] yang disembunyikan. local: [buku lokal lengkap].
    """
    conn = sqlite3.connect(DB_NAME)
    cursor = conn.cursor()
    cursor.execute(f"SELECT {_COLUMNS} FROM admin_books")
    rows = cursor.fetchall()
    conn.close()

    overrides = {}
    hidden = []
    local = []
    for row in rows:
        book = _row_to_book(row)
        if book["is_hidden"]:
            hidden.append(book["book_id"])
        elif book["is_local"]:
            local.append(_public_local_book(row))
        else:
            ov = {}
            for key in (
                "title", "authors", "publisher", "published_date",
                "description", "thumbnail", "category", "price",
                "language", "page_count",
            ):
                if book[key] is not None:
                    out_key = {
                        "published_date": "publishedDate",
                        "page_count": "pageCount",
                    }.get(key, key)
                    ov[out_key] = book[key]
            if ov:
                if "category" in ov:
                    ov["categories"] = [ov["category"]]
                overrides[book["book_id"]] = ov
    return {"overrides": overrides, "hidden": hidden, "local": local}



@router.get("/api/admin/stats")
async def get_admin_stats(user = Depends(require_admin)):
    """Get dashboard statistics."""
    conn = sqlite3.connect(DB_NAME)
    cursor = conn.cursor()
    
    # Total users
    cursor.execute("SELECT COUNT(*) FROM users WHERE role != 'admin'")
    total_users = cursor.fetchone()[0]

    # Jumlah akun yang dinonaktifkan (softban)
    cursor.execute("SELECT COUNT(*) FROM users WHERE role != 'admin' AND isActive = 0")
    banned_users = cursor.fetchone()[0]
    
    # Total transactions
    cursor.execute("SELECT COUNT(*) FROM transactions")
    total_transactions = cursor.fetchone()[0]
    
    # Total revenue
    cursor.execute("SELECT COALESCE(SUM(total), 0) FROM transactions")
    total_revenue = cursor.fetchone()[0]
    
    # Average transaction value
    avg_transaction = total_revenue / total_transactions if total_transactions > 0 else 0
    
    # Top 5 best selling books
    cursor.execute("SELECT items FROM transactions")
    all_transactions = cursor.fetchall()
    
    book_sales = {}
    for (items_json,) in all_transactions:
        try:
            items = json.loads(items_json)
            for item in items:
                book_id = item.get("id")
                if book_id:
                    if book_id not in book_sales:
                        book_sales[book_id] = {
                            "id": book_id,
                            "title": item.get("title", "Unknown"),
                            "count": 0,
                            "revenue": 0
                        }
                    book_sales[book_id]["count"] += item.get("quantity", 1)
                    book_sales[book_id]["revenue"] += item.get("subtotal", 0)
        except (TypeError, ValueError, json.JSONDecodeError):
            pass
    
    top_books = sorted(book_sales.values(), key=lambda x: x["count"], reverse=True)[:5]
    
    # Transactions in last 7 days
    seven_days_ago = (datetime.utcnow() - timedelta(days=7)).isoformat()
    cursor.execute(
        "SELECT COUNT(*), COALESCE(SUM(total), 0) FROM transactions WHERE createdAt >= ?",
        (seven_days_ago,)
    )
    recent_tx = cursor.fetchone()
    transactions_last_7_days = recent_tx[0]
    revenue_last_7_days = recent_tx[1]
    
    conn.close()
    
    return {
        "totalUsers": total_users,
        "bannedUsers": banned_users,
        "totalTransactions": total_transactions,
        "totalRevenue": total_revenue,
        "avgTransaction": round(avg_transaction, 2),
        "topBooks": top_books,
        "last7Days": {
            "transactions": transactions_last_7_days,
            "revenue": revenue_last_7_days
        }
    }


@router.get("/api/admin/transactions")
async def get_all_transactions(user = Depends(require_admin)):
    """Get all transactions with user details."""
    conn = sqlite3.connect(DB_NAME)
    cursor = conn.cursor()
    
    cursor.execute("""
        SELECT 
            t.id, t.user_id, t.items, t.total, t.paymentMethod, 
            t.buyerName, t.buyerEmail, t.paymentDetail, t.createdAt,
            u.fullName, u.email
        FROM transactions t
        LEFT JOIN users u ON t.user_id = u.id
        ORDER BY t.createdAt DESC
    """)
    
    transactions = cursor.fetchall()
    conn.close()
    
    result = []
    for tx in transactions:
        try:
            items = json.loads(tx[2])
        except (TypeError, ValueError, json.JSONDecodeError):
            items = []
        
        # Normalize items
        for item in items:
            item.setdefault("quantity", 1)
            item.setdefault("author", (item.get("authors") or ["Anonim"])[0])
            item.setdefault("subtotal", item.get("price", 0) * item["quantity"])
        
        try:
            payment_detail = json.loads(tx[7]) if tx[7] else None
        except (TypeError, ValueError, json.JSONDecodeError):
            payment_detail = None
        
        result.append({
            "id": tx[0],
            "userId": tx[1],
            "items": items,
            "itemCount": len(items),
            "total": tx[3],
            "paymentMethod": tx[4],
            "buyer": {"name": tx[5] or "", "email": tx[6] or ""},
            "paymentDetail": payment_detail,
            "createdAt": tx[8],
            "user": {
                "fullName": tx[9] or "Unknown",
                "email": tx[10] or "N/A"
            }
        })
    
    return result


@router.get("/api/admin/users")
async def get_all_users(user = Depends(require_admin)):
    """Get all users with transaction summary."""
    conn = sqlite3.connect(DB_NAME)
    cursor = conn.cursor()
    
    # Get all users except admin, sertakan isActive
    cursor.execute("""
        SELECT id, fullName, email, createdAt, role, isActive
        FROM users 
        WHERE role != 'admin'
        ORDER BY createdAt DESC
    """)
    users = cursor.fetchall()
    
    result = []
    for u in users:
        user_id = u[0]
        
        # Count transactions
        cursor.execute(
            "SELECT COUNT(*), COALESCE(SUM(total), 0) FROM transactions WHERE user_id = ?",
            (user_id,)
        )
        tx_data = cursor.fetchone()
        
        result.append({
            "id": user_id,
            "fullName": u[1],
            "email": u[2],
            "createdAt": u[3],
            "role": u[4] or "user",
            "isActive": bool(u[5]) if u[5] is not None else True,
            "transactionCount": tx_data[0],
            "totalSpent": tx_data[1]
        })
    
    conn.close()
    return result


@router.patch("/api/admin/users/{user_id}/ban")
async def ban_user(user_id: str, user = Depends(require_admin)):
    """Nonaktifkan (ban) akun user."""
    conn = sqlite3.connect(DB_NAME)
    cursor = conn.cursor()

    # Pastikan target bukan admin
    cursor.execute("SELECT role FROM users WHERE id = ?", (user_id,))
    row = cursor.fetchone()
    if not row:
        conn.close()
        raise HTTPException(status_code=404, detail="User tidak ditemukan.")
    if row[0] == "admin":
        conn.close()
        raise HTTPException(status_code=403, detail="Tidak bisa menonaktifkan akun admin.")

    cursor.execute("UPDATE users SET isActive = 0 WHERE id = ?", (user_id,))
    conn.commit()
    conn.close()
    return {"success": True, "message": "Akun berhasil dinonaktifkan."}


@router.patch("/api/admin/users/{user_id}/unban")
async def unban_user(user_id: str, user = Depends(require_admin)):
    """Aktifkan kembali akun user yang di-ban."""
    conn = sqlite3.connect(DB_NAME)
    cursor = conn.cursor()

    cursor.execute("SELECT role FROM users WHERE id = ?", (user_id,))
    row = cursor.fetchone()
    if not row:
        conn.close()
        raise HTTPException(status_code=404, detail="User tidak ditemukan.")

    cursor.execute("UPDATE users SET isActive = 1 WHERE id = ?", (user_id,))
    conn.commit()
    conn.close()
    return {"success": True, "message": "Akun berhasil diaktifkan kembali."}
