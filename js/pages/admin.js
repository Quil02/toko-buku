import { getUser, isAuthenticated, isGuest, clearAuth } from '../utils/authStorage.js';
import { initMobileNav } from '../utils/mobileNav.js';
import { getAdminStats, getAllTransactions, getAllUsers, banUser, unbanUser, getAdminBooks, createAdminBook, updateAdminBook, deleteAdminBook } from '../api/adminApi.js';
import { fetchBooks, fetchBookById } from '../api/bookApi.js';

// ----------------------------------------------------------------
// Helpers
// ----------------------------------------------------------------
function escapeHtml(value) {
    return String(value ?? '').replace(/[&<>"']/g, (char) => ({
        '&': '&amp;',
        '<': '&lt;',
        '>': '&gt;',
        '"': '&quot;',
        "'": '&#39;'
    })[char]);
}

function formatRupiah(amount) {
    return 'Rp ' + Number(amount || 0).toLocaleString('id-ID');
}

function formatDate(isoString) {
    if (!isoString) return '-';
    try {
        return new Date(isoString).toLocaleDateString('id-ID', {
            day: '2-digit', month: 'short', year: 'numeric',
            hour: '2-digit', minute: '2-digit'
        });
    } catch {
        return escapeHtml(isoString);
    }
}

function formatPaymentMethod(method) {
    const map = {
        'bank_transfer': 'Transfer Bank',
        'e_wallet': 'E-Wallet',
        'virtual_account': 'Virtual Account',
        'credit_card': 'Kartu Kredit',
    };
    return map[method] || method || '-';
}

// ----------------------------------------------------------------
// Navbar auth (pola sama seperti halaman lain)
// ----------------------------------------------------------------
const authNavContainer = document.getElementById('authNavContainer');

function initNavbarAuth() {
    if (!authNavContainer) return;

    if (isAuthenticated()) {
        const user = getUser();
        const displayName = escapeHtml(user?.fullName || user?.email || 'Admin');
        authNavContainer.innerHTML = `
            <span style="font-size: 0.85rem; font-weight: 600; color: var(--primary); background: var(--primary-subtle); padding: 0.2rem 0.6rem; border-radius: 20px;">🛡️ Admin</span>
            <span style="font-size: 0.9rem; font-weight: 600; color: var(--text-muted);">${displayName}</span>
            <button class="btn btn-outline" id="btnLogout" style="padding: 0.4rem 0.8rem; font-size: 0.85rem;">Keluar</button>
        `;
        document.getElementById('btnLogout')?.addEventListener('click', () => {
            clearAuth();
            window.location.href = 'login.html';
        });
    }
}

// ----------------------------------------------------------------
// Guard: hanya admin yang boleh masuk
// Cek role dari server karena localStorage lama mungkin tidak punya field role
// ----------------------------------------------------------------
const accessDeniedEl = document.getElementById('accessDenied');
const adminContentEl = document.getElementById('adminContent');

async function checkAdminAccess() {
    if (!isAuthenticated() || isGuest()) {
        window.location.href = 'login.html';
        return { ok: false };
    }

    // Coba ambil role dari localStorage dulu
    const user = getUser();
    if (user && user.role === 'admin') {
        adminContentEl.style.display = 'block';
        return { ok: true, prefetchedStats: null };
    }

    // Jika role tidak ada / bukan admin di localStorage,
    // verifikasi langsung ke server via endpoint stats (hanya admin yang bisa akses)
    try {
        const stats = await getAdminStats();
        // Jika berhasil → memang admin, tampilkan konten
        adminContentEl.style.display = 'block';
        return { ok: true, prefetchedStats: stats };
    } catch (err) {
        // 401 = tidak login, 403 = bukan admin
        accessDeniedEl.style.display = 'block';
        return { ok: false };
    }
}

