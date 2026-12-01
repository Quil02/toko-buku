import { initMobileNav } from '../utils/mobileNav.js';
import {
  generatePaymentId,
  formatRupiah,
  getPaymentMethods,
} from "../api/paymentApi.js";
import { getUser, isAuthenticated, isGuest, clearAuth, redirectIfAdmin } from "../utils/authStorage.js";

// Admin tidak boleh di halaman ini
redirectIfAdmin();

// Escape teks sebelum dimasukkan ke innerHTML (cegah XSS).
function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (char) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;'
  })[char]);
}

// ---- Elemen DOM ----
const orderBookInfoEl    = document.getElementById("orderBookInfo");
const orderIdEl          = document.getElementById("orderId");
const orderTotalEl       = document.getElementById("orderTotal");
const btnPay             = document.getElementById("btnPay");
const checkoutAlert      = document.getElementById("checkoutAlert");
const buyerNameEl        = document.getElementById("buyerName");
const buyerEmailEl       = document.getElementById("buyerEmail");

// Metode pembayaran (dirender dari katalog backend)
const paymentMethodsEl   = document.getElementById("paymentMethods");

// Urutan grup seperti di toko buku online (Gramedia): QRIS dulu,
// lalu Virtual Account.
const GROUP_ORDER = ["QRIS", "Virtual Account"];

// Katalog yang sedang dipakai (dari backend, atau cadangan lokal).
let paymentMethodsById = new Map();

// ---- Deteksi sumber: cart atau buku tunggal ----
const params     = new URLSearchParams(window.location.search);
const isCartMode = params.get("source") === "cart";

// Data untuk mode cart (multi-item dari sessionStorage)
let cartItems = [];

// Data untuk mode buku tunggal (dari URL params)
const bookData = {
  id:        params.get("id") || "",
  title:     params.get("title") || "Judul Tidak Tersedia",
  author:    params.get("author") || "Penulis Tidak Diketahui",
  thumbnail: params.get("thumbnail") ||
    "https://images.unsplash.com/photo-1544716278-ca5e3f4abd8c?w=400&auto=format&fit=crop&q=80",
  price:     Number(params.get("price")) || 0,
};

const currentPaymentId = generatePaymentId();

// ---- Hitung total ----
// Buku digital: setiap judul dihitung 1 eksemplar.
function getTotal() {
  if (isCartMode) {
    return cartItems.reduce((sum, item) => sum + item.price, 0);
  }
  return bookData.price;
}

// ---- Isi form dari data user yang login ----
function prefillUserData() {
  if (!isAuthenticated() || isGuest()) {
    showAlert("Anda harus login terlebih dahulu untuk melakukan pembelian.", "danger");
    btnPay.disabled = true;
    setTimeout(() => {
      window.location.href = `login.html?redirect=${encodeURIComponent(window.location.href)}`;
    }, 2000);
    return;
  }

  const user = getUser();
  if (!user) {
    showAlert("Sesi login tidak ditemukan. Silakan login ulang.", "danger");
    btnPay.disabled = true;
    setTimeout(() => {
      window.location.href = `login.html?redirect=${encodeURIComponent(window.location.href)}`;
    }, 2000);
    return;
  }

  buyerNameEl.value     = user.fullName || "";
  buyerEmailEl.value    = user.email || "";
}

