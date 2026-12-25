/* ============================================================================
   LAKMAL BOOSHOP POS v4.0 — STANDALONE ONLINE WEB STORE MANAGER & ORDERS INBOX
   100% Standalone inside Lakmal Booshop POS (No Admin Panel required!).
   - "My Web" Studio: Themes (Baloon Light/Dark), Logo/Hero Upload, Bank, Stock
   - Auto POS -> Webpage Stock Sync (publishes safe catalog WITHOUT costPrice!)
   - Real-Time Online Orders Inbox with Audio Chime, Live Stock Check & POS Bill
   ============================================================================ */
(function () {
  'use strict';

  const B = () => window.LakmalBridge;
  let onlineOrders = [];
  let ordersUnsub = null;
  let seenOrderIds = new Set();
  let ordersBooted = false;
  let activeCheckOrderId = null;
  let checkDraftItems = [];

  let webDoc = null;
  let webTab = 'look';
  let webProdDraft = [];
  let autoSyncTimer = null;

  const WEB_THEMES = {
    baloon_light: { name: 'Baloon Modern Light', bg: '#f6f7f9', card: '#ffffff', text: '#111827', accent: '#2563eb' },
    baloon_dark:  { name: 'Baloon Modern Dark',  bg: '#0b0e14', card: '#131822', text: '#f3f4f6', accent: '#f5b942' },
    daraz_pro:    { name: 'Daraz Orange Pro',    bg: '#f5f5f5', card: '#ffffff', text: '#212121', accent: '#f85606' },
    obsidian_gold:{ name: 'Obsidian Gold',       bg: '#0b0e14', card: '#131822', text: '#f3f4f6', accent: '#f5b942' },
    emerald_pro:  { name: 'Emerald Fresh',       bg: '#071510', card: '#0d221b', text: '#ecfdf5', accent: '#10b981' },
    clean_white:  { name: 'Clean White Minimal', bg: '#f8fafc', card: '#ffffff', text: '#0f172a', accent: '#0f172a' },
    royal_blue:   { name: 'Royal Blue Store',    bg: '#09111f', card: '#111c32', text: '#eff6ff', accent: '#38bdf8' },
    rose_boutique:{ name: 'Rose Boutique',       bg: '#190b13', card: '#28111e', text: '#fdf2f8', accent: '#f472b6' }
  };

  function esc(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  function getStoreDocId() {
    return B().getWorkspaceId ? B().getWorkspaceId() : 'lakmal_booshop_main';
  }

  function getLiveShopUrl() {
    if (webDoc?.customShopUrl && webDoc.customShopUrl.trim()) return webDoc.customShopUrl.trim();
    try {
      const u = new URL('./shop.html', window.location.href);
      return u.href;
    } catch (e) {
      return './shop.html';
    }
  }

  function playOrderChime() {
    try {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return;
      const ctx = new AC();
      const notes = [880, 1174.66, 1567.98];
      notes.forEach((freq, idx) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'triangle';
        osc.frequency.value = freq;
        gain.gain.setValueAtTime(0.2, ctx.currentTime + idx * 0.14);
        gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + idx * 0.14 + 0.35);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(ctx.currentTime + idx * 0.14);
        osc.stop(ctx.currentTime + idx * 0.14 + 0.38);
      });
      if (navigator.vibrate) navigator.vibrate([180, 80, 220]);
    } catch (e) {}
  }

  // ==================== BUILD SAFE PUBLIC CATALOG (ZERO COST PRICE!) ====================
  function buildPublicProducts(existingPubList, autoPublishNew = true) {
    const posProds = B().getState().products || [];
    const oldMap = {};
    (existingPubList || []).forEach(p => { oldMap[p.id] = p; });

    return posProds
      .filter(p => {
        if (p.showOnline === false) return false;
        const old = oldMap[p.id];
        if (old) return true;
        return autoPublishNew !== false;
      })
      .map(p => {
        const old = oldMap[p.id] || {};
        const qty = Number(p.stock || 0);
        return {
          id: p.id,
          name: p.name || 'Item',
          sku: p.sku || '',
          category: p.category || 'General',
          price: Number(p.sellingPrice || 0),
          comparePrice: Number(p.comparePrice || old.comparePrice || 0),
          isFeatured: Boolean(p.isFeatured ?? old.isFeatured ?? false),
          inStock: qty > 0,
          stockQty: qty,
          imageUrl: p.imageUrl || old.imageUrl || '',
          description: p.description || old.description || ''
        };
      });
  }

  // ==================== AUTO POS -> WEBPAGE STOCK SYNC ====================
  function scheduleAutoWebStockSync() {
    clearTimeout(autoSyncTimer);
    autoSyncTimer = setTimeout(() => syncPosStockToWeb(true), 1800);
  }

  async function syncPosStockToWeb(silent = false) {
    const db = B().getDb?.();
    if (!db || !B().isCloudReady?.()) {
      if (!silent) B().showToast('Cloud is offline — connect to sync web stock', 'error');
      return;
    }
    try {
      const docId = getStoreDocId();
      const ref = db.collection('public_stores').doc(docId);
      const snap = await ref.get();
      if (!snap.exists) {
        if (!silent) B().showToast('Open My Web and Save/Publish your online shop first!', 'error');
        return;
      }
      const cur = snap.data() || {};
      if (silent && cur.autoSyncStock === false) return;

      const updatedProducts = buildPublicProducts(cur.products || [], cur.autoPublishNew !== false);
      await ref.update({ products: updatedProducts, updatedAt: Date.now() });
      webDoc = { ...cur, products: updatedProducts, updatedAt: Date.now() };
      if (!silent) B().showToast(`Synced ${updatedProducts.length} live products to Online Store!`);
    } catch (e) {
      if (!silent) B().showToast('Web sync failed: ' + e.message, 'error');
    }
  }

  // ==================== REAL-TIME ONLINE ORDERS LISTENER ====================
  function startOnlineOrdersListener() {
    const db = B().getDb?.();
    if (!db || !B().isCloudReady?.()) return;
    if (ordersUnsub) { try { ordersUnsub(); } catch (e) {} }
    const wsId = getStoreDocId();
    ordersBooted = false;
    seenOrderIds = new Set();

    ordersUnsub = db.collection('workspaces').doc(wsId).collection('onlineOrders')
      .onSnapshot(snap => {
        const list = snap.docs.map(d => ({ id: d.id, ...d.data() }))
          .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));

        if (!ordersBooted) {
          list.forEach(o => seenOrderIds.add(o.id));
          ordersBooted = true;
        } else {
          const brandNew = list.filter(o => !seenOrderIds.has(o.id) && (o.status || 'pending') === 'pending');
          brandNew.forEach(o => seenOrderIds.add(o.id));
          if (brandNew.length > 0) {
            playOrderChime();
            const first = brandNew[0];
            B().showToast(`🔔 NEW ONLINE ORDER ${first.orderNo} — ${first.customerName}!`);
            setTimeout(() => api.openOrderCheck(first.id), 350);
          }
        }

        onlineOrders = list;
        const pending = list.filter(o => (o.status || 'pending') === 'pending').length;
        const badge = document.getElementById('lb-orders-badge');
        if (badge) {
          badge.textContent = String(pending);
          badge.classList.toggle('hidden', pending === 0);
        }
        renderOrdersInbox();
      }, err => console.warn('OnlineOrders listener:', err));
  }

  async function updatePublicOrderStatus(orderNo, patch) {
    const db = B().getDb?.();
    if (!db || !orderNo) return;
    try {
      await db.collection('public_order_status').doc(orderNo).set({
        orderNo,
        updatedAt: Date.now(),
        ...patch
      }, { merge: true });
    } catch (e) {
      console.warn('public_order_status update:', e);
    }
  }

  // ==================== HEADER BUTTONS & MODALS INJECTION ====================
  function injectWebUI() {
    const headerRight = document.querySelector('#app-shell header > div:last-child');
    if (headerRight) {
      if (!document.getElementById('lb-myweb-btn')) {
        const wBtn = document.createElement('button');
        wBtn.id = 'lb-myweb-btn';
        wBtn.type = 'button';
        wBtn.onclick = () => api.openMyWeb();
        wBtn.title = 'My Online Shop';
        wBtn.className = 'px-2.5 h-10 rounded-xl bg-sky-500/15 border border-sky-400/50 text-sky-300 font-extrabold text-xs flex items-center gap-1 active:scale-95 transition';
        wBtn.innerHTML = `<i class="fa-solid fa-globe"></i><span class="hidden sm:inline">Web</span>`;
        headerRight.insertBefore(wBtn, headerRight.firstChild);
      }

      if (!document.getElementById('lb-orders-btn')) {
        const oBtn = document.createElement('button');
        oBtn.id = 'lb-orders-btn';
        oBtn.type = 'button';
        oBtn.onclick = () => api.openOrdersInbox();
        oBtn.title = 'Online Orders Inbox';
        oBtn.className = 'relative px-2.5 h-10 rounded-xl bg-emeraldAcc/15 border border-emeraldAcc/40 text-emeraldAcc font-extrabold text-xs flex items-center gap-1 active:scale-95 transition';
        oBtn.innerHTML = `<i class="fa-solid fa-bag-shopping"></i><span id="lb-orders-badge" class="hidden absolute -top-1.5 -right-1.5 min-w-[18px] h-[18px] px-1 rounded-full bg-crimsonAcc text-white text-[10px] font-black flex items-center justify-center shadow">0</span>`;
        headerRight.insertBefore(oBtn, headerRight.firstChild);
      }
    }

    if (document.getElementById('lakmal-web-modals')) return;
    const wrap = document.createElement('div');
    wrap.id = 'lakmal-web-modals';
    wrap.innerHTML = `
      <!-- 1. MY ONLINE SHOP STUDIO MODAL -->
      <div id="modal-lb-myweb" class="modal-backdrop fixed inset-0 z-[63] hidden bg-black/85 backdrop-blur-sm flex items-end sm:items-center justify-center">
        <div class="bg-card border-t sm:border border-sky-400/40 rounded-t-3xl sm:rounded-3xl w-full max-w-lg max-h-[92vh] flex flex-col overflow-hidden">
          <div class="p-3.5 border-b border-borderDark flex items-center justify-between gap-2">
            <div>
              <h3 class="text-sm font-extrabold text-white flex items-center gap-1.5"><i class="fa-solid fa-globe text-sky-400"></i> Lakmal Booshop Online Store</h3>
              <p id="lbw-url-lbl" class="text-[10px] font-mono text-emeraldAcc truncate max-w-[260px]">shop.html</p>
            </div>
            <button type="button" onclick="B_close('modal-lb-myweb')" class="w-8 h-8 rounded-full bg-obsidian text-gray-400 flex items-center justify-center"><i class="fa-solid fa-xmark"></i></button>
          </div>

          <div class="px-3.5 py-2 bg-obsidian border-b border-borderDark flex items-center justify-between gap-1.5 flex-wrap">
            <div class="flex items-center gap-1.5">
              <button type="button" onclick="LakmalWeb.copyWebUrl()" class="px-2.5 py-1 rounded-lg bg-card border border-borderDark text-gray-200 text-[10.5px] font-bold"><i class="fa-solid fa-copy mr-1 text-gold"></i>Copy Link</button>
              <a id="lbw-open-live" href="./shop.html" target="_blank" class="px-2.5 py-1 rounded-lg bg-sky-500/15 border border-sky-400/40 text-sky-300 text-[10.5px] font-bold">Open Store ↗</a>
              <button type="button" onclick="LakmalWeb.shareWebWA()" class="px-2.5 py-1 rounded-lg bg-emeraldAcc/15 border border-emeraldAcc/40 text-emeraldAcc text-[10.5px] font-bold"><i class="fa-brands fa-whatsapp mr-1"></i>Share</button>
            </div>
            <button type="button" onclick="LakmalWeb.syncStockNow()" class="px-2.5 py-1 rounded-lg bg-gold/15 border border-gold/40 text-goldBright text-[10.5px] font-bold"><i class="fa-solid fa-rotate mr-1"></i>Sync Stock</button>
          </div>

          <div class="px-3 pt-2.5 pb-1 bg-obsidian/50 grid grid-cols-3 gap-1.5">
            <button type="button" id="lbwt-look" onclick="LakmalWeb.setWebTab('look')" class="py-1.5 rounded-xl text-[11px] font-extrabold bg-gold text-obsidian">1. Look &amp; Info</button>
            <button type="button" id="lbwt-del" onclick="LakmalWeb.setWebTab('del')" class="py-1.5 rounded-xl text-[11px] font-bold bg-obsidian border border-borderDark text-gray-400">2. Delivery &amp; Bank</button>
            <button type="button" id="lbwt-stock" onclick="LakmalWeb.setWebTab('stock')" class="py-1.5 rounded-xl text-[11px] font-bold bg-obsidian border border-borderDark text-gray-400">3. Stock &amp; Deals</button>
          </div>

          <div class="p-4 overflow-y-auto flex-1 space-y-3 text-xs">
            <!-- TAB 1: LOOK & INFO -->
            <div id="lbwp-look" class="space-y-2.5">
              <label class="flex items-center justify-between bg-obsidian border border-emeraldAcc/30 rounded-xl p-3 cursor-pointer">
                <div>
                  <span class="font-bold text-white block">Online Store Live (Open for Customers)</span>
                  <span class="text-[10px] text-gray-400">Turn OFF temporarily if shop is on holiday</span>
                </div>
                <input id="lbw-enabled" type="checkbox" checked class="accent-gold w-4 h-4" />
              </label>

              <div class="grid grid-cols-2 gap-2">
                <div>
                  <label class="text-[10px] text-gray-400 block mb-1">Default Store Theme</label>
                  <select id="lbw-theme" onchange="LakmalWeb.onThemePick()" class="w-full bg-obsidian border border-borderDark rounded-xl px-2.5 py-2 text-xs text-goldBright font-bold">
                    <option value="baloon_light">Baloon Modern Light</option>
                    <option value="baloon_dark">Baloon Modern Dark</option>
                    <option value="daraz_pro">Daraz Orange Pro</option>
                    <option value="obsidian_gold">Obsidian Gold</option>
                    <option value="emerald_pro">Emerald Fresh</option>
                    <option value="clean_white">Clean White Minimal</option>
                    <option value="royal_blue">Royal Blue</option>
                    <option value="rose_boutique">Rose Boutique</option>
                  </select>
                </div>
                <div>
                  <label class="text-[10px] text-gray-400 block mb-1">Brand Accent Color</label>
                  <div class="flex items-center gap-2 bg-obsidian border border-borderDark rounded-xl px-2.5 py-1.5">
                    <input id="lbw-accent" type="color" value="#2563eb" class="w-8 h-6 rounded border-0 bg-transparent cursor-pointer" />
                    <span class="text-[10px] text-gray-400">Customers can switch Dark/Light</span>
                  </div>
                </div>
              </div>

              <div class="grid grid-cols-2 gap-2">
                <div>
                  <label class="text-[10px] text-gray-400 block mb-1">Display Name</label>
                  <input id="lbw-name" type="text" placeholder="Lakmal Booshop" class="w-full bg-obsidian border border-borderDark rounded-xl px-2.5 py-2 text-xs text-white" />
                </div>
                <div>
                  <label class="text-[10px] text-gray-400 block mb-1">City / Town</label>
                  <input id="lbw-city" type="text" placeholder="e.g. Horana / Kiriella" class="w-full bg-obsidian border border-borderDark rounded-xl px-2.5 py-2 text-xs text-white" />
                </div>
              </div>

              <div class="grid grid-cols-2 gap-2">
                <div>
                  <label class="text-[10px] text-gray-400 block mb-1">Promo Ribbon Badge</label>
                  <input id="lbw-promo" type="text" placeholder="⚡ SCHOOL SEASON OFFERS" class="w-full bg-obsidian border border-borderDark rounded-xl px-2.5 py-2 text-xs text-goldBright" />
                </div>
                <div>
                  <label class="text-[10px] text-gray-400 block mb-1">Opening Hours</label>
                  <input id="lbw-hours" type="text" placeholder="Daily 8:00 AM - 8:00 PM" class="w-full bg-obsidian border border-borderDark rounded-xl px-2.5 py-2 text-xs text-white" />
                </div>
              </div>

              <input id="lbw-tagline" type="text" placeholder="Tagline (e.g. Books, Stationery, Photocopy & School Needs)" class="w-full bg-obsidian border border-borderDark rounded-xl px-2.5 py-2 text-xs text-white" />
              <input id="lbw-announce" type="text" placeholder="Top Announcement Bar (e.g. Send your school booklist on WhatsApp!)" class="w-full bg-obsidian border border-borderDark rounded-xl px-2.5 py-2 text-xs text-white" />

              <!-- 1-Tap Logo & Banner Upload -->
              <div class="bg-obsidian border border-borderDark rounded-xl p-2.5 space-y-2">
                <p class="text-[10px] font-bold text-sky-300 uppercase">Store Logo &amp; Hero Banner (Cloudinary 1-Tap)</p>
                <div class="flex gap-1.5 items-center">
                  <input id="lbw-logo" type="url" placeholder="Logo Image URL (optional)" class="flex-1 bg-card border border-borderDark rounded-lg px-2 py-1.5 text-[11px] text-gray-200" />
                  <label class="px-2.5 py-1.5 rounded-lg bg-sky-500/20 border border-sky-400/40 text-sky-300 text-[10.5px] font-bold cursor-pointer shrink-0">
                    <i class="fa-solid fa-camera"></i> Logo
                    <input type="file" accept="image/*" onchange="LakmalWeb.uploadAsset(event,'logo')" class="hidden" />
                  </label>
                </div>
                <div class="flex gap-1.5 items-center">
                  <input id="lbw-hero" type="url" placeholder="Hero Banner Image URL (optional)" class="flex-1 bg-card border border-borderDark rounded-lg px-2 py-1.5 text-[11px] text-gray-200" />
                  <label class="px-2.5 py-1.5 rounded-lg bg-sky-500/20 border border-sky-400/40 text-sky-300 text-[10.5px] font-bold cursor-pointer shrink-0">
                    <i class="fa-solid fa-image"></i> Banner
                    <input type="file" accept="image/*" onchange="LakmalWeb.uploadAsset(event,'hero')" class="hidden" />
                  </label>
                </div>
              </div>

              <input id="lbw-address" type="text" placeholder="Shop Full Address" class="w-full bg-obsidian border border-borderDark rounded-xl px-2.5 py-2 text-xs text-white" />
              <input id="lbw-maps" type="url" placeholder="Google Maps Link (https://maps.google.com/...)" class="w-full bg-obsidian border border-borderDark rounded-xl px-2.5 py-2 text-xs text-white" />
              <textarea id="lbw-about" rows="2" placeholder="About Us text..." class="w-full bg-obsidian border border-borderDark rounded-xl px-2.5 py-2 text-xs text-white"></textarea>
              <textarea id="lbw-warranty" rows="2" placeholder="Exchange / Return Policy..." class="w-full bg-obsidian border border-borderDark rounded-xl px-2.5 py-2 text-xs text-white"></textarea>
            </div>

            <!-- TAB 2: DELIVERY & BANK -->
            <div id="lbwp-del" class="hidden space-y-2.5">
              <div class="bg-obsidian border border-emeraldAcc/30 rounded-xl p-3 space-y-2">
                <label class="flex items-center justify-between cursor-pointer">
                  <span class="font-bold text-emeraldAcc">⚡ Auto-Sync Stock on every POS Sale / Restock</span>
                  <input id="lbw-autosync" type="checkbox" checked class="accent-gold w-4 h-4" />
                </label>
                <label class="flex items-center justify-between cursor-pointer">
                  <span class="text-gray-300">Auto-Show newly added Stock items on Web</span>
                  <input id="lbw-autopub" type="checkbox" checked class="accent-gold w-4 h-4" />
                </label>
              </div>

              <div>
                <label class="text-[10px] text-gray-400 block mb-1">WhatsApp Number for Orders *</label>
                <input id="lbw-wa" type="tel" placeholder="0771234567" class="w-full bg-obsidian border border-borderDark rounded-xl px-3 py-2 text-xs text-white" />
              </div>

              <div class="grid grid-cols-2 gap-2">
                <div>
                  <label class="text-[10px] text-gray-400 block mb-1">Delivery Fee (Rs.)</label>
                  <input id="lbw-delfee" type="number" min="0" value="0" class="w-full bg-obsidian border border-borderDark rounded-xl px-2.5 py-2 text-xs text-white" />
                </div>
                <div>
                  <label class="text-[10px] text-gray-400 block mb-1">Free Delivery Over (Rs.)</label>
                  <input id="lbw-freeover" type="number" min="0" value="0" class="w-full bg-obsidian border border-borderDark rounded-xl px-2.5 py-2 text-xs text-emeraldAcc font-bold" />
                </div>
              </div>

              <div class="grid grid-cols-3 gap-2">
                <label class="flex items-center gap-1.5 bg-obsidian border border-borderDark rounded-xl p-2 cursor-pointer text-[11px]"><input id="lbw-cod" type="checkbox" checked class="accent-gold" /> COD</label>
                <label class="flex items-center gap-1.5 bg-obsidian border border-borderDark rounded-xl p-2 cursor-pointer text-[11px]"><input id="lbw-pickup" type="checkbox" checked class="accent-gold" /> Pickup</label>
                <label class="flex items-center gap-1.5 bg-obsidian border border-borderDark rounded-xl p-2 cursor-pointer text-[11px]"><input id="lbw-showbank" type="checkbox" checked class="accent-gold" /> Bank</label>
              </div>

              <div class="bg-obsidian border border-borderDark rounded-xl p-3 space-y-2">
                <p class="text-[10px] font-bold text-gold uppercase">Bank Transfer Details (Optional)</p>
                <div class="grid grid-cols-2 gap-2">
                  <input id="lbw-bname" type="text" placeholder="Bank Name (e.g. BOC)" class="bg-card border border-borderDark rounded-lg px-2.5 py-1.5 text-xs text-white" />
                  <input id="lbw-bbranch" type="text" placeholder="Branch" class="bg-card border border-borderDark rounded-lg px-2.5 py-1.5 text-xs text-white" />
                </div>
                <input id="lbw-baccname" type="text" placeholder="Account Holder Name" class="w-full bg-card border border-borderDark rounded-lg px-2.5 py-1.5 text-xs text-white" />
                <input id="lbw-baccno" type="text" placeholder="Account Number" class="w-full bg-card border border-borderDark rounded-lg px-2.5 py-1.5 text-xs font-mono text-goldBright" />
              </div>
            </div>

            <!-- TAB 3: STOCK & DEALS -->
            <div id="lbwp-stock" class="hidden space-y-2.5">
              <div class="flex items-center justify-between gap-1.5 flex-wrap">
                <input id="lbw-psearch" type="text" placeholder="Filter products..." oninput="LakmalWeb.renderWebProducts()" class="flex-1 bg-obsidian border border-borderDark rounded-xl px-3 py-1.5 text-xs text-white" />
                <button type="button" onclick="LakmalWeb.bulkWebVis('instock')" class="px-2 py-1.5 rounded-lg bg-emeraldAcc/15 text-emeraldAcc text-[10px] font-bold">In-Stock</button>
                <button type="button" onclick="LakmalWeb.bulkWebVis('all')" class="px-2 py-1.5 rounded-lg bg-gold/15 text-goldBright text-[10px] font-bold">All</button>
                <button type="button" onclick="LakmalWeb.bulkWebVis('none')" class="px-2 py-1.5 rounded-lg bg-crimsonAcc/15 text-crimsonAcc text-[10px] font-bold">Hide</button>
              </div>
              <div id="lbw-prod-list" class="space-y-2"></div>
            </div>
          </div>

          <div class="p-3.5 border-t border-borderDark">
            <button type="button" id="lbw-save-btn" onclick="LakmalWeb.saveMyWeb()" class="w-full py-3 rounded-xl gold-gradient text-obsidian font-extrabold text-xs shadow-lg active:scale-95 transition">
              <i class="fa-solid fa-cloud-arrow-up mr-1"></i> Save &amp; Publish Online Store Live
            </button>
          </div>
        </div>
      </div>

      <!-- 2. ONLINE ORDERS INBOX MODAL -->
      <div id="modal-lb-orders" class="modal-backdrop fixed inset-0 z-[63] hidden bg-black/85 backdrop-blur-sm flex items-end sm:items-center justify-center">
        <div class="bg-card border-t sm:border border-emeraldAcc/40 rounded-t-3xl sm:rounded-3xl w-full max-w-lg max-h-[90vh] flex flex-col overflow-hidden">
          <div class="p-3.5 border-b border-borderDark flex items-center justify-between">
            <div>
              <h3 class="text-sm font-extrabold text-white flex items-center gap-1.5"><i class="fa-solid fa-bag-shopping text-emeraldAcc"></i> Online Store Orders</h3>
              <p class="text-[10px] text-gray-400">Verify stock before confirming with customer</p>
            </div>
            <button type="button" onclick="B_close('modal-lb-orders')" class="w-8 h-8 rounded-full bg-obsidian text-gray-400 flex items-center justify-center"><i class="fa-solid fa-xmark"></i></button>
          </div>
          <div id="lb-orders-list" class="p-3.5 overflow-y-auto flex-1 space-y-2.5 text-xs"></div>
        </div>
      </div>

      <!-- 3. ORDER LIVE STOCK-CHECK POPUP -->
      <div id="modal-lb-order-check" class="modal-backdrop fixed inset-0 z-[65] hidden bg-black/90 backdrop-blur-sm flex items-end sm:items-center justify-center">
        <div class="bg-card border-t sm:border border-gold/50 rounded-t-3xl sm:rounded-3xl w-full max-w-lg max-h-[92vh] flex flex-col overflow-hidden">
          <div class="p-3.5 border-b border-borderDark flex items-center justify-between">
            <div>
              <h3 id="lboc-title" class="text-sm font-extrabold text-goldBright">Order Stock Check</h3>
              <p id="lboc-sub" class="text-[10.5px] text-gray-400"></p>
            </div>
            <button type="button" onclick="B_close('modal-lb-order-check')" class="w-8 h-8 rounded-full bg-obsidian text-gray-400 flex items-center justify-center"><i class="fa-solid fa-xmark"></i></button>
          </div>
          <div class="p-3.5 overflow-y-auto flex-1 space-y-3 text-xs">
            <div id="lboc-cust" class="bg-obsidian border border-borderDark rounded-xl p-3 space-y-1"></div>
            <div class="flex items-center justify-between">
              <span class="text-[10.5px] font-bold uppercase text-gold">Live POS Stock Comparison</span>
              <button type="button" onclick="LakmalWeb.autoAdjustOrderStock()" class="px-2.5 py-1 rounded-lg bg-amberAcc/15 border border-amberAcc/40 text-amberAcc font-bold text-[10px]">Auto-Adjust to Stock</button>
            </div>
            <div id="lboc-items" class="space-y-2"></div>
            <div id="lboc-totals" class="bg-obsidian border border-gold/30 rounded-xl p-3 space-y-1"></div>
            <input id="lboc-note" type="text" placeholder="Message to customer (shown on live tracker, optional)" class="w-full bg-obsidian border border-borderDark rounded-xl px-3 py-2 text-xs text-white" />
          </div>
          <div class="p-3.5 border-t border-borderDark space-y-2">
            <div class="grid grid-cols-2 gap-2">
              <button type="button" onclick="LakmalWeb.confirmOrderHold()" class="py-2.5 rounded-xl bg-sky-500/20 border border-sky-400/50 text-sky-200 font-extrabold text-xs">✅ Confirm Stock (Hold)</button>
              <button type="button" onclick="LakmalWeb.confirmAndPostBill()" class="py-2.5 rounded-xl bg-emeraldAcc text-obsidian font-extrabold text-xs">🧾 Confirm &amp; Post Bill</button>
            </div>
            <div class="grid grid-cols-2 gap-2">
              <button type="button" onclick="LakmalWeb.whatsappOrderCust()" class="py-2 rounded-xl bg-emeraldAcc/15 border border-emeraldAcc/40 text-emeraldAcc font-bold text-xs"><i class="fa-brands fa-whatsapp mr-1"></i>WhatsApp</button>
              <button type="button" onclick="LakmalWeb.declineOrder()" class="py-2 rounded-xl bg-crimsonAcc/15 border border-crimsonAcc/40 text-crimsonAcc font-bold text-xs">❌ Out of Stock / Decline</button>
            </div>
          </div>
        </div>
      </div>
    `;
    document.body.appendChild(wrap);
  }

  window.B_close = (id) => B().closeModal(id);

  function renderOrdersInbox() {
    const el = document.getElementById('lb-orders-list');
    if (!el) return;
    if (!onlineOrders.length) {
      el.innerHTML = `<div class="text-center py-10 text-gray-500"><i class="fa-solid fa-bag-shopping text-3xl text-gold/40 mb-2"></i><p class="font-bold text-gray-300">No online orders yet</p><p class="text-[11px] mt-1">Share your Online Store link with customers to start receiving live orders here!</p></div>`;
      return;
    }
    el.innerHTML = onlineOrders.map(o => {
      const st = o.status || 'pending';
      const badge = st === 'pending' ? 'bg-amberAcc/20 text-amberAcc'
        : st === 'confirmed' ? 'bg-sky-500/20 text-sky-300'
        : st === 'accepted' ? 'bg-emeraldAcc/20 text-emeraldAcc'
        : 'bg-crimsonAcc/20 text-crimsonAcc';
      return `
        <div onclick="LakmalWeb.openOrderCheck('${esc(o.id)}')" class="bg-obsidian border ${st === 'pending' ? 'border-amberAcc/50' : 'border-borderDark'} rounded-2xl p-3 flex items-center justify-between gap-2 cursor-pointer active:scale-[0.99] transition">
          <div class="min-w-0">
            <div class="flex items-center gap-1.5 flex-wrap">
              <span class="font-mono font-extrabold text-goldBright">${esc(o.orderNo)}</span>
              <span class="text-[9.5px] font-extrabold uppercase px-2 py-0.5 rounded-full ${badge}">${esc(st)}</span>
            </div>
            <p class="font-bold text-white mt-0.5 truncate">${esc(o.customerName)} • ${esc(o.customerPhone || '')}</p>
            <p class="text-[10px] text-gray-400">${esc(o.paymentMethod || 'COD')} • ${(o.items || []).length} items • ${B().fmtDate(o.createdAt)}</p>
          </div>
          <div class="text-right shrink-0">
            <p class="font-extrabold text-white">${B().fmtRs(o.total)}</p>
            <span class="text-[10px] text-gold font-bold">Check →</span>
          </div>
        </div>`;
    }).join('');
  }

  function renderOrderCheckItems() {
    const o = onlineOrders.find(x => x.id === activeCheckOrderId);
    if (!o) return;
    const prods = B().getState().products || [];
    const itemsEl = document.getElementById('lboc-items');
    if (itemsEl) {
      itemsEl.innerHTML = checkDraftItems.map((it, idx) => {
        const p = prods.find(x => x.id === it.id);
        const liveStock = p ? Number(p.stock || 0) : 0;
        const ok = liveStock >= it.qty;
        const stTag = !p ? '<span class="text-gray-400">Custom/Unlinked</span>'
          : ok ? `<span class="text-emeraldAcc font-bold">🟢 IN STOCK (${liveStock})</span>`
          : liveStock > 0 ? `<span class="text-amberAcc font-bold">🟡 ONLY ${liveStock} LEFT</span>`
          : `<span class="text-crimsonAcc font-bold">🔴 OUT OF STOCK</span>`;
        return `
          <div class="bg-obsidian border ${ok ? 'border-borderDark' : 'border-crimsonAcc/50'} rounded-xl p-2.5 flex items-center justify-between gap-2">
            <div class="min-w-0 flex-1">
              <p class="font-bold text-white truncate">${esc(it.name)}</p>
              <p class="text-[10px]">${B().fmtRs(it.price)} • ${stTag}</p>
            </div>
            <div class="flex items-center gap-1 shrink-0">
              <button type="button" onclick="LakmalWeb.chgOrdQty(${idx},-1)" class="w-6 h-6 rounded bg-card border border-borderDark text-white font-bold">-</button>
              <span class="w-7 text-center font-extrabold text-white">${it.qty}</span>
              <button type="button" onclick="LakmalWeb.chgOrdQty(${idx},1)" class="w-6 h-6 rounded bg-card border border-borderDark text-gold font-bold">+</button>
            </div>
          </div>`;
      }).join('') || '<p class="text-center text-crimsonAcc py-3">All items removed</p>';
    }
    const sub = checkDraftItems.reduce((s, i) => s + Number(i.price || 0) * Number(i.qty || 0), 0);
    const del = Number(o.deliveryFee || 0);
    const tot = sub + del;
    const totEl = document.getElementById('lboc-totals');
    if (totEl) {
      totEl.innerHTML = `
        <div class="flex justify-between text-gray-400"><span>Items Subtotal</span><b class="text-white">${B().fmtRs(sub)}</b></div>
        <div class="flex justify-between text-gray-400"><span>Delivery Fee</span><b class="text-white">${del > 0 ? B().fmtRs(del) : 'FREE'}</b></div>
        <div class="flex justify-between text-sm font-extrabold text-goldBright border-t border-borderDark pt-1 mt-1"><span>CONFIRMED TOTAL</span><span>${B().fmtRs(tot)}</span></div>`;
    }
  }

  const api = {
    init() {
      try {
        injectWebUI();
        if (B().isCloudReady?.()) startOnlineOrdersListener();
      } catch (e) { console.warn('LakmalWeb init:', e); }
    },

    onCloudReady() {
      startOnlineOrdersListener();
    },

    scheduleAutoWebStockSync,
    syncStockNow: () => syncPosStockToWeb(false),

    async openMyWeb() {
      const db = B().getDb?.();
      const s = B().getState().settings || {};
      webDoc = null;
      if (db && B().isCloudReady?.()) {
        try {
          const snap = await db.collection('public_stores').doc(getStoreDocId()).get();
          if (snap.exists) webDoc = snap.data();
        } catch (e) {}
      }

      const d = webDoc || {
        enabled: true,
        theme: 'baloon_light',
        accentColor: '#2563eb',
        shopName: s.shopName || 'Lakmal Booshop',
        city: '',
        promoBadge: '⚡ OFFICIAL ONLINE STORE',
        hours: 'Daily 8:00 AM - 8:00 PM',
        tagline: 'Books, Stationery, School Supplies & Photocopy Services',
        announcement: 'Welcome to Lakmal Booshop — Order online with live shop stock!',
        whatsapp: s.shopPhone || '',
        address: s.shopAddress || '',
        deliveryFee: 0,
        freeDeliveryOver: 0,
        allowCOD: true,
        allowPickup: true,
        showBankDetails: true,
        autoSyncStock: true,
        autoPublishNew: true,
        bankDetails: {}
      };
      webDoc = d;

      const setV = (id, v) => { const e = document.getElementById(id); if (e) e.value = v ?? ''; };
      const setC = (id, v) => { const e = document.getElementById(id); if (e) e.checked = Boolean(v); };

      const liveUrl = getLiveShopUrl();
      document.getElementById('lbw-url-lbl').textContent = liveUrl;
      document.getElementById('lbw-open-live').href = liveUrl;

      setC('lbw-enabled', d.enabled !== false);
      setV('lbw-theme', d.theme || 'baloon_light');
      setV('lbw-accent', d.accentColor || (WEB_THEMES[d.theme || 'baloon_light']?.accent) || '#2563eb');
      setV('lbw-name', d.shopName || s.shopName || 'Lakmal Booshop');
      setV('lbw-city', d.city || '');
      setV('lbw-promo', d.promoBadge || '');
      setV('lbw-hours', d.hours || '');
      setV('lbw-tagline', d.tagline || '');
      setV('lbw-announce', d.announcement || '');
      setV('lbw-logo', d.logoUrl || '');
      setV('lbw-hero', d.heroBannerUrl || '');
      setV('lbw-address', d.address || s.shopAddress || '');
      setV('lbw-maps', d.googleMapsUrl || '');
      setV('lbw-about', d.aboutText || '');
      setV('lbw-warranty', d.warrantyPolicy || '');

      setC('lbw-autosync', d.autoSyncStock !== false);
      setC('lbw-autopub', d.autoPublishNew !== false);
      setV('lbw-wa', d.whatsapp || s.shopPhone || '');
      setV('lbw-delfee', d.deliveryFee ?? 0);
      setV('lbw-freeover', d.freeDeliveryOver ?? 0);
      setC('lbw-cod', d.allowCOD !== false);
      setC('lbw-pickup', d.allowPickup !== false);
      setC('lbw-showbank', d.showBankDetails !== false);
      setV('lbw-bname', d.bankDetails?.bankName || '');
      setV('lbw-bbranch', d.bankDetails?.branch || '');
      setV('lbw-baccname', d.bankDetails?.accountName || '');
      setV('lbw-baccno', d.bankDetails?.accountNumber || '');

      const oldMap = {};
      (d.products || []).forEach(p => { oldMap[p.id] = p; });
      webProdDraft = (B().getState().products || []).map(p => {
        const old = oldMap[p.id] || {};
        return {
          id: p.id, name: p.name, sku: p.sku || '', category: p.category || 'General',
          price: Number(p.sellingPrice || 0), stockQty: Number(p.stock || 0),
          show: p.showOnline !== false,
          imageUrl: p.imageUrl || old.imageUrl || '',
          comparePrice: Number(p.comparePrice || old.comparePrice || 0),
          isFeatured: Boolean(p.isFeatured ?? old.isFeatured ?? false),
          description: p.description || old.description || ''
        };
      });

      api.setWebTab('look');
      api.renderWebProducts();
      B().openModal('modal-lb-myweb');
    },

    setWebTab(tab) {
      webTab = tab;
      ['look', 'del', 'stock'].forEach(t => {
        document.getElementById('lbwp-' + t)?.classList.toggle('hidden', t !== tab);
        const btn = document.getElementById('lbwt-' + t);
        if (btn) btn.className = t === tab
          ? 'py-1.5 rounded-xl text-[11px] font-extrabold bg-gold text-obsidian'
          : 'py-1.5 rounded-xl text-[11px] font-bold bg-obsidian border border-borderDark text-gray-400';
      });
    },

    onThemePick() {
      const tk = document.getElementById('lbw-theme')?.value || 'baloon_light';
      const tc = WEB_THEMES[tk];
      if (tc && document.getElementById('lbw-accent')) document.getElementById('lbw-accent').value = tc.accent;
    },

    async uploadAsset(ev, kind) {
      const file = ev.target.files?.[0];
      ev.target.value = '';
      if (!file) return;
      B().showToast(`Uploading ${kind}...`);
      try {
        const url = await B().uploadPhotoToCloudinary(file, kind === 'logo' ? 'logos' : 'banners', kind === 'logo' ? 500 : 1280);
        const target = document.getElementById(kind === 'logo' ? 'lbw-logo' : 'lbw-hero');
        if (target) target.value = url;
        B().showToast(`${kind === 'logo' ? 'Logo' : 'Hero Banner'} uploaded!`);
      } catch (e) {
        B().showToast(e.message || 'Upload failed', 'error');
      }
    },

    renderWebProducts() {
      const el = document.getElementById('lbw-prod-list');
      if (!el) return;
      const q = (document.getElementById('lbw-psearch')?.value || '').toLowerCase();
      const filtered = webProdDraft.filter(p => !q || (p.name || '').toLowerCase().includes(q) || (p.category || '').toLowerCase().includes(q));
      if (!filtered.length) { el.innerHTML = '<p class="text-center text-gray-500 py-6">No products in Stock yet.</p>'; return; }
      el.innerHTML = filtered.map(p => `
        <div class="bg-obsidian border ${p.show ? 'border-emeraldAcc/30' : 'border-borderDark opacity-65'} rounded-xl p-2.5 space-y-2">
          <div class="flex items-center gap-2">
            <input type="checkbox" ${p.show ? 'checked' : ''} onchange="LakmalWeb.updWebProd('${esc(p.id)}','show',this.checked)" class="accent-gold w-4 h-4 shrink-0" />
            ${p.imageUrl ? `<img src="${esc(p.imageUrl)}" class="w-9 h-9 rounded-lg object-cover shrink-0 bg-card" />` : '<div class="w-9 h-9 rounded-lg bg-card flex items-center justify-center text-gray-500 shrink-0"><i class="fa-regular fa-image"></i></div>'}
            <div class="flex-1 min-w-0">
              <p class="font-bold text-white truncate">${esc(p.name)}</p>
              <p class="text-[10px] text-gray-400">${B().fmtRs(p.price)} • Stock: ${p.stockQty}</p>
            </div>
            <label class="px-2 py-1 rounded-lg bg-sky-500/20 border border-sky-400/40 text-sky-300 text-[10px] font-bold cursor-pointer shrink-0">
              <i class="fa-solid fa-camera"></i>
              <input type="file" accept="image/*" onchange="LakmalWeb.uploadProdPhoto(event,'${esc(p.id)}')" class="hidden" />
            </label>
          </div>
          <div class="grid grid-cols-2 gap-2 items-center">
            <input type="number" min="0" value="${p.comparePrice || ''}" placeholder="Old Price (for % OFF)" onchange="LakmalWeb.updWebProd('${esc(p.id)}','comparePrice',Number(this.value||0))" class="bg-card border border-borderDark rounded-lg px-2 py-1 text-[11px] text-gray-200" />
            <label class="flex items-center gap-1.5 text-[11px] text-amberAcc font-bold cursor-pointer"><input type="checkbox" ${p.isFeatured ? 'checked' : ''} onchange="LakmalWeb.updWebProd('${esc(p.id)}','isFeatured',this.checked)" class="accent-gold" /> 🔥 Hot Deal</label>
          </div>
        </div>`).join('');
    },

    updWebProd(pid, field, val) {
      const it = webProdDraft.find(x => x.id === pid);
      if (!it) return;
      it[field] = val;
      if (field === 'show') api.renderWebProducts();
    },

    bulkWebVis(mode) {
      webProdDraft.forEach(p => {
        p.show = mode === 'all' ? true : mode === 'none' ? false : p.stockQty > 0;
      });
      api.renderWebProducts();
    },

    async uploadProdPhoto(ev, pid) {
      const file = ev.target.files?.[0];
      ev.target.value = '';
      if (!file) return;
      B().showToast('Uploading product photo...');
      try {
        const url = await B().uploadPhotoToCloudinary(file, 'products', 850);
        const it = webProdDraft.find(x => x.id === pid);
        if (it) it.imageUrl = url;
        await B().dbSave('products', { imageUrl: url }, pid);
        api.renderWebProducts();
        B().showToast('Photo uploaded & saved!');
      } catch (e) {
        B().showToast(e.message || 'Upload failed', 'error');
      }
    },

    async saveMyWeb() {
      const db = B().getDb?.();
      if (!db || !B().isCloudReady?.()) { B().showToast('Connect to Cloud first!', 'error'); return; }
      const btn = document.getElementById('lbw-save-btn');
      if (btn) { btn.disabled = true; btn.textContent = 'Publishing Online Store...'; }
      try {
        const tk = document.getElementById('lbw-theme')?.value || 'baloon_light';
        const tc = WEB_THEMES[tk] || WEB_THEMES.baloon_light;
        const accentColor = document.getElementById('lbw-accent')?.value || tc.accent;

        // Save item-level web visibility/deals back to POS products
        for (const wp of webProdDraft) {
          const orig = (B().getState().products || []).find(x => x.id === wp.id);
          if (orig && (orig.showOnline !== wp.show || Number(orig.comparePrice || 0) !== Number(wp.comparePrice || 0) || Boolean(orig.isFeatured) !== Boolean(wp.isFeatured) || (orig.imageUrl || '') !== (wp.imageUrl || ''))) {
            await B().dbSave('products', {
              showOnline: wp.show,
              comparePrice: Number(wp.comparePrice || 0),
              isFeatured: Boolean(wp.isFeatured),
              imageUrl: wp.imageUrl || ''
            }, wp.id);
          }
        }

        const publicProducts = webProdDraft.filter(p => p.show).map(p => ({
          id: p.id, name: p.name, sku: p.sku || '', category: p.category || 'General',
          price: Number(p.price || 0), comparePrice: Number(p.comparePrice || 0),
          isFeatured: Boolean(p.isFeatured), inStock: Number(p.stockQty || 0) > 0,
          stockQty: Number(p.stockQty || 0), imageUrl: p.imageUrl || '', description: p.description || ''
        }));

        const payload = {
          slug: getStoreDocId(),
          workspaceId: getStoreDocId(),
          enabled: document.getElementById('lbw-enabled')?.checked !== false,
          theme: tk,
          themeColors: { ...tc, accent: accentColor },
          accentColor,
          shopName: document.getElementById('lbw-name')?.value.trim() || 'Lakmal Booshop',
          city: document.getElementById('lbw-city')?.value.trim() || '',
          promoBadge: document.getElementById('lbw-promo')?.value.trim() || '',
          hours: document.getElementById('lbw-hours')?.value.trim() || '',
          tagline: document.getElementById('lbw-tagline')?.value.trim() || '',
          announcement: document.getElementById('lbw-announce')?.value.trim() || '',
          logoUrl: document.getElementById('lbw-logo')?.value.trim() || '',
          heroBannerUrl: document.getElementById('lbw-hero')?.value.trim() || '',
          address: document.getElementById('lbw-address')?.value.trim() || '',
          googleMapsUrl: document.getElementById('lbw-maps')?.value.trim() || '',
          aboutText: document.getElementById('lbw-about')?.value.trim() || '',
          warrantyPolicy: document.getElementById('lbw-warranty')?.value.trim() || '',
          autoSyncStock: document.getElementById('lbw-autosync')?.checked !== false,
          autoPublishNew: document.getElementById('lbw-autopub')?.checked !== false,
          whatsapp: document.getElementById('lbw-wa')?.value.trim() || '',
          deliveryFee: Math.max(0, Number(document.getElementById('lbw-delfee')?.value || 0)),
          freeDeliveryOver: Math.max(0, Number(document.getElementById('lbw-freeover')?.value || 0)),
          allowCOD: document.getElementById('lbw-cod')?.checked !== false,
          allowPickup: document.getElementById('lbw-pickup')?.checked !== false,
          showBankDetails: document.getElementById('lbw-showbank')?.checked !== false,
          bankDetails: {
            bankName: document.getElementById('lbw-bname')?.value.trim() || '',
            branch: document.getElementById('lbw-bbranch')?.value.trim() || '',
            accountName: document.getElementById('lbw-baccname')?.value.trim() || '',
            accountNumber: document.getElementById('lbw-baccno')?.value.trim() || ''
          },
          products: publicProducts,
          updatedAt: Date.now()
        };

        await db.collection('public_stores').doc(getStoreDocId()).set(payload, { merge: true });
        webDoc = payload;
        B().closeModal('modal-lb-myweb');
        B().showToast(`Online Store Published (${publicProducts.length} items live)!`);
      } catch (e) {
        B().showToast('Publish error: ' + e.message, 'error');
      } finally {
        if (btn) { btn.disabled = false; btn.innerHTML = '<i class="fa-solid fa-cloud-arrow-up mr-1"></i> Save &amp; Publish Online Store Live'; }
      }
    },

    copyWebUrl() {
      const url = getLiveShopUrl();
      navigator.clipboard?.writeText(url);
      B().showToast('Online Store link copied!');
    },

    shareWebWA() {
      const url = getLiveShopUrl();
      const name = webDoc?.shopName || B().getState().settings?.shopName || 'Lakmal Booshop';
      const msg = `📚 *${name} — Official Online Store*\nBrowse our books & stationery with live prices and order directly:\n${url}`;
      window.open(`https://wa.me/?text=${encodeURIComponent(msg)}`, '_blank');
    },

    openOrdersInbox() {
      renderOrdersInbox();
      B().openModal('modal-lb-orders');
    },

    openOrderCheck(orderId) {
      const o = onlineOrders.find(x => x.id === orderId);
      if (!o) return;
      activeCheckOrderId = o.id;
      checkDraftItems = (o.items || []).map(i => ({ ...i }));
      document.getElementById('lboc-title').textContent = `Order #${o.orderNo} (${(o.status || 'pending').toUpperCase()})`;
      document.getElementById('lboc-sub').textContent = `${o.paymentMethod || 'Cash on Delivery'} • ${B().fmtDate(o.createdAt)}`;
      document.getElementById('lboc-cust').innerHTML = `
        <div class="font-bold text-white">${esc(o.customerName)} • <span class="text-goldBright">${esc(o.customerPhone || '')}</span></div>
        ${o.customerAddress ? `<div class="text-gray-300 text-[11px]">📍 ${esc(o.customerAddress)}</div>` : ''}
        ${o.customerNote ? `<div class="text-amberAcc text-[11px]">📝 ${esc(o.customerNote)}</div>` : ''}`;
      document.getElementById('lboc-note').value = o.shopNote || '';
      renderOrderCheckItems();
      B().openModal('modal-lb-order-check');
    },

    chgOrdQty(idx, d) {
      if (!checkDraftItems[idx]) return;
      checkDraftItems[idx].qty = Number(checkDraftItems[idx].qty || 1) + d;
      if (checkDraftItems[idx].qty <= 0) checkDraftItems.splice(idx, 1);
      renderOrderCheckItems();
    },

    autoAdjustOrderStock() {
      const prods = B().getState().products || [];
      checkDraftItems = checkDraftItems.map(it => {
        const p = prods.find(x => x.id === it.id);
        if (!p) return it;
        return { ...it, qty: Math.min(it.qty, Math.max(0, Number(p.stock || 0))) };
      }).filter(it => it.qty > 0);
      renderOrderCheckItems();
      B().showToast('Adjusted quantities to live POS stock!');
    },

    async confirmOrderHold() {
      const o = onlineOrders.find(x => x.id === activeCheckOrderId);
      const db = B().getDb?.();
      if (!o || !db) return;
      const sub = checkDraftItems.reduce((s, i) => s + Number(i.price || 0) * Number(i.qty || 0), 0);
      const tot = sub + Number(o.deliveryFee || 0);
      const note = document.getElementById('lboc-note')?.value.trim() || 'Items verified & reserved in stock!';
      await db.collection('workspaces').doc(getStoreDocId()).collection('onlineOrders').doc(o.id).set({
        status: 'confirmed', items: checkDraftItems, subtotal: sub, total: tot, shopNote: note, updatedAt: Date.now()
      }, { merge: true });
      await updatePublicOrderStatus(o.orderNo, { status: 'confirmed', confirmedTotal: tot, shopNote: note });
      B().closeModal('modal-lb-order-check');
      B().showToast(`Order ${o.orderNo} confirmed!`);
    },

    async confirmAndPostBill() {
      const o = onlineOrders.find(x => x.id === activeCheckOrderId);
      const db = B().getDb?.();
      if (!o || !db || !checkDraftItems.length) return;
      const st = B().getState();
      const nextNum = (st.settings.lastBillNum || 1000) + 1;
      const billNo = `LB-${nextNum}`;
      const now = Date.now();
      const prods = st.products || [];

      const items = checkDraftItems.map(it => {
        const p = prods.find(x => x.id === it.id);
        return {
          id: it.id, name: it.name, sku: p?.sku || '',
          costPrice: Number(p?.costPrice || 0),
          sellingPrice: Number(it.price || 0),
          qty: Number(it.qty || 1),
          isService: !p
        };
      });
      const sub = items.reduce((s, i) => s + i.sellingPrice * i.qty, 0);
      const del = Number(o.deliveryFee || 0);
      if (del > 0) items.push({ id: 'web_del_fee', name: 'Delivery Charge', sku: 'DEL', costPrice: 0, sellingPrice: del, qty: 1, isService: true });
      const total = sub + del;
      const totalCost = items.reduce((s, i) => s + i.costPrice * i.qty, 0);

      const billData = {
        billNo, customerId: null, customerName: o.customerName || 'Online Customer', customerPhone: o.customerPhone || '',
        customRef: `Online #${o.orderNo}`, paymentMode: 'Cash', status: 'Paid',
        items, subtotal: total, discount: 0, total, totalCost, paidAmount: total, dueAmount: 0, createdAt: now
      };
      const billId = await B().dbSave('bills', billData);
      await B().dbSave('settings', { lastBillNum: nextNum }, 'shop_config');

      for (const it of items) {
        if (it.isService) continue;
        const p = prods.find(x => x.id === it.id);
        if (p) await B().dbSave('products', { stock: Math.max(0, Number(p.stock || 0) - it.qty) }, p.id);
      }

      await B().dbSave('transactions', {
        type: 'sale', title: `Online Order Sale (${billNo})`, category: 'POS Sales',
        amount: total, note: `${o.customerName} • ${o.orderNo}`, billId, createdAt: now, auto: true
      });

      const note = document.getElementById('lboc-note')?.value.trim() || `Confirmed & billed (${billNo})`;
      await db.collection('workspaces').doc(getStoreDocId()).collection('onlineOrders').doc(o.id).set({
        status: 'accepted', billNo, items: checkDraftItems, total, shopNote: note, updatedAt: now
      }, { merge: true });
      await updatePublicOrderStatus(o.orderNo, { status: 'accepted', billNo, confirmedTotal: total, shopNote: note });

      B().closeModal('modal-lb-order-check');
      B().closeModal('modal-lb-orders');
      B().showToast(`Order ${o.orderNo} posted as Bill ${billNo}!`);
      if (typeof window.openReceiptModal === 'function') window.openReceiptModal({ ...billData, id: billId });
    },

    async declineOrder() {
      const o = onlineOrders.find(x => x.id === activeCheckOrderId);
      const db = B().getDb?.();
      if (!o || !db) return;
      const note = document.getElementById('lboc-note')?.value.trim() || 'Sorry, some items are currently out of stock.';
      await db.collection('workspaces').doc(getStoreDocId()).collection('onlineOrders').doc(o.id).set({
        status: 'cancelled', shopNote: note, updatedAt: Date.now()
      }, { merge: true });
      await updatePublicOrderStatus(o.orderNo, { status: 'cancelled', shopNote: note });
      B().closeModal('modal-lb-order-check');
      B().showToast(`Order ${o.orderNo} declined`);
    },

    whatsappOrderCust() {
      const o = onlineOrders.find(x => x.id === activeCheckOrderId);
      if (!o) return;
      const sub = checkDraftItems.reduce((s, i) => s + Number(i.price || 0) * Number(i.qty || 0), 0);
      const tot = sub + Number(o.deliveryFee || 0);
      const shop = B().getState().settings?.shopName || 'Lakmal Booshop';
      const note = document.getElementById('lboc-note')?.value.trim() || '';
      const msg = [
        `Hello ${o.customerName},`,
        `Update from *${shop}* regarding your online order *#${o.orderNo}*:`,
        ...checkDraftItems.map(i => `• ${i.name} x${i.qty} = ${B().fmtRs(i.price * i.qty)}`),
        `*Total: ${B().fmtRs(tot)}*`,
        note ? `\nNote: ${note}` : '',
        `\nThank you!`
      ].filter(Boolean).join('\n');
      window.open(`https://wa.me/${B().formatPhoneForWA(o.customerPhone)}?text=${encodeURIComponent(msg)}`, '_blank');
    }
  };

  window.LakmalWeb = api;
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => setTimeout(() => api.init(), 150));
  } else {
    setTimeout(() => api.init(), 150);
  }
})();
