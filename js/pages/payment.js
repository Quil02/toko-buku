import { initMobileNav } from '../utils/mobileNav.js';
import {
  formatRupiah,
  getPaymentMethods,
  savePayment,
  generateVirtualAccountNumber,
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
const paymentAlert     = document.getElementById("paymentAlert");
const statusBanner     = document.getElementById("paymentStatus");
const countdownEl      = document.getElementById("countdown");
const orderSummaryEl   = document.getElementById("orderSummary");
const orderTotalEl     = document.getElementById("orderTotal");
const methodTitleEl    = document.getElementById("methodTitle");
const paymentBoxEl     = document.getElementById("paymentBox");
const stepsEl          = document.getElementById("paymentSteps");
const btnPaid          = document.getElementById("btnPaid");
const btnChangeMethod  = document.getElementById("btnChangeMethod");
const paymentActionsEl = document.getElementById("paymentActions");
const expiredBox       = document.getElementById("expiredBox");
const btnNewOrder      = document.getElementById("btnNewOrder");

// ---- Pesanan yang menunggu pembayaran (dari checkout.html) ----
let pendingOrder = null;
try {
  pendingOrder = JSON.parse(sessionStorage.getItem("tokobuku_pending_order") || "null");
} catch { pendingOrder = null; }

if (!pendingOrder || !pendingOrder.paymentMethod || !Array.isArray(pendingOrder.items)) {
  window.location.href = "index.html";
}

// ---- Alert ----
function showAlert(message, type = "danger") {
  paymentAlert.textContent = message;
  paymentAlert.className   = `checkout-alert alert-${type}`;
}

function hideAlert() {
  paymentAlert.classList.add("hidden");
}

// ---- Nama aplikasi m-banking tiap bank (untuk langkah cara bayar) ----
const BANK_APPS = {
  bca: "m-BCA",
  mandiri: "Livin' by Mandiri",
  bri: "BRImo",
  bni: "wondr by BNI",
  permata: "PermataMobile X",
};

// ---- Langkah cara bayar per metode (alur toko sungguhan) ----
function paymentSteps(method) {
  if (method.kind === "va") {
    const app = BANK_APPS[method.brand] || "m-banking bank Anda";
    const owner = method.destination?.owner || "TokoBuku Digital";
    return [
      {
        title: `📱 Lewat ${app}`,
        steps: [
          `Buka aplikasi ${app}.`,
          "Pilih menu Transfer / Pembayaran.",
          "Pilih Virtual Account.",
          "Masukkan nomor VA di atas.",
          `Periksa nama toko (${owner}) dan jumlahnya sudah benar.`,
          "Konfirmasi dan masukkan PIN.",
        ],
      },
      {
        title: "🏧 Lewat ATM",
        steps: [
          "Masukkan kartu dan PIN.",
          "Pilih menu Transfer.",
          "Pilih ke Virtual Account bank yang sama.",
          "Masukkan nomor VA di atas.",
          "Periksa nama toko dan jumlahnya, lalu konfirmasi.",
        ],
      },
    ];
  }

  if (method.kind === "qris") {
    return [
      {
        title: "📱 Cara Scan QRIS",
        steps: [
          "Buka aplikasi m-banking atau e-wallet apa pun.",
          "Pilih menu Scan / QRIS.",
          "Arahkan kamera ke kode QR di atas.",
          "Periksa nama toko dan jumlahnya sudah benar.",
          "Konfirmasi dan masukkan PIN.",
        ],
      },
    ];
  }

  return [];
}

// ---- Kode QR palsu untuk simulasi ----
// Pola tetap yang diturunkan dari ID pesanan — BUKAN kode QR asli dan
// tidak bisa dipakai bayar. Hanya hiasan supaya tampilan mirip toko asli.
function pseudoQrSvg(seed) {
  const size = 25;
  let hash = 0;
  for (const ch of String(seed)) hash = ((hash * 31) + ch.charCodeAt(0)) >>> 0;
  const rand = () => {
    hash = (hash * 1103515245 + 12345) >>> 0;
    return hash / 4294967296;
  };
  const inFinderZone = (x, y) => (x < 8 && y < 8) || (x >= size - 8 && y < 8) || (x < 8 && y >= size - 8);

  let cells = `<rect x="0" y="0" width="${size}" height="${size}" fill="#ffffff" />`;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      if (inFinderZone(x, y)) continue;
      if (rand() < 0.45) cells += `<rect x="${x}" y="${y}" width="1" height="1" />`;
    }
  }
  // Tiga kotak penanda sudut khas QR.
  const finder = (ox, oy) =>
    `<rect x="${ox}" y="${oy}" width="7" height="7" />` +
    `<rect x="${ox + 1}" y="${oy + 1}" width="5" height="5" fill="#ffffff" />` +
    `<rect x="${ox + 2}" y="${oy + 2}" width="3" height="3" />`;
  cells += finder(0, 0) + finder(size - 7, 0) + finder(0, size - 7);

  return `<svg viewBox="0 0 ${size} ${size}" role="img" aria-label="Kode QR simulasi">${cells}</svg>`;
}

