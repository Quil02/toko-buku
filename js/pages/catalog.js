import { initMobileNav } from '../utils/mobileNav.js';
import { fetchBooks, getManagedBooks, applyManagedBooks } from '../api/bookApi.js';
import { fillCardRatings } from '../api/ratingApi.js';
import { getUser, isAuthenticated, isGuest, clearAuth, redirectIfAdmin } from '../utils/authStorage.js';

// Admin tidak boleh di halaman ini
redirectIfAdmin();

let allBooks = [];
let masterBooks = [];
let debounceTimer = null;

// Penanda urutan request pencarian — jawaban fetch yang lebih lama
// dari ketikan terbaru dibuang, supaya hasil lama tidak menimpa
// hasil baru. lastServerQuery = kata kunci dari fetch server
// terakhir yang selesai (dipakai untuk membedakan "belum dijawab
// server" dengan "server sudah menjawab: memang tidak ada").
let searchSeq = 0;
let lastServerQuery = null;

try {
  const cached = sessionStorage.getItem('tokobuku_cached_books');
  if (cached) {
    masterBooks = JSON.parse(cached);
  }
} catch (e) {}

// DOM Elements
const booksGrid = document.getElementById('booksGrid');
const searchInput = document.getElementById('searchInput');
const sortSelect = document.getElementById('sortSelect');
const minPriceInput = document.getElementById('minPriceInput');
const maxPriceInput = document.getElementById('maxPriceInput');
const applyPriceFilterBtn = document.getElementById('applyPriceFilterBtn');
const resetFilterBtn = document.getElementById('resetFilterBtn');
const categoryFilterGroup = document.getElementById('categoryFilterGroup');
const authNavContainer = document.getElementById('authNavContainer');

function formatRupiah(amount) {
  return new Intl.NumberFormat('id-ID', {
    style: 'currency',
    currency: 'IDR',
    maximumFractionDigits: 0
  }).format(amount);
}

function initNavbarAuth() {
  const navEl = document.querySelector('.navbar-nav');
  if (navEl) {
    if (isAuthenticated() && !isGuest()) {
      navEl.innerHTML = `
        <a href="index.html" class="nav-link active">Katalog</a>
        <a href="cart.html" class="nav-link">Keranjang</a>
        <a href="library.html" class="nav-link">Perpustakaan</a>
        <a href="wishlist.html" class="nav-link">Wishlist</a>
        <a href="history.html" class="nav-link">Riwayat Pembelian</a>
      `;
    } else {
      navEl.innerHTML = `
        <a href="index.html" class="nav-link active">Katalog</a>
      `;
    }
  }

  if (!authNavContainer) return;

  if (isAuthenticated() && !isGuest()) {
    const user = getUser();
    const displayName = user?.fullName || user?.username || 'Akun Saya';
    authNavContainer.innerHTML = `
      <span style="font-size: 0.9rem; font-weight: 600; color: var(--text-muted);">Halo, ${displayName}</span>
      <button class="btn btn-outline" id="btnLogout" style="padding: 0.4rem 0.8rem; font-size: 0.85rem;">Keluar</button>
    `;
    document.getElementById('btnLogout')?.addEventListener('click', () => {
      clearAuth();
      window.location.reload();
    });
  } else {
    authNavContainer.innerHTML = `
      <a href="login.html" class="btn btn-outline">Masuk</a>
      <a href="register.html" class="btn btn-primary">Daftar</a>
    `;
  }
}

/**
 * Render skeleton cards — meniru layout book-card
 */
function renderLoading(count = 8) {
  booksGrid.innerHTML = Array.from({ length: count }).map(() => `
    <div class="book-card-skeleton" aria-hidden="true">
      <div class="skeleton sk-cover"></div>
      <div class="sk-body">
        <div class="skeleton sk-tag"></div>
        <div class="skeleton sk-title"></div>
        <div class="skeleton sk-title-2"></div>
        <div class="skeleton sk-author"></div>
        <div class="sk-footer">
          <div class="skeleton sk-price"></div>
          <div class="skeleton sk-btn"></div>
        </div>
      </div>
    </div>
  `).join('');
}

function renderEmpty(message = 'Tidak ada buku yang sesuai dengan filter atau pencarian Anda.') {
  booksGrid.innerHTML = `
    <div class="catalog-state">
      <div class="catalog-state-icon">📖</div>
      <h3 class="catalog-state-title">Buku Tidak Ditemukan</h3>
      <p class="catalog-state-desc">${message}</p>
    </div>
  `;
}

function renderError() {
  booksGrid.innerHTML = `
    <div class="catalog-state">
      <div class="catalog-state-icon">⚠️</div>
      <h3 class="catalog-state-title">Gagal Mengambil Data</h3>
      <p class="catalog-state-desc">Terjadi kendala saat terhubung ke Open Library API. Silakan coba lagi.</p>
      <button class="btn btn-primary" id="btnRetryCatalog" style="margin-top: 1rem;">Coba Lagi</button>
    </div>
  `;
  document.getElementById('btnRetryCatalog')?.addEventListener('click', () => {
    renderLoading();
    loadBooksFromApi();
  });
}