// ---- Render Ringkasan Pesanan ----
function renderOrderSummary() {
  orderIdEl.textContent    = currentPaymentId;
  const total = getTotal();
  orderTotalEl.textContent = formatRupiah(total);

  if (isCartMode) {
    orderBookInfoEl.style.cssText = "display:block; overflow:hidden;";
    orderBookInfoEl.innerHTML = `
      <div class="cart-order-list">
        ${cartItems.map(item => {
          const author = Array.isArray(item.authors)
            ? item.authors[0]
            : (item.author || item.authors || "Anonim");
          return `
            <div class="cart-order-item">
              <img
                src="${item.thumbnail}"
                alt="${item.title}"
                class="cart-order-img"
                loading="lazy"
                onerror="this.src='https://images.unsplash.com/photo-1544716278-ca5e3f4abd8c?w=400&auto=format&fit=crop&q=80'"
              />
              <div class="cart-order-meta">
                <div class="cart-order-title">${item.title}</div>
                <div class="cart-order-author">${author}</div>
                <div class="cart-order-price">${formatRupiah(item.price)}</div>
              </div>
            </div>
          `;
        }).join("")}
      </div>
      <div style="margin-top:0.6rem; font-size:0.78rem; color:var(--primary); font-weight:600;">
        📱 ${cartItems.length} buku digital — akses langsung setelah pembayaran
      </div>
    `;
  } else {
    orderBookInfoEl.innerHTML = `
      <img
        src="${bookData.thumbnail}"
        alt="${bookData.title}"
        onerror="this.src='https://images.unsplash.com/photo-1544716278-ca5e3f4abd8c?w=400&auto=format&fit=crop&q=80'"
      />
      <div class="order-book-meta">
        <div class="book-order-title">${bookData.title}</div>
        <div class="book-order-author">${bookData.author}</div>
        <div style="margin-top:0.5rem;font-size:0.85rem;color:var(--text-muted);">
          Harga: ${formatRupiah(bookData.price)}
        </div>
        <div style="margin-top:0.3rem;font-size:0.78rem;color:var(--primary);font-weight:600;">
          📱 Buku Digital — Akses langsung setelah pembayaran
        </div>
      </div>
    `;
  }
}

// ---- Alert ----
function showAlert(message, type = "danger") {
  checkoutAlert.textContent = message;
  checkoutAlert.className   = `checkout-alert alert-${type}`;
}

function hideAlert() {
  checkoutAlert.classList.add("hidden");
}

// ---- Simbol bank / wallet ----
// Logo digambar sebagai lencana warna khas tiap merek (bukan file gambar),
// supaya tetap tampil saat aplikasi dijalankan offline tanpa internet.
function brandBadgeHTML(method) {
  return `<span class="brand-badge brand-${escapeHtml(method.brand)}">${escapeHtml(method.short || method.label)}</span>`;
}

// ---- Render pilihan metode pembayaran (dikelompokkan) ----
function renderPaymentMethods(methods) {
  paymentMethodsById = new Map(methods.map((method) => [method.id, method]));

  const groups = new Map();
  for (const method of methods) {
    if (!groups.has(method.group)) groups.set(method.group, []);
    groups.get(method.group).push(method);
  }

  const orderedGroups = [...groups.entries()].sort(([a], [b]) => {
    const ia = GROUP_ORDER.indexOf(a);
    const ib = GROUP_ORDER.indexOf(b);
    return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib);
  });

  paymentMethodsEl.innerHTML = orderedGroups.map(([group, items]) => `
    <div class="payment-group-title">${escapeHtml(group)}</div>
    ${items.map((method) => `
      <label class="payment-option">
        <input type="radio" name="paymentMethod" value="${escapeHtml(method.id)}" />
        <div class="payment-option-content">
          ${brandBadgeHTML(method)}
          <div>
            <div class="payment-name">${escapeHtml(method.label)}</div>
            <div class="payment-desc">${escapeHtml(method.description || "")}</div>
          </div>
        </div>
      </label>
    `).join("")}
  `).join("");
}

// Muat katalog dari backend lalu render pilihannya.
async function initPaymentMethods() {
  const methods = await getPaymentMethods();
  renderPaymentMethods(methods);
}

// ---- Validasi form ----
function validateForm() {
  const user   = getUser();
  const name   = buyerNameEl.value.trim()  || user?.fullName || "";
  const email  = buyerEmailEl.value.trim() || user?.email    || "";
  const methodEl = document.querySelector('input[name="paymentMethod"]:checked');

  if (!name) {
    showAlert("Nama lengkap tidak ditemukan. Silakan login ulang.");
    return null;
  }
  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    showAlert("Email tidak valid. Silakan login ulang.");
    return null;
  }
  if (!methodEl) {
    showAlert("Pilih metode pembayaran terlebih dahulu.");
    return null;
  }

  return { name, email, method: methodEl.value };
}