// ----------------------------------------------------------------
// Load & render stats
// ----------------------------------------------------------------
async function loadStats(prefetchedStats = null) {
    try {
        const stats = prefetchedStats || await getAdminStats();
        document.getElementById('totalUsers').textContent = Number(stats.totalUsers || 0).toLocaleString('id-ID');
        document.getElementById('bannedUsers').textContent = Number(stats.bannedUsers || 0).toLocaleString('id-ID');
        document.getElementById('totalTransactions').textContent = Number(stats.totalTransactions || 0).toLocaleString('id-ID');
        document.getElementById('totalRevenue').textContent = formatRupiah(stats.totalRevenue);
        document.getElementById('avgTransaction').textContent = formatRupiah(stats.avgTransaction);
        document.getElementById('transactionsLast7Days').textContent = Number(stats.last7Days?.transactions || 0).toLocaleString('id-ID');
        document.getElementById('revenueLast7Days').textContent = formatRupiah(stats.last7Days?.revenue);

        const tbody = document.getElementById('topBooksTable');
        if (!stats.topBooks || stats.topBooks.length === 0) {
            tbody.innerHTML = '<tr><td colspan="3" class="table-empty">Belum ada data penjualan.</td></tr>';
            return;
        }

        tbody.innerHTML = stats.topBooks.map((book, i) => `
            <tr>
                <td>
                    <span class="rank-badge">#${i + 1}</span>
                    <span class="book-title-cell">${escapeHtml(book.title || 'Judul Tidak Diketahui')}</span>
                </td>
                <td style="text-align: center;">
                    <strong>${Number(book.count) || 0}</strong> buku
                </td>
                <td style="text-align: right;">${formatRupiah(book.revenue)}</td>
            </tr>
        `).join('');
    } catch (err) {
        console.error('Gagal memuat statistik:', err);
    }
}

// ----------------------------------------------------------------
// Load & render all transactions
// ----------------------------------------------------------------
let allTransactionsData = [];
let filteredTransactionsData = [];

async function loadTransactions() {
    const tbody = document.getElementById('transactionsTable');
    try {
        allTransactionsData = await getAllTransactions();
        renderTransactions(allTransactionsData);
    } catch (err) {
        tbody.innerHTML = `<tr><td colspan="7" class="table-empty" style="color:var(--error,#dc2626);">Gagal memuat transaksi: ${escapeHtml(err.message)}</td></tr>`;
    }
}

function renderTransactions(list) {
    filteredTransactionsData = list; // simpan list yang sedang ditampilkan
    const tbody = document.getElementById('transactionsTable');

    if (!list || list.length === 0) {
        tbody.innerHTML = '<tr><td colspan="7" class="table-empty">Belum ada transaksi.</td></tr>';
        return;
    }

    tbody.innerHTML = list.map((tx, i) => `
        <tr>
            <td>
                <code class="tx-id">${escapeHtml(tx.id)}</code>
            </td>
            <td>
                <div class="user-cell">
                    <strong>${escapeHtml(tx.user?.fullName || tx.buyer?.name || '-')}</strong>
                    <small>${escapeHtml(tx.user?.email || tx.buyer?.email || '')}</small>
                </div>
            </td>
            <td style="text-align: center;">${Number(tx.itemCount) || 0} judul</td>
            <td style="text-align: right;"><strong>${formatRupiah(tx.total)}</strong></td>
            <td><span class="method-badge">${escapeHtml(formatPaymentMethod(tx.paymentMethod))}</span></td>
            <td class="date-cell">${formatDate(tx.createdAt)}</td>
            <td style="text-align: center;">
                <button class="btn btn-outline btn-sm" data-tx-index="${i}">👁️</button>
            </td>
        </tr>
    `).join('');
}

// Event delegation untuk tombol detail — hindari onclick inline
document.getElementById('transactionsTable')?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-tx-index]');
    if (!btn) return;
    const idx = parseInt(btn.dataset.txIndex, 10);
    const tx = filteredTransactionsData[idx]; // pakai list yang sedang ditampilkan
    if (tx) showTransactionDetail(tx);
});