// ---- Salin teks (nomor VA) ----
async function copyText(text, btn) {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    const ta = document.createElement("textarea");
    ta.value = text;
    document.body.appendChild(ta);
    ta.select();
    document.execCommand("copy");
    ta.remove();
  }
  const old = btn.textContent;
  btn.textContent = "Disalin ✓";
  setTimeout(() => { btn.textContent = old; }, 1500);
}

// ---- Render ringkasan pesanan ----
function renderOrderSummary() {
  const items = pendingOrder.items;
  orderSummaryEl.innerHTML = items.map((item) => {
    const author = Array.isArray(item.authors) ? item.authors[0] : (item.author || "Anonim");
    return `
      <div class="cart-order-item">
        <img
          src="${escapeHtml(item.thumbnail || "")}"
          alt="${escapeHtml(item.title || "")}"
          class="cart-order-img"
          loading="lazy"
          onerror="this.src='https://images.unsplash.com/photo-1544716278-ca5e3f4abd8c?w=400&auto=format&fit=crop&q=80'"
        />
        <div class="cart-order-meta">
          <div class="cart-order-title">${escapeHtml(item.title || "Tanpa Judul")}</div>
          <div class="cart-order-author">${escapeHtml(author)}</div>
          <div class="cart-order-price">${formatRupiah(item.price || 0)}</div>
        </div>
      </div>
    `;
  }).join("");

  orderTotalEl.textContent = formatRupiah(pendingOrder.total || 0);
}

// ---- Render kotak bayar + langkah, sesuai metode ----
function renderMethodBox(method) {
  methodTitleEl.textContent = `💳 ${method.label}`;

  const expiryHint = method.expiryMinutes
    ? `<p class="payment-detail-hint">Bayar dalam ${method.expiryMinutes} menit setelah pesanan dibuat, atau pesanan batal otomatis.</p>`
    : "";

  if (method.kind === "va") {
    const vaNumber = generateVirtualAccountNumber(method, pendingOrder.paymentId);
    pendingOrder.paymentDetail = { accountNumber: vaNumber };
    const destination = method.destination || {};

    paymentBoxEl.innerHTML = `
      <div class="payment-detail-info">
        <span class="payment-detail-badge">Virtual Account</span>
        <p class="payment-detail-hint">Transfer sesuai total pesanan ke nomor Virtual Account berikut. Nomor ini khusus untuk pesanan ini.</p>
      </div>
      <div class="form-group">
        <label>Bank Tujuan</label>
        <input type="text" value="${escapeHtml(destination.name || method.label)}" readonly />
      </div>
      <div class="form-group">
        <label>Nomor Virtual Account</label>
        <div class="va-number-row">
          <strong class="va-number" id="vaNumber">${escapeHtml(vaNumber)}</strong>
          <button type="button" class="btn btn-outline" id="btnCopyVa">Salin</button>
        </div>
      </div>
      <div class="form-group">
        <label>Atas Nama</label>
        <input type="text" value="${escapeHtml(destination.owner || "-")}" readonly />
      </div>
      <div class="form-group">
        <label>Jumlah yang Harus Dibayar</label>
        <input type="text" value="${escapeHtml(formatRupiah(pendingOrder.total || 0))}" readonly />
      </div>
      ${expiryHint}
    `;

    document.getElementById("btnCopyVa")?.addEventListener("click", (e) => {
      copyText(vaNumber, e.currentTarget);
    });
  } else if (method.kind === "qris") {
    pendingOrder.paymentDetail = null;

    paymentBoxEl.innerHTML = `
      <div class="payment-detail-info">
        <span class="payment-detail-badge qris">QRIS</span>
        <p class="payment-detail-hint">Scan dengan m-banking apa pun.</p>
      </div>
      <div class="qris-box">
        ${pseudoQrSvg(pendingOrder.paymentId)}
        <div class="qris-caption">Kode QR simulasi — bukan kode bayar asli</div>
      </div>
      <div class="form-group">
        <label>Jumlah yang Harus Dibayar</label>
        <input type="text" value="${escapeHtml(formatRupiah(pendingOrder.total || 0))}" readonly />
      </div>
      ${expiryHint}
    `;
  } else {
    paymentBoxEl.innerHTML = `
      <p class="payment-detail-hint">Metode ini tidak dikenali.</p>
    `;
  }

  stepsEl.innerHTML = paymentSteps(method).map((group) => `
    <div class="steps-group">
      <div class="steps-group-title">${escapeHtml(group.title)}</div>
      <ol class="steps-list">
        ${group.steps.map((step) => `<li>${escapeHtml(step)}</li>`).join("")}
      </ol>
    </div>
  `).join("");
}

