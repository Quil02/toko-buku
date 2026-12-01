import { initMobileNav } from '../utils/mobileNav.js';
import { fetchBookById, getManagedBooks } from '../api/bookApi.js';
import { addToWishlist, isInWishlist, removeFromWishlist } from '../api/wishlistApi.js';
import { addToCart, isInCart } from '../api/cartApi.js';
import { isPurchased, formatDate } from '../api/paymentApi.js';
import { getBookRatings, submitRating, deleteRating } from '../api/ratingApi.js';
import { getUser, isAuthenticated, isGuest, clearAuth, redirectIfAdmin } from '../utils/authStorage.js';

// Admin tidak boleh di halaman ini
redirectIfAdmin();

const breadcrumbTitle   = document.getElementById('breadcrumbTitle');
const bookDetailWrapper = document.getElementById('bookDetailWrapper');
const authNavContainer  = document.getElementById('authNavContainer');

function formatRupiah(amount) {
  return new Intl.NumberFormat('id-ID', {
    style: 'currency',
    currency: 'IDR',
    maximumFractionDigits: 0
  }).format(amount);
}

function buildCheckoutUrl(book) {
  const params = new URLSearchParams({
    id: book.id,
    title: book.title,
    author: Array.isArray(book.authors) ? book.authors[0] : book.authors,
    thumbnail: book.thumbnail,
    price: book.price,
  });
  return `checkout.html?${params.toString()}`;
}

function initNavbarAuth() {
  const navEl = document.querySelector('.navbar-nav');
  if (navEl) {
    if (isAuthenticated() && !isGuest()) {
      navEl.innerHTML = `
        <a href="index.html" class="nav-link">Katalog</a>
        <a href="cart.html" class="nav-link">Keranjang</a>
        <a href="library.html" class="nav-link">Perpustakaan</a>
        <a href="wishlist.html" class="nav-link">Wishlist</a>
        <a href="history.html" class="nav-link">Riwayat Pembelian</a>
      `;
    } else {
      navEl.innerHTML = `
        <a href="index.html" class="nav-link">Katalog</a>
      `;
    }
  }

  if (!authNavContainer) return;

  if (isAuthenticated() && !isGuest()) {
    const user = getUser();
    const displayName = user?.fullName || user?.email || 'Akun Saya';
    authNavContainer.innerHTML = `
      <span style="font-size: 0.9rem; font-weight: 600; color: var(--text-muted);">Halo, ${displayName}</span>
      <button class="btn btn-outline" id="btnLogout" style="padding: 0.4rem 0.8rem; font-size: 0.85rem;">Keluar</button>
    `;
    document.getElementById('btnLogout')?.addEventListener('click', () => {
      clearAuth();
      window.location.href = 'index.html';
    });
  } else {
    authNavContainer.innerHTML = `
      <a href="login.html" class="btn btn-outline">Masuk</a>
      <a href="register.html" class="btn btn-primary">Daftar</a>
    `;
  }
}

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Bintang 1-5 sebagai teks (★ terisi, ☆ kosong).
 * Dipakai di ringkasan dan daftar ulasan.
 */
function starsString(rating) {
  const filled = Math.max(0, Math.min(5, Math.round(rating || 0)));
  return '★'.repeat(filled) + '☆'.repeat(5 - filled);
}

/**
 * Isi ringkasan rating di kolom info + bagian ulasan di bawah detail.
 * Form hanya tampil untuk pembeli buku; yang belum beli atau belum
 * login hanya melihat ringkasan, daftar ulasan, dan catatan.
 */
