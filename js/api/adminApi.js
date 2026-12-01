import { CONFIG } from '../config.js';
import { getToken } from '../utils/authStorage.js';

const API_BASE = CONFIG.API_BASE_URL;

/**
 * Get admin statistics
 */
export async function getAdminStats() {
    const token = getToken();
    const response = await fetch(`${API_BASE}/api/admin/stats`, {
        headers: { 'Authorization': `Bearer ${token}` }
    });
    if (!response.ok) {
        const error = await response.json();
        throw new Error(error.detail || 'Gagal mengambil statistik');
    }
    return response.json();
}

/**
 * Get all transactions
 */
export async function getAllTransactions() {
    const token = getToken();
    const response = await fetch(`${API_BASE}/api/admin/transactions`, {
        headers: { 'Authorization': `Bearer ${token}` }
    });
    if (!response.ok) {
        const error = await response.json();
        throw new Error(error.detail || 'Gagal mengambil data transaksi');
    }
    return response.json();
}

/**
 * Get all users
 */
export async function getAllUsers() {
    const token = getToken();
    const response = await fetch(`${API_BASE}/api/admin/users`, {
        headers: { 'Authorization': `Bearer ${token}` }
    });
    if (!response.ok) {
        const error = await response.json();
        throw new Error(error.detail || 'Gagal mengambil data pengguna');
    }
    return response.json();
}

/**
 * Ban (nonaktifkan) akun user
 */
export async function banUser(userId) {
    const token = getToken();
    const response = await fetch(`${API_BASE}/api/admin/users/${userId}/ban`, {
        method: 'PATCH',
        headers: { 'Authorization': `Bearer ${token}` }
    });
    if (!response.ok) {
        const error = await response.json();
        throw new Error(error.detail || 'Gagal menonaktifkan akun');
    }
    return response.json();
}

/**
 * Unban (aktifkan kembali) akun user
 */
export async function unbanUser(userId) {
    const token = getToken();
    const response = await fetch(`${API_BASE}/api/admin/users/${userId}/unban`, {
        method: 'PATCH',
        headers: { 'Authorization': `Bearer ${token}` }
    });
    if (!response.ok) {
        const error = await response.json();
        throw new Error(error.detail || 'Gagal mengaktifkan akun');
    }
    return response.json();
}

/**
 * Daftar semua buku yang dikelola admin
 * (override Open Library + buku lokal + yang disembunyikan)
 */
export async function getAdminBooks() {
    const token = getToken();
    const response = await fetch(`${API_BASE}/api/admin/books`, {
        headers: { 'Authorization': `Bearer ${token}` }
    });
    if (!response.ok) {
        const error = await response.json();
        throw new Error(error.detail || 'Gagal mengambil data buku');
    }
    return response.json();
}

/**
 * Tambah buku lokal baru, atau kelola (override/sembunyikan)
 * satu buku Open Library. payload: { is_local, book_id?, title?,
 * authors?, publisher?, published_date?, description?, thumbnail?,
 * category?, price?, language?, page_count?, is_hidden? }
 */
export async function createAdminBook(payload) {
    const token = getToken();
    const response = await fetch(`${API_BASE}/api/admin/books`, {
        method: 'POST',
        headers: {
            'Authorization': `Bearer ${token}`,
            'Content-Type': 'application/json'
        },
        body: JSON.stringify(payload)
    });
    if (!response.ok) {
        const error = await response.json();
        throw new Error(error.detail || 'Gagal menyimpan buku');
    }
    return response.json();
}

/**
 * Ubah buku yang dikelola admin (sebagian field boleh).
 * Field kosong berarti hapus override field itu.
 */
export async function updateAdminBook(bookId, payload) {
    const token = getToken();
    const response = await fetch(`${API_BASE}/api/admin/books/${encodeURIComponent(bookId)}`, {
        method: 'PUT',
        headers: {
            'Authorization': `Bearer ${token}`,
            'Content-Type': 'application/json'
        },
        body: JSON.stringify(payload)
    });
    if (!response.ok) {
        const error = await response.json();
        throw new Error(error.detail || 'Gagal mengubah buku');
    }
    return response.json();
}

/**
 * Hapus data kelola admin untuk satu buku.
 * Buku Open Library kembali normal; buku lokal hilang dari katalog.
 */
export async function deleteAdminBook(bookId) {
    const token = getToken();
    const response = await fetch(`${API_BASE}/api/admin/books/${encodeURIComponent(bookId)}`, {
        method: 'DELETE',
        headers: { 'Authorization': `Bearer ${token}` }
    });
    if (!response.ok) {
        const error = await response.json();
        throw new Error(error.detail || 'Gagal menghapus buku');
    }
    return response.json();
}