// ---- Hitung mundur batas waktu ----
const DEADLINE_KEY = `tokobuku_payment_deadline_${pendingOrder.paymentId}`;
let countdownTimer = null;

function startCountdown(method) {
  let deadline = Number(sessionStorage.getItem(DEADLINE_KEY) || 0);
  if (!deadline) {
    const minutes = method.expiryMinutes || 60;
    deadline = Date.now() + minutes * 60 * 1000;
    sessionStorage.setItem(DEADLINE_KEY, String(deadline));
  }

  const tick = () => {
    const left = deadline - Date.now();
    if (left <= 0) {
      clearInterval(countdownTimer);
      countdownEl.textContent = "00:00";
      statusBanner.textContent = "⏰ Waktu Pembayaran Habis";
      statusBanner.className = "status-banner status-expired";
      paymentActionsEl.style.display = "none";
      expiredBox.classList.remove("hidden");
      return;
    }
    const m = Math.floor(left / 60000);
    const s = Math.floor((left % 60000) / 1000);
    countdownEl.textContent = `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
  };

  tick();
  countdownTimer = setInterval(tick, 1000);
}

// ---- Handle "Saya Sudah Bayar" ----
btnPaid.addEventListener("click", async () => {
  hideAlert();
  btnPaid.disabled = true;
  btnPaid.innerHTML = `<span class="spinner" style="width:18px;height:18px;border-width:2.5px;vertical-align:middle;margin-right:6px;"></span> Memproses...`;

  try {
    const saved = await savePayment({
      items: pendingOrder.items,
      paymentMethod: pendingOrder.paymentMethod,
      buyer: pendingOrder.buyer,
      fromCart: pendingOrder.fromCart,
      paymentDetail: pendingOrder.paymentDetail || null,
    });

    if (pendingOrder.fromCart) {
      sessionStorage.removeItem("cart_checkout");
    }
    sessionStorage.removeItem("tokobuku_pending_order");
    sessionStorage.removeItem(DEADLINE_KEY);
    sessionStorage.setItem("tokobuku_paid_order", JSON.stringify({
      paymentId: saved.id || pendingOrder.paymentId,
      items: saved.items || pendingOrder.items,
      total: typeof saved.total === "number" ? saved.total : pendingOrder.total,
      buyer: saved.buyer || pendingOrder.buyer,
      paymentMethod: saved.paymentMethod || pendingOrder.paymentMethod,
      paymentDetail: saved.paymentDetail || pendingOrder.paymentDetail || null,
      createdAt: saved.createdAt || pendingOrder.createdAt,
    }));

    window.location.href = "payment-success.html";
  } catch (error) {
    showAlert(error.message || "Gagal menyimpan pembayaran. Silakan coba lagi.");
    btnPaid.disabled = false;
    btnPaid.innerHTML = "✅ Saya Sudah Bayar";
  }
});

// ---- Handle "Ganti Metode Pembayaran" / "Buat Pesanan Baru" ----
function backToCheckout(clearPending) {
  if (clearPending) {
    sessionStorage.removeItem("tokobuku_pending_order");
    sessionStorage.removeItem(DEADLINE_KEY);
  }
  if (pendingOrder.fromCart) {
    window.location.href = "checkout.html";
    return;
  }
  const item = pendingOrder.items[0] || {};
  const q = new URLSearchParams({
    id: item.id || "",
    title: item.title || "",
    author: item.author || "",
    thumbnail: item.thumbnail || "",
    price: String(item.price || 0),
  });
  window.location.href = `checkout.html?${q.toString()}`;
}

btnChangeMethod.addEventListener("click", () => backToCheckout(false));
btnNewOrder.addEventListener("click", () => backToCheckout(true));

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
async function init() {
  if (!isAuthenticated() || isGuest()) {
    showAlert("Anda harus login terlebih dahulu untuk melakukan pembelian.", "danger");
    btnPaid.disabled = true;
    setTimeout(() => {
      window.location.href = `login.html?redirect=${encodeURIComponent("payment.html")}`;
    }, 2000);
    return;
  }

  const methods = await getPaymentMethods();
  const method = methods.find((m) => m.id === pendingOrder.paymentMethod);
  if (!method) {
    showAlert("Metode pembayaran tidak dikenal. Silakan pilih ulang.", "danger");
    setTimeout(() => backToCheckout(false), 2000);
    return;
  }

  renderOrderSummary();
  renderMethodBox(method);
  startCountdown(method);
}

updateNavbar();
init();
initMobileNav();