// Detail modal
function showTransactionDetail(tx) {
    const modal = document.getElementById('transactionModal');
    const detailEl = document.getElementById('transactionDetail');

    const itemsHtml = (tx.items || []).map(item => `
        <div class="detail-item">
            <span class="detail-item-title">${escapeHtml(item.title || 'Judul Tidak Diketahui')}</span>
            <span class="detail-item-price">${formatRupiah(item.price ?? item.subtotal)}</span>
        </div>
    `).join('');

    detailEl.innerHTML = `
        <div class="detail-row">
            <span class="detail-label">ID Transaksi</span>
            <code>${escapeHtml(tx.id)}</code>
        </div>
        <div class="detail-row">
            <span class="detail-label">Pengguna</span>
            <span>${escapeHtml(tx.user?.fullName || '-')} &lt;${escapeHtml(tx.user?.email || '-')}&gt;</span>
        </div>
        <div class="detail-row">
            <span class="detail-label">Pembeli</span>
            <span>${escapeHtml(tx.buyer?.name || '-')} &lt;${escapeHtml(tx.buyer?.email || '-')}&gt;</span>
        </div>
        <div class="detail-row">
            <span class="detail-label">Metode Pembayaran</span>
            <span>${escapeHtml(formatPaymentMethod(tx.paymentMethod))}</span>
        </div>
        <div class="detail-row">
            <span class="detail-label">Tanggal</span>
            <span>${formatDate(tx.createdAt)}</span>
        </div>
        <div class="detail-row">
            <span class="detail-label">Total</span>
            <strong>${formatRupiah(tx.total)}</strong>
        </div>
        <hr class="detail-divider">
        <h4 class="detail-items-header">Item (${Number(tx.itemCount) || 0} judul)</h4>
        <div class="detail-items">${itemsHtml}</div>
    `;

    modal.classList.add('active');
}

// Close modal
document.querySelector('.modal-close')?.addEventListener('click', () => {
    document.getElementById('transactionModal').classList.remove('active');
});
document.getElementById('transactionModal')?.addEventListener('click', (e) => {
    if (e.target.id === 'transactionModal') {
        e.target.classList.remove('active');
    }
});

// Search transactions
document.getElementById('searchTransaction')?.addEventListener('input', (e) => {
    const q = e.target.value.toLowerCase();
    const filtered = allTransactionsData.filter(tx =>
        tx.id.toLowerCase().includes(q) ||
        (tx.user?.fullName || '').toLowerCase().includes(q) ||
        (tx.user?.email || '').toLowerCase().includes(q) ||
        (tx.buyer?.name || '').toLowerCase().includes(q)
    );
    renderTransactions(filtered);
});

// ----------------------------------------------------------------
// Load & render all users
// ----------------------------------------------------------------
let allUsersData = [];

async function loadUsers() {
    const tbody = document.getElementById('usersTable');
    try {
        allUsersData = await getAllUsers();
        renderFilteredUsers();
    } catch (err) {
        tbody.innerHTML = `<tr><td colspan="6" class="table-empty" style="color:var(--error,#dc2626);">Gagal memuat pengguna: ${escapeHtml(err.message)}</td></tr>`;
    }
}

function renderUsers(list) {
    const tbody = document.getElementById('usersTable');

    if (!list || list.length === 0) {
        tbody.innerHTML = '<tr><td colspan="6" class="table-empty">Belum ada pengguna terdaftar.</td></tr>';
        return;
    }

    tbody.innerHTML = list.map(u => {
        const isActive = u.isActive !== false; // default true jika tidak ada
        const statusBadge = isActive
            ? `<span class="status-badge status-active">✅ Aktif</span>`
            : `<span class="status-badge status-banned">🚫 Dinonaktifkan</span>`;
        const userId = encodeURIComponent(u.id);
        const userName = escapeHtml(u.fullName || '-');
        const actionBtn = isActive
            ? `<button class="btn btn-danger btn-sm" data-action="ban" data-user-id="${userId}" data-user-name="${userName}">Nonaktifkan</button>`
            : `<button class="btn btn-outline btn-sm" data-action="unban" data-user-id="${userId}" data-user-name="${userName}">Aktifkan</button>`;

        return `
            <tr class="${isActive ? '' : 'row-banned'}">
                <td>
                    <div class="user-cell">
                        <div class="user-avatar" style="background: ${isActive ? 'var(--primary)' : 'var(--text-muted)'};">${escapeHtml((u.fullName || '?')[0].toUpperCase())}</div>
                        <strong>${escapeHtml(u.fullName || '-')}</strong>
                    </div>
                </td>
                <td>${escapeHtml(u.email || '-')}</td>
                <td style="text-align: center;">${statusBadge}</td>
                <td style="text-align: center;"><span class="count-badge">${u.transactionCount}</span></td>
                <td style="text-align: right;">${formatRupiah(u.totalSpent)}</td>
                <td style="text-align: center;">${actionBtn}</td>
            </tr>
        `;
    }).join('');
}

