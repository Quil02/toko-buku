import { CONFIG } from '../config.js';

const API_URL = CONFIG.API_BASE_URL;

/**
 * Get authorization header with JWT token
 */
function getAuthHeader() {
  const token = localStorage.getItem(CONFIG.TOKEN_KEY);
  return token ? { 'Authorization': `Bearer ${token}` } : {};
}

const EMPTY_RATINGS = {
  average: 0,
  count: 0,
  distribution: { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 },
  myRating: null,
  ratings: [],
};

/**
 * Ambil rating + rata-rata + sebaran + daftar ulasan untuk satu buku.
 * Publik (tanpa login pun bisa baca); dengan token ikut mengembalikan
 * myRating, rating milik user itu sendiri.
 * @param {string} bookId
 * @returns {Promise<Object>}
 */
export async function getBookRatings(bookId) {
  try {
    const response = await fetch(
      `${API_URL}/api/books/${encodeURIComponent(bookId)}/ratings`,
      { headers: { ...getAuthHeader() } },
    );
    if (!response.ok) return { ...EMPTY_RATINGS };
    const data = await response.json();
    return {
      average: data.average || 0,
      count: data.count || 0,
      distribution: data.distribution || EMPTY_RATINGS.distribution,
      myRating: data.myRating || null,
      ratings: Array.isArray(data.ratings) ? data.ratings : [],
    };
  } catch (error) {
    console.error('Get book ratings error:', error);
    return { ...EMPTY_RATINGS };
  }
}

/**
 * Simpan atau ubah rating (bintang 1-5 + komentar opsional).
 * Hanya pembeli buku yang bisa memberi rating (dicek server).
 * @param {string} bookId
 * @param {{rating: number, comment: string}} payload
 * @returns {Promise<Object>} rating tersimpan + ringkasan baru
 */
export async function submitRating(bookId, { rating, comment }) {
  const response = await fetch(
    `${API_URL}/api/books/${encodeURIComponent(bookId)}/ratings`,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...getAuthHeader(),
      },
      body: JSON.stringify({ rating, comment: comment || '' }),
    },
  );

  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(data.detail || 'Gagal menyimpan rating.');
  }
  return data;
}

/**
 * Hapus rating milik sendiri untuk satu buku.
 * @param {string} bookId
 * @returns {Promise<Object>} ringkasan baru
 */
export async function deleteRating(bookId) {
  const response = await fetch(
    `${API_URL}/api/books/${encodeURIComponent(bookId)}/ratings`,
    {
      method: 'DELETE',
      headers: { ...getAuthHeader() },
    },
  );

  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(data.detail || 'Gagal menghapus rating.');
  }
  return data;
}

/**
 * Rata-rata + jumlah rating untuk banyak buku sekaligus.
 * Dipakai kartu katalog, keranjang, dan wishlist supaya cukup satu
 * request untuk semua buku yang tampil.
 * @param {Array<string>} bookIds
 * @returns {Promise<Object>} { bookId: { average, count } }
 */
export async function getBooksRatingsAverages(bookIds) {
  const ids = [...new Set((bookIds || []).map(String).filter(Boolean))];
  if (ids.length === 0) return {};
  try {
    const response = await fetch(
      `${API_URL}/api/books/ratings/averages?ids=${encodeURIComponent(ids.join(','))}`,
    );
    if (!response.ok) return {};
    const data = await response.json();
    return data.ratings || {};
  } catch (error) {
    console.error('Get books ratings averages error:', error);
    return {};
  }
}

/**
 * HTML sebaris untuk rating di kartu buku (katalog, keranjang, wishlist).
 * @param {number} average
 * @param {number} count
 * @returns {string}
 */
export function cardRatingHtml(average, count) {
  if (!count) return '<span class="card-rating-empty">Belum ada penilaian</span>';
  const filled = Math.max(0, Math.min(5, Math.round(average || 0)));
  const stars = '★'.repeat(filled) + '☆'.repeat(5 - filled);
  const avg = Number(average).toFixed(1).replace('.', ',');
  return `<span class="card-rating-stars">${stars}</span> <span class="card-rating-value">${avg} (${count})</span>`;
}

/**
 * Isi semua elemen [data-rating-for] di dalam container dengan rating
 * dari satu panggilan batch. Elemen yang bukunya tidak ada di jawaban
 * dibiarkan kosong (mis. backend tidak menjawab).
 * @param {Element|Document} container
 * @returns {Promise<void>}
 */
export async function fillCardRatings(container) {
  const scope = container || document;
  const els = [...scope.querySelectorAll('[data-rating-for]')];
  if (els.length === 0) return;
  const map = await getBooksRatingsAverages(els.map((el) => el.dataset.ratingFor));
  els.forEach((el) => {
    const r = map[el.dataset.ratingFor];
    if (r) el.innerHTML = cardRatingHtml(r.average || 0, r.count || 0);
  });
}