function renderBooks(books) {
  if (!books || books.length === 0) {
    renderEmpty();
    return;
  }

  // Label kategori kartu: dari kategori buku itu sendiri (ditandai
  // saat fetch di bookApi.js). JANGAN pakai kategori yang sedang
  // dipilih di filter — kalau fetch kategori gagal/kosong dan yang
  // tampil buku lama, labelnya ikut berbohong.
  booksGrid.innerHTML = books.map(book => `
    <article class="book-card" style="animation: fadeInUp 0.3s ease both;">
      <div class="book-card-cover-wrap">
        <img src="${book.thumbnail}" alt="${book.title}" class="book-card-cover" loading="lazy" onerror="this.src='https://images.unsplash.com/photo-1544716278-ca5e3f4abd8c?w=400&auto=format&fit=crop&q=80'">
      </div>
      <div class="book-card-body">
        <span class="book-card-category">${book.category || book.categories[0] || 'Umum'}</span>
        <h3 class="book-card-title" title="${book.title}">${book.title}</h3>
        <p class="book-card-author">${book.authors.join(', ')}</p>
        <div class="book-card-rating" data-rating-for="${book.id}"></div>
        <div class="book-card-footer">
          <span class="book-card-price">${formatRupiah(book.price)}</span>
          <a href="book-detail.html?id=${encodeURIComponent(book.id)}" class="btn btn-primary book-card-btn">Detail</a>
        </div>
      </div>
    </article>
  `).join('');

  // Isi rating tiap kartu dari satu panggilan batch.
  fillCardRatings(booksGrid);
}

/**
 * Memeriksa apakah buku cocok dengan kata kunci pencarian.
 * - Judul buku: case-insensitive
 * - Penulis: case-insensitive
 */
function matchesSearch(book, searchTerm) {
  if (!searchTerm) return true;

  const term = searchTerm.toLowerCase();

  // 1. Judul buku — case-insensitive
  const matchTitle = (typeof book.title === "string" && book.title.toLowerCase().includes(term)) ||
                     (typeof book.subtitle === "string" && book.subtitle.toLowerCase().includes(term));

  // 2. Penulis — case-insensitive
  const matchAuthor = Array.isArray(book.authors)
    ? book.authors.some(author => typeof author === "string" && author.toLowerCase().includes(term))
    : (typeof book.authors === "string" && book.authors.toLowerCase().includes(term));

  return matchTitle || matchAuthor;
}

function applyClientFilters() {
  let filtered = [...allBooks];

  const searchTerm = searchInput.value.trim();
  if (searchTerm) {
    filtered = filtered.filter(b => matchesSearch(b, searchTerm));
  }

  const minPrice = parseFloat(minPriceInput.value);
  if (!isNaN(minPrice) && minPrice >= 0) {
    filtered = filtered.filter(b => b.price >= minPrice);
  }

  const maxPrice = parseFloat(maxPriceInput.value);
  if (!isNaN(maxPrice) && maxPrice >= 0) {
    filtered = filtered.filter(b => b.price <= maxPrice);
  }

  const sortMode = sortSelect.value;
  if (sortMode === 'price-asc') {
    filtered.sort((a, b) => a.price - b.price);
  } else if (sortMode === 'price-desc') {
    filtered.sort((a, b) => b.price - a.price);
  } else if (sortMode === 'title-asc') {
    filtered.sort((a, b) => a.title.localeCompare(b.title));
  }

  if (filtered.length === 0 && searchTerm) {
    // Tidak ada yang cocok di buku yang sudah dimuat. Kalau server
    // belum menjawab untuk kata kunci ini, tampilkan skeleton
    // (loading) — bukan "tidak ditemukan". Hasilnya bisa jadi ada
    // di server tapi belum sampai; "tidak ditemukan" hanya tampil
    // kalau server sudah menjawab untuk kata kunci yang sama.
    if (searchTerm !== lastServerQuery) {
      renderLoading();
      return;
    }
    renderEmpty(`Tidak ada buku yang sesuai dengan pencarian "${searchTerm}". Coba gunakan kata kunci yang berbeda.`);
    return;
  }

  renderBooks(filtered);
}