// Event delegation untuk tombol ban/unban
document.getElementById('usersTable')?.addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-action]');
    if (!btn) return;

    const action = btn.dataset.action;
    const userId = decodeURIComponent(btn.dataset.userId || '');
    const userName = btn.dataset.userName;
    const label = action === 'ban' ? 'nonaktifkan' : 'aktifkan kembali';

    if (!confirm(`Yakin ingin ${label} akun "${userName}"?`)) return;

    btn.disabled = true;
    btn.textContent = 'Memproses...';

    try {
        if (action === 'ban') {
            await banUser(userId);
        } else {
            await unbanUser(userId);
        }
        // Reload tabel pengguna dan statistik (jumlah akun nonaktif)
        await Promise.all([loadUsers(), loadStats()]);
    } catch (err) {
        alert(`Gagal: ${err.message}`);
        btn.disabled = false;
        btn.textContent = action === 'ban' ? 'Nonaktifkan' : 'Aktifkan';
    }
});

// Search users
function renderFilteredUsers() {
    const q = (document.getElementById('searchUser')?.value || '').toLowerCase().trim();
    if (!q) {
        renderUsers(allUsersData);
        return;
    }
    renderUsers(allUsersData.filter(u =>
        (u.fullName || '').toLowerCase().includes(q) ||
        (u.email || '').toLowerCase().includes(q)
    ));
}

document.getElementById('searchUser')?.addEventListener('input', renderFilteredUsers);

// ----------------------------------------------------------------
// Kelola buku (admin)
// - Buku Open Library: override field (judul/harga/dll) atau
//   sembunyikan. Field yang kosong memakai nilai Open Library.
// - Buku lokal: tersimpan penuh di database toko.
// Judul Open Library diambil terpisah (enrichment) karena tabel
// admin_books hanya menyimpan field yang di-override.
// ----------------------------------------------------------------
let allBooksData = [];
let olSearchResults = [];
let olSearchTimer = null;
let editingBookId = null;
let editingIsLocal = false;
let editingManaged = null; // baris kelola yang sedang diedit (null = baru)

async function loadBooks() {
    const tbody = document.getElementById('booksTable');
    try {
        allBooksData = await getAdminBooks();
        renderFilteredBooks();
        enrichManagedBooks();
    } catch (err) {
        tbody.innerHTML = `<tr><td colspan="5" class="table-empty" style="color:var(--error,#dc2626);">Gagal memuat buku: ${escapeHtml(err.message)}</td></tr>`;
    }
}

// Ambil judul/penulis Open Library untuk baris yang tidak menyimpan
// judul sendiri (override harga saja, atau sembunyi saja).
async function enrichManagedBooks() {
    let changed = false;
    for (const book of allBooksData) {
        if (book.is_local || book._ol) continue;
        try {
            book._ol = await fetchBookById(book.book_id);
            changed = true;
        } catch {
            // Biarkan baris tampil dengan book_id saja.
        }
    }
    if (changed) renderFilteredBooks();
}

function renderFilteredBooks() {
    const q = (document.getElementById('searchBook')?.value || '').toLowerCase().trim();
    if (!q) {
        renderBooks(allBooksData);
        return;
    }
    renderBooks(allBooksData.filter(b =>
        (b.title || b._ol?.title || '').toLowerCase().includes(q) ||
        (b.book_id || '').toLowerCase().includes(q) ||
        ((b.authors || b._ol?.authors || []).join(' ') || '').toLowerCase().includes(q)
    ));
}