// ---- Handle Bayar ----
btnPay.addEventListener("click", async () => {
  hideAlert();

  const formData = validateForm();
  if (!formData) return;

  btnPay.disabled    = true;
  btnPay.innerHTML = `<span class="spinner" style="width:18px;height:18px;border-width:2.5px;vertical-align:middle;margin-right:6px;"></span> Memproses...`;

  try {
    const items = isCartMode
      ? cartItems.map(item => ({
          id:        item.id,
          title:     item.title,
          author:    Array.isArray(item.authors) ? item.authors[0] : (item.author || "Anonim"),
          authors:   Array.isArray(item.authors) ? item.authors : [item.author || "Anonim"],
          thumbnail: item.thumbnail,
          price:     item.price,
        }))
      : [{
          id:        bookData.id,
          title:     bookData.title,
          author:    bookData.author,
          authors:   [bookData.author],
          thumbnail: bookData.thumbnail,
          price:     bookData.price,
        }];

    if (!isCartMode && !bookData.id) {
      throw new Error("ID buku tidak valid. Silakan kembali ke halaman detail buku.");
    }

    // Pesanan belum disimpan: transaksi baru dicatat saat pembeli menekan
    // "Saya Sudah Bayar" di halaman pembayaran (payment.html), seperti
    // toko sungguhan yang menunggu uang masuk dulu.
    const pendingOrder = {
      paymentId: currentPaymentId,
      items,
      total: getTotal(),
      buyer: { name: formData.name, email: formData.email },
      paymentMethod: formData.method,
      fromCart: isCartMode,
      createdAt: new Date().toISOString(),
    };
    sessionStorage.setItem("tokobuku_pending_order", JSON.stringify(pendingOrder));

    window.location.href = "payment.html";
  } catch (error) {
    showAlert(error.message || "Terjadi kesalahan saat memproses pembayaran. Silakan coba lagi.");
    btnPay.disabled    = false;
    btnPay.innerHTML = "Lanjut ke Pembayaran →";
  }
});

// ---- Navbar ----
function updateNavbar() {
  const authNavContainer = document.getElementById("authNavContainer");
  const navEl = document.querySelector(".navbar-nav");

  if (navEl) {
    navEl.innerHTML = `
      <a href="index.html" class="nav-link">Katalog</a>
      <a href="cart.html" class="nav-link">Keranjang</a>
      <a href="library.html" class="nav-link">Perpustakaan</a>
      <a href="wishlist.html" class="nav-link">Wishlist</a>
      <a href="history.html" class="nav-link">Riwayat Pembelian</a>
    `;
  }

  if (!authNavContainer) return;
  if (isAuthenticated()) {
    const user = getUser();
    const displayName = user?.fullName || user?.username || "Akun Saya";
    authNavContainer.innerHTML = `
      <span style="font-size: 0.9rem; font-weight: 600; color: var(--text-muted);">Halo, ${displayName}</span>
      <button class="btn btn-outline" id="btnLogout" style="padding: 0.4rem 0.8rem; font-size: 0.85rem;">Keluar</button>
    `;
    document.getElementById("btnLogout")?.addEventListener("click", () => {
      clearAuth();
      window.location.href = "index.html";
    });
  }
}

// ---- Init ----
if (isCartMode) {
  try {
    const raw = sessionStorage.getItem("cart_checkout");
    cartItems = raw ? JSON.parse(raw) : [];
  } catch { cartItems = []; }

  if (!cartItems.length) {
    window.location.href = "cart.html";
  }
}

// Mode buku tunggal tanpa ID (mis. halaman dibuka langsung) tidak bisa checkout.
if (!isCartMode && !bookData.id) {
  window.location.href = "index.html";
}

updateNavbar();
renderOrderSummary();
orderIdEl.textContent = currentPaymentId;
prefillUserData();
initPaymentMethods();

initMobileNav();
