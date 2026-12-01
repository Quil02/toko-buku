import { initMobileNav } from '../utils/mobileNav.js';
import { formatRupiah, getPaymentMethodLabel } from "../api/paymentApi.js";
import { getUser, isAuthenticated, clearAuth, redirectIfAdmin } from "../utils/authStorage.js";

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

// ---- Pesanan yang baru dibayar (dari payment.html) ----
let paidOrder = null;
try {
  paidOrder = JSON.parse(sessionStorage.getItem("tokobuku_paid_order") || "null");
} catch { paidOrder = null; }

if (!paidOrder || !paidOrder.paymentId) {
  window.location.href = "index.html";
}

// ---- Render detail pesanan ----
const detailEl = document.getElementById("successDetail");
const titles = paidOrder.items.map((item) => item.title || "Tanpa Judul").join(", ");
const vaNumber = paidOrder.paymentDetail?.accountNumber;

detailEl.innerHTML = `
  <div class="modal-detail-row">
    <span>ID Pesanan</span>
    <strong>${escapeHtml(paidOrder.paymentId)}</strong>
  </div>
  <div class="modal-detail-row">
    <span>Judul Buku</span>
    <strong style="max-width:220px; text-align:right; word-break:break-word;">${escapeHtml(titles)}</strong>
  </div>
  ${paidOrder.items.length > 1 ? `
  <div class="modal-detail-row">
    <span>Jumlah Judul</span>
    <strong>${paidOrder.items.length} judul</strong>
  </div>` : ""}
  <div class="modal-detail-row">
    <span>Metode Bayar</span>
    <strong>${escapeHtml(getPaymentMethodLabel(paidOrder.paymentMethod))}</strong>
  </div>
  ${vaNumber ? `
  <div class="modal-detail-row">
    <span>Nomor VA</span>
    <strong>${escapeHtml(vaNumber)}</strong>
  </div>` : ""}
  <div class="modal-detail-row">
    <span>Total</span>
    <strong>${escapeHtml(formatRupiah(paidOrder.total || 0))}</strong>
  </div>
`;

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

updateNavbar();
initMobileNav();