function renderBooks(list) {
    const tbody = document.getElementById('booksTable');

    if (!list || list.length === 0) {
        tbody.innerHTML = '<tr><td colspan="5" class="table-empty">Belum ada buku yang dikelola. Cari buku di Open Library di atas, atau tambah buku sendiri.</td></tr>';
        return;
    }

    tbody.innerHTML = list.map(b => {
        const title = b.title || b._ol?.title || b.book_id;
        const authors = (b.authors || b._ol?.authors || []).join(', ') || '-';
        const category = b.category || b._ol?.category || '-';
        const price = b.price != null
            ? formatRupiah(b.price)
            : (b._ol?.price != null ? formatRupiah(b._ol.price) : '-');
        const status = b.is_hidden
            ? '<span class="status-badge status-banned">🚫 Disembunyikan</span>'
            : b.is_local
                ? '<span class="status-badge status-active">📚 Lokal</span>'
                : '<span class="status-badge">✏️ Override</span>';
        const thumb = b.thumbnail || b._ol?.thumbnail;
        const thumbHtml = thumb
            ? `<img src="${escapeHtml(thumb)}" alt="" class="book-thumb" onerror="this.style.display='none'">`
            : '';
        const bookId = escapeHtml(b.book_id);

        return `
            <tr>
                <td>
                    <div class="book-cell">
                        ${thumbHtml}
                        <div>
                            <strong>${escapeHtml(title)}</strong>
                            <small>${escapeHtml(authors)}</small>
                            <small class="book-id-cell">${bookId}</small>
                        </div>
                    </div>
                </td>
                <td>${escapeHtml(category)}</td>
                <td style="text-align: right;">${price}</td>
                <td style="text-align: center;">${status}</td>
                <td style="text-align: center; white-space: nowrap;">
                    <button class="btn btn-outline btn-sm" data-book-action="edit" data-book-id="${bookId}">Ubah</button>
                    <button class="btn btn-outline btn-sm" data-book-action="toggle-hide" data-book-id="${bookId}">${b.is_hidden ? 'Tampilkan' : 'Sembunyikan'}</button>
                    <button class="btn btn-danger btn-sm" data-book-action="delete" data-book-id="${bookId}">Hapus</button>
                </td>
            </tr>
        `;
    }).join('');
}

document.getElementById('searchBook')?.addEventListener('input', renderFilteredBooks);

// Aksi per baris: Ubah / Sembunyikan-Tampilkan / Hapus
document.getElementById('booksTable')?.addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-book-action]');
    if (!btn) return;
    const action = btn.dataset.bookAction;
    const bookId = btn.dataset.bookId;
    const managed = allBooksData.find(b => b.book_id === bookId);
    if (!managed) return;

    if (action === 'edit') {
        btn.disabled = true;
        try {
            const olBook = managed.is_local ? null : (managed._ol || await fetchBookById(bookId));
            openBookForm({ isLocal: managed.is_local, olBook, managed });
        } catch (err) {
            alert('Gagal memuat data buku: ' + err.message);
        } finally {
            btn.disabled = false;
        }
    } else if (action === 'toggle-hide') {
        btn.disabled = true;
        try {
            await updateAdminBook(bookId, { is_hidden: !managed.is_hidden });
            await loadBooks();
        } catch (err) {
            alert('Gagal: ' + err.message);
            btn.disabled = false;
        }
    } else if (action === 'delete') {
        const label = managed.is_local
            ? 'Buku lokal ini akan hilang dari katalog.'
            : 'Buku Open Library ini akan kembali normal.';
        const title = managed.title || managed._ol?.title || bookId;
        if (!confirm(`Hapus data kelola untuk "${title}"? ${label}`)) return;
        btn.disabled = true;
        try {
            await deleteAdminBook(bookId);
            await loadBooks();
        } catch (err) {
            alert('Gagal: ' + err.message);
            btn.disabled = false;
        }
    }
});

// ----------------------------------------------------------------
// Cari buku Open Library untuk dikelola
// ----------------------------------------------------------------
document.getElementById('searchOlBook')?.addEventListener('input', (e) => {
    clearTimeout(olSearchTimer);
    const q = e.target.value.trim();
    const resultsEl = document.getElementById('olSearchResults');
    if (q.length < 2) {
        resultsEl.innerHTML = '';
        olSearchResults = [];
        return;
    }
    olSearchTimer = setTimeout(async () => {
        try {
            const books = await fetchBooks({ query: q, maxResults: 8 });
            olSearchResults = books || [];
            renderOlSearchResults();
        } catch {
            resultsEl.innerHTML = '<p class="table-empty">Gagal mencari di Open Library.</p>';
        }
    }, 400);
});

function renderOlSearchResults() {
    const el = document.getElementById('olSearchResults');
    if (!olSearchResults.length) {
        el.innerHTML = '<p class="table-empty">Tidak ada buku yang cocok di Open Library.</p>';
        return;
    }
    el.innerHTML = olSearchResults.map((b, i) => `
        <div class="ol-result">
            <img src="${escapeHtml(b.thumbnail)}" alt="" class="book-thumb" onerror="this.style.display='none'">
            <div class="ol-result-info">
                <strong>${escapeHtml(b.title)}</strong>
                <small>${escapeHtml((b.authors || []).join(', '))} · ${escapeHtml(b.category || '')} · ${formatRupiah(b.price)}</small>
            </div>
            <button class="btn btn-outline btn-sm" data-ol-index="${i}">Kelola</button>
        </div>
    `).join('');
}