async function renderReviews(book) {
  const summaryEl = document.getElementById('ratingSummary');
  const sectionEl = document.getElementById('reviewsSection');
  if (!summaryEl || !sectionEl) return;

  const data = await getBookRatings(book.id);

  // --- Ringkasan di kolom info ---
  if (data.count === 0) {
    summaryEl.textContent = 'Belum ada penilaian';
  } else {
    const averageId = Number(data.average).toFixed(1).replace('.', ',');
    summaryEl.innerHTML = `
      <span class="rating-stars">${starsString(data.average)}</span>
      <strong>${averageId}</strong>
      <span>· ${data.count} penilaian</span>
    `;
  }

  // --- Sebaran bintang ---
  const bars = [5, 4, 3, 2, 1].map((star) => {
    const n = data.distribution[star] || 0;
    const pct = data.count > 0 ? Math.round((n / data.count) * 100) : 0;
    return `
      <div class="rating-bar-row">
        <span class="rating-bar-label">${star}★</span>
        <div class="rating-bar-track"><div class="rating-bar-fill" style="width: ${pct}%"></div></div>
        <span class="rating-bar-count">${n}</span>
      </div>
    `;
  }).join('');

  // --- Daftar ulasan ---
  const list = data.ratings.length === 0
    ? '<p class="reviews-empty">Belum ada ulasan. Jadilah yang pertama memberi rating!</p>'
    : data.ratings.map((review) => `
      <div class="review-item">
        <div class="review-item-header">
          <span class="review-item-user">${escapeHtml(review.userName)}</span>
          <span class="review-item-date">${formatDate(review.createdAt)}</span>
        </div>
        <div class="review-item-rating">${starsString(review.rating)}</div>
        ${review.comment ? `<div class="review-item-comment">${escapeHtml(review.comment)}</div>` : ''}
      </div>
    `).join('');

  // --- Form / catatan ---
  const isUserLoggedIn = isAuthenticated() && !isGuest();
  const alreadyPurchased = isUserLoggedIn ? await isPurchased(book.id) : false;
  let formHtml = '';
  if (!isUserLoggedIn) {
    formHtml = `
      <p class="review-note">Masuk dulu untuk memberi rating.
        <a href="login.html?redirect=${encodeURIComponent(window.location.href)}">Masuk</a>
      </p>
    `;
  } else if (!alreadyPurchased) {
    formHtml = '<p class="review-note">Beli buku ini dulu untuk memberi rating.</p>';
  } else {
    const myRating = data.myRating;
    formHtml = `
      <div class="review-form-container">
        <div class="review-form-title">${myRating ? 'Rating Kamu' : 'Beri Rating'}</div>
        <div class="star-rating-input" id="starInput">
          ${[1, 2, 3, 4, 5].map((n) => `<span class="star" data-value="${n}">★</span>`).join('')}
        </div>
        <textarea id="reviewComment" class="review-comment-input" maxlength="1000"
          placeholder="Tulis ulasanmu (opsional)...">${myRating?.comment ? escapeHtml(myRating.comment) : ''}</textarea>
        <p class="review-error hidden" id="reviewError"></p>
        <div class="review-form-actions">
          <button class="btn btn-primary" id="btnSubmitRating">${myRating ? 'Perbarui Rating' : 'Kirim Rating'}</button>
          ${myRating ? '<button class="btn btn-outline" id="btnDeleteRating">Hapus Rating</button>' : ''}
        </div>
      </div>
    `;
  }

  sectionEl.innerHTML = `
    <div class="reviews-header"><h3>Ulasan Pembeli</h3></div>
    <div class="rating-bars">${bars}</div>
    <div class="reviews-list">${list}</div>
    ${formHtml}
  `;

  // --- Pasang interaksi form (kalau tampil) ---
  const starInput = document.getElementById('starInput');
  if (!starInput) return;

  let selectedRating = data.myRating?.rating || 0;
  const stars = [...starInput.querySelectorAll('.star')];
  const paintStars = (n) => {
    stars.forEach((star) => {
      star.classList.toggle('active', Number(star.dataset.value) <= n);
    });
  };
  paintStars(selectedRating);
  stars.forEach((star) => {
    star.addEventListener('click', () => {
      selectedRating = Number(star.dataset.value);
      paintStars(selectedRating);
    });
    star.addEventListener('mouseenter', () => {
      stars.forEach((s) => {
        s.classList.toggle('hovered', Number(s.dataset.value) <= Number(star.dataset.value));
      });
    });
    star.addEventListener('mouseleave', () => {
      stars.forEach((s) => s.classList.remove('hovered'));
    });
  });

  const errorEl = document.getElementById('reviewError');
  const btnSubmit = document.getElementById('btnSubmitRating');
  btnSubmit?.addEventListener('click', async () => {
    if (!selectedRating) {
      errorEl.textContent = 'Pilih dulu bintangnya (1-5).';
      errorEl.classList.remove('hidden');
      return;
    }
    btnSubmit.disabled = true;
    try {
      const comment = document.getElementById('reviewComment')?.value.trim() || '';
      await submitRating(book.id, { rating: selectedRating, comment });
      await renderReviews(book);
    } catch (error) {
      errorEl.textContent = error.message || 'Gagal menyimpan rating.';
      errorEl.classList.remove('hidden');
      btnSubmit.disabled = false;
    }
  });

  document.getElementById('btnDeleteRating')?.addEventListener('click', async () => {
    if (!window.confirm('Hapus rating kamu untuk buku ini?')) return;
    try {
      await deleteRating(book.id);
      await renderReviews(book);
    } catch (error) {
      errorEl.textContent = error.message || 'Gagal menghapus rating.';
      errorEl.classList.remove('hidden');
    }
  });
}