async function loadBooksFromApi() {
  const searchTerm = searchInput.value.trim();
  const checkedCategory = document.querySelector('input[name="category"]:checked')?.value || '';

  // query hanya dikirim saat user mengetik sesuatu di search bar.
  // Saat "Semua Kategori" tanpa search → fetchBooks handle sendiri (parallel fetch).
  // Saat kategori spesifik dipilih tanpa search → query = nama kategori.
  const query = searchTerm || (checkedCategory ? checkedCategory : '');

  // Tandai request ini; kalau user mengetik lagi sebelum fetch
  // selesai, request yang lebih baru akan menaikkan searchSeq dan
  // jawaban request ini dibuang di bawah.
  const mySeq = ++searchSeq;

  if (allBooks.length === 0) {
    renderLoading();
  }

  try {
    const [books, managed] = await Promise.all([
      fetchBooks({ query, category: checkedCategory, maxResults: 24 }),
      getManagedBooks(),
    ]);
    // Abaikan jawaban basi: user sudah mengetik kata kunci baru
    // (atau ganti kategori) sesudah request ini dikirim.
    if (mySeq !== searchSeq || searchInput.value.trim() !== searchTerm) return;

    lastServerQuery = searchTerm;
    // Terapkan kelola admin: buang buku yang disembunyikan, timpa
    // field yang di-override, tambahkan buku lokal.
    const mergedBooks = applyManagedBooks(books, managed, { query: searchTerm, category: checkedCategory });
    if (mergedBooks.length > 0) {
      if (!searchTerm && !checkedCategory) {
        masterBooks = mergedBooks;
      } else {
        const newIds = new Set(mergedBooks.map(b => b.id));
        masterBooks = [...mergedBooks, ...masterBooks.filter(b => !newIds.has(b.id))];
      }
      allBooks = mergedBooks;
      try { sessionStorage.setItem('tokobuku_cached_books', JSON.stringify(masterBooks)); } catch (e) {}
    } else if (checkedCategory && !searchTerm) {
      // Kategori dipilih (tanpa kata kunci) tapi server tidak
      // mengembalikan buku: JANGAN tampilkan buku lama dari kategori
      // lain — itu yang membuat kategori terlihat salah (mis. History
      // menampilkan buku pemrograman). Tampilkan kosong saja.
      // Kalau sedang mencari (ada kata kunci), fallback ke masterBooks
      // tetap dipakai supaya pencarian lokal tetap jalan (PR #12).
      allBooks = [];
    } else {
      // Jika API Open Library tidak menemukan buku,
      // gunakan masterBooks agar pencarian tetap mencocokkan buku yang ada
      allBooks = [...masterBooks];
    }
    applyClientFilters();
  } catch (error) {
    // Sama: jawaban error dari request basi tidak boleh menimpa
    // hasil request yang lebih baru.
    if (mySeq !== searchSeq || searchInput.value.trim() !== searchTerm) return;

    // Server gagal menjawab untuk kata kunci ini — jangan biarkan
    // skeleton menggantung: tandai sudah dijawab supaya filter lokal
    // boleh menampilkan "tidak ditemukan" kalau memang tidak ada
    // yang cocok di cache.
    lastServerQuery = searchTerm;
    if (checkedCategory && !searchTerm) {
      // Kategori dipilih (tanpa kata kunci) tapi server gagal menjawab:
      // jangan tampilkan buku lama kategori lain. Tampilkan error +
      // tombol coba lagi. Kalau sedang mencari, fallback ke buku lama
      // tetap dipakai supaya pencarian lokal tetap jalan (PR #12).
      renderError();
    } else if (allBooks.length > 0 || masterBooks.length > 0) {
      if (allBooks.length === 0) allBooks = [...masterBooks];
      applyClientFilters();
    } else {
      renderError();
    }
  }
}

// Event Listeners
searchInput.addEventListener('input', () => {
  if (allBooks.length === 0 && masterBooks.length > 0) {
    allBooks = [...masterBooks];
  }
  applyClientFilters();
  clearTimeout(debounceTimer);
  debounceTimer = setTimeout(() => {
    loadBooksFromApi();
  }, 400);
});

categoryFilterGroup?.addEventListener('change', () => {
  // Pindah kategori = daftar baru: kosongkan pencarian supaya yang
  // tampil murni buku kategori itu (kalau tidak, kata kunci lama
  // yang menang dan hasilnya bukan kategori yang ditekan), batalkan
  // debounce pencarian yang masih menunggu, lalu tampilkan skeleton
  // selagi fetch jalan — jangan biarkan buku kategori lama diam
  // di layar seolah-olah itu hasilnya.
  searchInput.value = '';
  clearTimeout(debounceTimer);
  renderLoading();
  loadBooksFromApi();
});

sortSelect?.addEventListener('change', () => {
  applyClientFilters();
});

applyPriceFilterBtn?.addEventListener('click', () => {
  applyClientFilters();
});

resetFilterBtn?.addEventListener('click', () => {
  searchInput.value = '';
  minPriceInput.value = '';
  maxPriceInput.value = '';
  sortSelect.value = 'default';
  const defaultRadio = document.querySelector('input[name="category"][value=""]');
  if (defaultRadio) defaultRadio.checked = true;
  try { sessionStorage.removeItem('tokobuku_active_category'); } catch (e) {}
  renderLoading();
  loadBooksFromApi();
});

// Restore kategori yang terakhir dipilih dari sessionStorage
try {
  const savedCategory = sessionStorage.getItem('tokobuku_active_category') || '';
  const targetRadio = document.querySelector(`input[name="category"][value="${savedCategory}"]`);
  if (targetRadio) targetRadio.checked = true;
} catch (e) {}

// Simpan kategori aktif ke sessionStorage setiap kali berubah
categoryFilterGroup?.addEventListener('change', () => {
  const activeCategory = document.querySelector('input[name="category"]:checked')?.value || '';
  try { sessionStorage.setItem('tokobuku_active_category', activeCategory); } catch (e) {}
});

// Initial Setup
initNavbarAuth();
initMobileNav();
loadBooksFromApi();