document.getElementById('olSearchResults')?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-ol-index]');
    if (!btn) return;
    const book = olSearchResults[Number(btn.dataset.olIndex)];
    if (!book) return;
    const managed = allBooksData.find(b => b.book_id === book.id) || null;
    openBookForm({ isLocal: false, olBook: book, managed });
});

document.getElementById('btnAddLocalBook')?.addEventListener('click', () => {
    openBookForm({ isLocal: true });
});

// ----------------------------------------------------------------
// Form buku (modal)
// ----------------------------------------------------------------
function fillFormFromManaged(managed, olBook) {
    const v = managed || {};
    const set = (id, value, placeholder) => {
        const el = document.getElementById(id);
        el.value = value ?? '';
        if (placeholder !== undefined) el.placeholder = placeholder;
    };
    set('bookTitle', v.title, olBook?.title || '');
    set('bookAuthors', (v.authors || []).join(', '), (olBook?.authors || []).join(', '));
    set('bookPublisher', v.publisher, olBook?.publisher || '');
    set('bookPublishedDate', v.published_date, olBook?.publishedDate || '');
    set('bookCategory', v.category, '');
    set('bookPrice', v.price, olBook ? String(olBook.price) : '');
    set('bookLanguage', v.language, olBook?.language || '');
    set('bookPageCount', v.page_count, olBook?.pageCount ? String(olBook.pageCount) : '');
    set('bookThumbnail', v.thumbnail, olBook?.thumbnail || '');
    set('bookDescription', v.description, olBook?.description ? olBook.description.slice(0, 120) + '…' : '');
    document.getElementById('bookHidden').checked = !!v.is_hidden;
}

function openBookForm({ isLocal, olBook = null, managed = null }) {
    editingIsLocal = isLocal;
    editingManaged = managed;
    editingBookId = managed ? managed.book_id : (olBook ? olBook.id : null);

    const titleEl = document.getElementById('bookModalTitle');
    const hintEl = document.getElementById('bookFormHint');
    const deleteBtn = document.getElementById('btnDeleteManagedBook');
    document.getElementById('bookForm').reset();
    document.getElementById('bookFormError').style.display = 'none';

    if (isLocal) {
        titleEl.textContent = managed ? '✏️ Ubah Buku Lokal' : '➕ Tambah Buku Sendiri';
        hintEl.textContent = 'Buku lokal tersimpan penuh di database toko. Judul dan harga wajib diisi.';
    } else {
        titleEl.textContent = managed ? '✏️ Ubah Buku Open Library' : '✏️ Kelola Buku Open Library';
        hintEl.textContent = 'Kosongkan field untuk memakai nilai dari Open Library. Hanya field yang diisi yang diubah.';
    }
    deleteBtn.style.display = managed ? '' : 'none';
    fillFormFromManaged(managed, olBook);

    document.getElementById('bookFormIsLocal').value = isLocal ? '1' : '0';
    document.getElementById('bookFormId').value = editingBookId || '';
    document.getElementById('bookModal').classList.add('active');
}

function closeBookModal() {
    document.getElementById('bookModal').classList.remove('active');
}

document.getElementById('bookModalClose')?.addEventListener('click', closeBookModal);
document.getElementById('bookFormCancel')?.addEventListener('click', closeBookModal);
document.getElementById('bookModal')?.addEventListener('click', (e) => {
    if (e.target.id === 'bookModal') closeBookModal();
});

// Hapus data kelola dari dalam modal
document.getElementById('btnDeleteManagedBook')?.addEventListener('click', async () => {
    if (!editingBookId) return;
    if (!confirm('Hapus data kelola untuk buku ini? Buku Open Library akan kembali normal; buku lokal akan hilang dari katalog.')) return;
    try {
        await deleteAdminBook(editingBookId);
        closeBookModal();
        await loadBooks();
    } catch (err) {
        const errorEl = document.getElementById('bookFormError');
        errorEl.textContent = err.message || 'Gagal menghapus buku.';
        errorEl.style.display = 'block';
    }
});