/**
 * Skeleton layout — meniru struktur book-detail-main
 */
function renderDetailSkeleton() {
  bookDetailWrapper.innerHTML = `
    <div class="book-detail-skeleton" aria-hidden="true">
      <div class="skeleton sk-cover-wrap"></div>
      <div class="sk-info">
        <div class="skeleton sk-badge"></div>
        <div class="skeleton sk-title"></div>
        <div class="skeleton sk-title-2"></div>
        <div class="skeleton sk-author"></div>
        <div class="skeleton sk-price"></div>
        <div class="skeleton sk-desc"></div>
        <div class="skeleton sk-desc-2"></div>
        <div class="skeleton sk-desc-3"></div>
        <div class="sk-actions">
          <div class="skeleton sk-action-btn"></div>
          <div class="skeleton sk-action-btn"></div>
          <div class="skeleton sk-action-btn"></div>
        </div>
      </div>
    </div>
  `;
}

async function loadBookDetail() {
  const urlParams = new URLSearchParams(window.location.search);
  const bookId = urlParams.get('id');

  if (!bookId) {
    breadcrumbTitle.textContent = 'Buku Tidak Ditemukan';
    bookDetailWrapper.innerHTML = `
      <div class="catalog-state">
        <div class="catalog-state-icon">⚠️</div>
        <h3 class="catalog-state-title">ID Buku Tidak Valid</h3>
        <p class="catalog-state-desc">Silakan kembali ke halaman <a href="index.html" style="color: var(--primary);">Katalog</a> dan pilih buku yang diinginkan.</p>
      </div>
    `;
    return;
  }

  renderDetailSkeleton();

  try {
    const managed = await getManagedBooks();

    // Buku yang disembunyikan admin: detailnya tidak bisa dibuka.
    if ((managed.hidden || []).includes(bookId)) {
      breadcrumbTitle.textContent = 'Buku Tidak Tersedia';
      bookDetailWrapper.innerHTML = `
        <div class="catalog-state">
          <div class="catalog-state-icon">📖</div>
          <h3 class="catalog-state-title">Buku Tidak Tersedia</h3>
          <p class="catalog-state-desc">Buku ini sudah tidak tersedia di toko.</p>
        </div>
      `;
      return;
    }

    // Buku lokal admin: datanya langsung dari backend, bukan Open Library.
    const localBook = (managed.local || []).find(b => b.id === bookId);
    let book;
    if (localBook) {
      book = localBook;
    } else {
      book = await fetchBookById(bookId);
      // Terapkan override admin (judul, harga, deskripsi, dst).
      const override = (managed.overrides || {})[bookId];
      if (override) book = { ...book, ...override };
    }

    try {
      const cached = JSON.parse(sessionStorage.getItem('tokobuku_cached_books') || '[]');
      const idx = cached.findIndex(b => b.id === book.id);
      if (idx >= 0) {
        cached[idx] = { ...cached[idx], ...book };
      } else {
        cached.push(book);
      }
      sessionStorage.setItem('tokobuku_cached_books', JSON.stringify(cached));
    } catch (e) {}

    breadcrumbTitle.textContent = book.title;
    document.title = `${book.title} - TokoBuku`;

    const isUserLoggedIn    = isAuthenticated() && !isGuest();
    const alreadyInWishlist = await isInWishlist(book.id);
    const alreadyInCart     = await isInCart(book.id);
    const alreadyPurchased  = isUserLoggedIn ? await isPurchased(book.id) : false;
    const checkoutUrl       = buildCheckoutUrl(book);

    // URL ke Open Library untuk baca buku yang sudah dibeli.
    // Buku lokal tidak punya halaman Open Library — tidak ada
    // tombol Baca untuknya.
    const isLocalBook = String(book.id).startsWith('local-');
    const cleanId  = String(book.id).replace(/^\/works\//, '').replace(/^\//, '');
    const readUrl  = `https://openlibrary.org/works/${encodeURIComponent(cleanId)}`;

    const cartBtnLabel = alreadyInCart ? '✅ Sudah di Keranjang' : '🛒 Tambah ke Keranjang';

    bookDetailWrapper.innerHTML = `
      <section class="book-detail-main" style="animation: fadeInUp 0.35s ease both;">
        <div class="book-detail-cover-area">
          <div class="book-detail-cover-wrap">
            <img src="${book.thumbnail}" alt="${book.title}" class="book-detail-cover" onerror="this.src='https://images.unsplash.com/photo-1544716278-ca5e3f4abd8c?w=400&auto=format&fit=crop&q=80'">
          </div>
        </div>

        <div class="book-detail-info">
          <span class="book-detail-category-badge">${book.categories.join(', ')}</span>
          <h1 class="book-detail-title">${book.title}</h1>
          <p class="book-detail-authors">Oleh: <strong>${book.authors.join(', ')}</strong></p>

          <div class="book-detail-rating-summary" id="ratingSummary">Memuat penilaian...</div>

          <div class="book-detail-price">
            ${formatRupiah(book.price)}
          </div>

          <div class="book-detail-actions">
            ${isUserLoggedIn
              ? alreadyPurchased
                ? `${isLocalBook ? '' : `<a href="${readUrl}" target="_blank" rel="noopener" class="btn btn-primary btn-action-buy">📖 Baca Buku</a>`}
                   <span class="purchased-badge">✅ Sudah Dibeli</span>
                   <button class="btn btn-outline btn-action-wishlist ${alreadyInWishlist ? 'in-wishlist' : ''}" id="btnWishlist">
                     ${alreadyInWishlist ? '❤️ Sudah di Wishlist' : '🤍 Tambah ke Wishlist'}
                   </button>`
                : `<a href="${checkoutUrl}" class="btn btn-primary btn-action-buy" id="btnBuyNow">⚡ Beli Langsung</a>
                   <button class="btn btn-outline btn-action-cart ${alreadyInCart ? 'in-cart' : ''}" id="btnAddToCart">
                     ${cartBtnLabel}
                   </button>
                   <button class="btn btn-outline btn-action-wishlist ${alreadyInWishlist ? 'in-wishlist' : ''}" id="btnWishlist">
                     ${alreadyInWishlist ? '❤️ Sudah di Wishlist' : '🤍 Tambah ke Wishlist'}
                   </button>`
              : `<a href="login.html?redirect=${encodeURIComponent(checkoutUrl)}" class="btn btn-primary btn-action-buy" id="btnBuyNow" title="Diperlukan login terlebih dahulu untuk menggunakan tombol ini">⚡ Beli Langsung</a>
                 <a href="login.html?redirect=${encodeURIComponent(window.location.href)}" class="btn btn-outline btn-action-cart" id="btnAddToCart" title="Diperlukan login terlebih dahulu untuk menggunakan tombol ini">🛒 Tambah ke Keranjang</a>
                 <a href="login.html?redirect=${encodeURIComponent(window.location.href)}" class="btn btn-outline btn-action-wishlist" id="btnWishlist" title="Diperlukan login terlebih dahulu untuk menggunakan tombol ini">🤍 Tambah ke Wishlist</a>`
            }
          </div>

          <div class="book-metadata-grid">
            <div class="metadata-item">
              <span class="metadata-label">Penerbit</span>
              <span class="metadata-value">${book.publisher}</span>
            </div>
            <div class="metadata-item">
              <span class="metadata-label">Tahun Terbit</span>
              <span class="metadata-value">${book.publishedDate}</span>
            </div>
            <div class="metadata-item">
              <span class="metadata-label">Halaman</span>
              <span class="metadata-value">${book.pageCount ? book.pageCount + ' Hlm' : 'N/A'}</span>
            </div>
            <div class="metadata-item">
              <span class="metadata-label">ISBN</span>
              <span class="metadata-value">${book.isbn || 'N/A'}</span>
            </div>
          </div>

          <div class="book-synopsis">
            <h3 class="book-synopsis-title">Sinopsis Buku</h3>
            <div class="book-synopsis-text">${book.description}</div>
          </div>
        </div>
      </section>

      <section class="reviews-section" id="reviewsSection"></section>
    `;

    if (isUserLoggedIn) {
      let inCart = alreadyInCart;

      if (!alreadyPurchased) {
        const btnAddToCart = document.getElementById('btnAddToCart');
        btnAddToCart?.addEventListener('click', async () => {
          if (inCart) {
            window.location.href = 'cart.html';
            return;
          }

          btnAddToCart.disabled = true;
          try {
            const added = await addToCart(book);
            if (added) {
              inCart = true;
              btnAddToCart.textContent = '✅ Sudah di Keranjang';
              btnAddToCart.classList.add('in-cart');
            }
          } catch (error) {
            console.error('Gagal menambahkan ke keranjang:', error);
          } finally {
            btnAddToCart.disabled = false;
          }
        });
      }

      const btnWishlist = document.getElementById('btnWishlist');
      btnWishlist?.addEventListener('click', async () => {
        btnWishlist.disabled = true;
        try {
          const inWishlist = await isInWishlist(book.id);
          if (inWishlist) {
            await removeFromWishlist(book.id);
            btnWishlist.textContent = '🤍 Tambah ke Wishlist';
            btnWishlist.classList.remove('in-wishlist');
          } else {
            const added = await addToWishlist(book);
            if (added) {
              btnWishlist.textContent = '❤️ Sudah di Wishlist';
              btnWishlist.classList.add('in-wishlist');
            }
          }
        } catch (error) {
          console.error('Gagal memperbarui wishlist:', error);
        } finally {
          btnWishlist.disabled = false;
        }
      });
    }

    // Ringkasan + ulasan (publik — jalan untuk tamu maupun pembeli).
    await renderReviews(book);

  } catch (error) {
    breadcrumbTitle.textContent = 'Kesalahan';
    bookDetailWrapper.innerHTML = `
      <div class="catalog-state">
        <div class="catalog-state-icon">⚠️</div>
        <h3 class="catalog-state-title">Gagal Memuat Buku</h3>
        <p class="catalog-state-desc">Tidak dapat mengambil data buku dari Open Library API.</p>
      </div>
    `;
  }
}

initNavbarAuth();
initMobileNav();
loadBookDetail();