document.getElementById('bookForm')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const errorEl = document.getElementById('bookFormError');
    errorEl.style.display = 'none';

    const isLocal = document.getElementById('bookFormIsLocal').value === '1';
    const bookId = document.getElementById('bookFormId').value || null;
    const text = (id) => document.getElementById(id).value.trim();
    const num = (id) => {
        const raw = document.getElementById(id).value.trim();
        if (!raw) return null;
        const n = Number(raw);
        return Number.isFinite(n) ? n : NaN;
    };

    const values = {
        title: text('bookTitle') || null,
        authors: text('bookAuthors') || null,
        publisher: text('bookPublisher') || null,
        published_date: text('bookPublishedDate') || null,
        category: document.getElementById('bookCategory').value || null,
        price: num('bookPrice'),
        language: text('bookLanguage') || null,
        page_count: num('bookPageCount'),
        thumbnail: text('bookThumbnail') || null,
        description: text('bookDescription') || null,
        is_hidden: document.getElementById('bookHidden').checked,
    };

    const fail = (message) => {
        errorEl.textContent = message;
        errorEl.style.display = 'block';
    };
    if (Number.isNaN(values.price) || Number.isNaN(values.page_count)) {
        fail('Harga dan jumlah halaman harus berupa angka.');
        return;
    }
    if (isLocal && !values.title) {
        fail('Judul wajib diisi untuk buku lokal.');
        return;
    }
    if (isLocal && values.price === null) {
        fail('Harga wajib diisi untuk buku lokal.');
        return;
    }
    if (!isLocal && !bookId) {
        fail('Buku Open Library tidak ditemukan.');
        return;
    }

    // Buat baru: kirim hanya field yang diisi (kosong = bukan override).
    // Ubah: kirim semua field (kosong = hapus override field itu).
    let payload;
    if (editingManaged) {
        payload = { ...values };
    } else {
        payload = { is_local: isLocal, is_hidden: values.is_hidden };
        for (const [key, value] of Object.entries(values)) {
            if (key === 'is_hidden') continue;
            if (value !== null) payload[key] = value;
        }
        if (!isLocal) {
            payload.book_id = editingBookId;
            const hasChange = Object.keys(payload).some(k => k !== 'book_id' && k !== 'is_local' && !(k === 'is_hidden' && !payload.is_hidden));
            if (!hasChange) {
                fail('Tidak ada perubahan — isi minimal satu field atau centang "Sembunyikan".');
                return;
            }
        }
    }

    const saveBtn = document.getElementById('btnSaveBook');
    saveBtn.disabled = true;
    saveBtn.textContent = 'Menyimpan...';
    try {
        if (editingManaged) {
            await updateAdminBook(editingBookId, payload);
        } else {
            await createAdminBook(payload);
        }
        closeBookModal();
        await loadBooks();
    } catch (err) {
        fail(err.message || 'Gagal menyimpan buku.');
    } finally {
        saveBtn.disabled = false;
        saveBtn.textContent = 'Simpan';
    }
});

// ----------------------------------------------------------------
// Tabs
// ----------------------------------------------------------------
document.querySelectorAll('.tab-btn').forEach(btn => {
    btn.addEventListener('click', () => {
        const tab = btn.dataset.tab;

        document.querySelectorAll('.tab-btn').forEach(b => b.classList.remove('active'));
        btn.classList.add('active');

        document.querySelectorAll('.tab-content').forEach(section => {
            section.style.display = 'none';
            section.classList.remove('active');
        });

        const target = document.getElementById(`${tab}Tab`);
        if (target) {
            target.style.display = 'block';
            target.classList.add('active');
        }

        // Lazy load users saat tab pertama kali dibuka
        if (tab === 'users' && allUsersData.length === 0) {
            loadUsers();
        }

        // Lazy load buku saat tab pertama kali dibuka
        if (tab === 'books' && allBooksData.length === 0) {
            loadBooks();
        }
    });
});

// ----------------------------------------------------------------
// Init
// ----------------------------------------------------------------
initNavbarAuth();
initMobileNav();

checkAdminAccess().then(({ ok, prefetchedStats }) => {
    if (ok) {
        loadStats(prefetchedStats);
        loadTransactions();
    }
});
