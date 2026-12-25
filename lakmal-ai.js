/* ============================================================================
   LAKMAL BOOSHOP POS v4.0 — STANDALONE GEMINI AI STUDIO
   Zero-risk additive plugin via window.LakmalBridge.
   Supports: Direct Gemini API Key (Cloud-synced to Shop Settings) | Offline AI
   ============================================================================ */
(function () {
  'use strict';

  const B = () => window.LakmalBridge;
  const LS_AI_KEY = 'lb_pos_local_gemini_key_v4';
  const LS_AI_PROFILE = 'lb_pos_ai_profile_v4';

  let chatHistory = [];
  let scannedItems = [];

  const DEFAULT_PROFILE = {
    aiName: 'Lakmal AI',
    ownerCallName: 'Boss',
    language: 'Singlish',
    tone: 'Friendly Business Partner',
    customPrompt: ''
  };

  function esc(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  function formatMdLite(text) {
    return esc(text)
      .replace(/\*\*(.+?)\*\*/g, '<b class="text-goldBright">$1</b>')
      .replace(/\*(.+?)\*/g, '<i>$1</i>')
      .replace(/^###\s+(.+)$/gm, '<div class="font-extrabold text-gold mt-2 mb-1">$1</div>')
      .replace(/^[-•]\s+(.+)$/gm, '<div class="pl-2.5 flex gap-1.5"><span class="text-gold">•</span><span>$1</span></div>')
      .replace(/\n/g, '<br>');
  }

  function getProfile() {
    const st = B()?.getState();
    let local = {};
    try { local = JSON.parse(localStorage.getItem(LS_AI_PROFILE) || '{}'); } catch (e) {}
    return { ...DEFAULT_PROFILE, ...local, ...(st?.settings?.aiProfile || {}) };
  }

  function buildCleanContents(history) {
    const clean = [];
    for (const m of history) {
      const txt = String(m?.text || '').trim();
      if (!txt) continue;
      const role = m.role === 'user' ? 'user' : 'model';
      if (clean.length === 0 && role !== 'user') continue;
      if (clean.length > 0 && clean[clean.length - 1].role === role) {
        clean[clean.length - 1].parts.push({ text: txt });
      } else {
        clean.push({ role, parts: [{ text: txt }] });
      }
    }
    return clean;
  }

  function getAiKey() {
    const st = B()?.getState();
    const cloudKey = String(st?.settings?.geminiApiKey || '').trim();
    const localKey = (localStorage.getItem(LS_AI_KEY) || '').trim();
    return cloudKey || localKey;
  }

  // ==================== BUSINESS TELEMETRY ENGINE (READ-ONLY) ====================
  function computeShopAnalytics() {
    const st = B().getState();
    const now = Date.now();
    const startToday = new Date(); startToday.setHours(0, 0, 0, 0);
    const t0 = startToday.getTime();
    const t7 = now - 7 * 86400000;
    const t30 = now - 30 * 86400000;

    const validBills = (st.bills || []).filter(b => b.status !== 'Voided');
    const sumBills = (arr) => arr.reduce((acc, b) => {
      acc.sales += Number(b.total || 0);
      acc.paid += Number(b.paidAmount ?? b.total ?? 0);
      acc.due += Number(b.dueAmount || 0);
      acc.cost += Number(b.totalCost || 0);
      acc.count += 1;
      return acc;
    }, { sales: 0, paid: 0, due: 0, cost: 0, count: 0 });

    const todayB = sumBills(validBills.filter(b => (b.createdAt || 0) >= t0));
    const weekB = sumBills(validBills.filter(b => (b.createdAt || 0) >= t7));
    const monthB = sumBills(validBills.filter(b => (b.createdAt || 0) >= t30));

    const opExp = (ts) => (st.transactions || [])
      .filter(t => t.type === 'expense' && t.category !== 'Stock Purchase' && (t.createdAt || 0) >= ts)
      .reduce((s, t) => s + Number(t.amount || 0), 0);

    const expensesToday = opExp(t0);
    const expensesMonth = opExp(t30);

    const sold30 = {};
    const rev30 = {};
    validBills.filter(b => (b.createdAt || 0) >= t30).forEach(b => {
      (b.items || []).forEach(it => {
        const key = it.id || it.name;
        sold30[key] = (sold30[key] || 0) + Number(it.qty || 0);
        rev30[key] = (rev30[key] || 0) + (Number(it.sellingPrice || 0) * Number(it.qty || 0));
      });
    });

    const products = st.products || [];
    const lowStock = products.filter(p => Number(p.stock || 0) <= Number(p.lowStockAlert || 5));
    const forecast = products.map(p => {
      const q30 = sold30[p.id] || sold30[p.name] || 0;
      const dailyRate = q30 / 30;
      const curStock = Number(p.stock || 0);
      const daysLeft = dailyRate > 0 ? Math.floor(curStock / dailyRate) : (curStock <= Number(p.lowStockAlert || 5) ? 0 : 999);
      const marginPct = Number(p.sellingPrice || 0) > 0
        ? ((Number(p.sellingPrice) - Number(p.costPrice || 0)) / Number(p.sellingPrice)) * 100 : 0;
      const recOrder = dailyRate > 0 ? Math.max(5, Math.ceil(dailyRate * 14) - curStock) : Math.max(5, Number(p.lowStockAlert || 5) * 2 - curStock);
      return {
        id: p.id, name: p.name, sku: p.sku || '', category: p.category || 'General',
        stock: curStock, costPrice: Number(p.costPrice || 0), sellingPrice: Number(p.sellingPrice || 0),
        sold30: q30, rev30: rev30[p.id] || 0, dailyRate, daysLeft, marginPct, recOrder: Math.max(0, recOrder)
      };
    });

    const urgentRestock = forecast.filter(f => f.daysLeft <= 10 || f.stock <= 3).sort((a, b) => a.daysLeft - b.daysLeft).slice(0, 12);
    const deadStock = forecast.filter(f => f.stock > 0 && f.sold30 === 0).sort((a, b) => (b.stock * b.costPrice) - (a.stock * a.costPrice)).slice(0, 10);
    const topSellers = [...forecast].filter(f => f.sold30 > 0).sort((a, b) => b.rev30 - a.rev30).slice(0, 8);
    const lowMargin = forecast.filter(f => f.costPrice > 0 && f.marginPct < 12).slice(0, 8);

    const debtors = (st.customers || []).filter(c => Number(c.balance || 0) > 0).sort((a, b) => (b.balance || 0) - (a.balance || 0));
    const totalCreditDue = debtors.reduce((s, c) => s + Number(c.balance || 0), 0);

    const activeLoans = (st.bizLoans || []).filter(l => Number(l.remainingBalance || 0) > 0);
    const totalLoanLiability = activeLoans.reduce((s, l) => s + Number(l.remainingBalance || 0), 0);

    const unpaidInvoices = (st.invoices || []).filter(i => i.docType !== 'Quotation' && i.status !== 'Paid');
    const unpaidInvTotal = unpaidInvoices.reduce((s, i) => s + Number(i.dueAmount || 0), 0);

    return {
      shopName: st.settings?.shopName || 'Lakmal Booshop',
      today: { ...todayB, expenses: expensesToday, grossProfit: todayB.sales - todayB.cost, netProfit: (todayB.sales - todayB.cost) - expensesToday },
      week: { ...weekB, grossProfit: weekB.sales - weekB.cost },
      month: { ...monthB, expenses: expensesMonth, grossProfit: monthB.sales - monthB.cost, netProfit: (monthB.sales - monthB.cost) - expensesMonth },
      productCount: products.length,
      stockCostValue: products.reduce((s, p) => s + Number(p.costPrice || 0) * Number(p.stock || 0), 0),
      lowStockCount: lowStock.length,
      urgentRestock, deadStock, topSellers, lowMargin,
      debtors: debtors.slice(0, 10), totalCreditDue, debtorCount: debtors.length,
      totalLoanLiability, activeLoanCount: activeLoans.length,
      unpaidInvoiceCount: unpaidInvoices.length, unpaidInvTotal
    };
  }

  function buildSystemInstruction() {
    const p = getProfile();
    const a = computeShopAnalytics();
    const fmt = B().fmtRs;

    const langRule = p.language === 'Sinhala' ? 'Always reply in natural, clear Sinhala (සිංහල).'
      : p.language === 'Singlish' ? 'Reply in friendly Sri Lankan Sinhala/Singlish mix (mostly Sinhala with natural English business terms like Profit, Stock, Margin, Credit).'
      : p.language === 'English' ? 'Always reply in clear, concise business English.'
      : 'Match the exact language the user writes in (Sinhala, Singlish, or English).';

    return [
      `You are "${p.aiName}", the personalized AI Business Assistant for "${a.shopName}" (Bookshop & Stationery, Sri Lanka, Currency: LKR Rs.).`,
      `Address the shop owner as "${p.ownerCallName}". Tone: ${p.tone}. ${langRule}`,
      p.customPrompt ? `Owner's custom instructions: ${p.customPrompt}` : '',
      `Use ONLY the live shop numbers below. Keep answers practical and concise.`,
      `\n--- LIVE SHOP SNAPSHOT ---`,
      `Today: ${a.today.count} bills | Sales: ${fmt(a.today.sales)} | Gross Profit: ${fmt(a.today.grossProfit)} | Op. Expenses: ${fmt(a.today.expenses)} | Net Profit: ${fmt(a.today.netProfit)}`,
      `Last 7 Days: ${a.week.count} bills | Sales: ${fmt(a.week.sales)} | Gross Profit: ${fmt(a.week.grossProfit)}`,
      `Last 30 Days: ${a.month.count} bills | Sales: ${fmt(a.month.sales)} | Op. Expenses: ${fmt(a.month.expenses)} | Net Profit: ${fmt(a.month.netProfit)}`,
      `Inventory: ${a.productCount} products | Cost Value: ${fmt(a.stockCostValue)} | Low Stock: ${a.lowStockCount} items`,
      `Top Sellers (30d): ${a.topSellers.map(x => `${x.name} (qty:${x.sold30}, rev:${fmt(x.rev30)})`).join('; ') || 'None yet'}`,
      `Urgent Restock: ${a.urgentRestock.slice(0, 6).map(x => `${x.name} (left:${x.stock}, ~${x.daysLeft}d, rec:+${x.recOrder})`).join('; ') || 'All healthy'}`,
      `Dead Stock (0 sales 30d): ${a.deadStock.slice(0, 6).map(x => `${x.name} (qty:${x.stock})`).join('; ') || 'None'}`,
      `Customer Credit Due: ${fmt(a.totalCreditDue)} across ${a.debtorCount} clients. Top debtors: ${a.debtors.slice(0, 5).map(c => `${c.name}: ${fmt(c.balance)}`).join('; ') || 'None'}`,
      `Business Loans Remaining: ${fmt(a.totalLoanLiability)} (${a.activeLoanCount} active) | Unpaid Invoices: ${a.unpaidInvoiceCount} (${fmt(a.unpaidInvTotal)})`
    ].filter(Boolean).join('\n');
  }

  function localSmartAnswer(question) {
    const q = String(question || '').toLowerCase();
    const a = computeShopAnalytics();
    const p = getProfile();
    const fmt = B().fmtRs;

    if (/profit|ලාභ|laaba|labha|today|අද|ada|sales|විකුණුම්/.test(q)) {
      return `**${a.shopName} — අද සහ මාසික වාර්තාව (${p.ownerCallName})**\n• අද මුළු විකුණුම්: **${fmt(a.today.sales)}** (බිල් ${a.today.count})\n• අද මෙහෙයුම් වියදම්: **${fmt(a.today.expenses)}**\n• අද ඇත්ත Net Profit: **${fmt(a.today.netProfit)}**\n• පහුගිය දින 30 විකුණුම්: **${fmt(a.month.sales)}** | Net Profit: **${fmt(a.month.netProfit)}**`;
    }
    if (/stock|ස්ටොක්|restock|low|අඩු|ඉවර|order|dead/.test(q)) {
      const urg = a.urgentRestock.slice(0, 5).map(x => `• **${x.name}** — ඉතිරි: ${x.stock} (ගෙනෙන්න: +${x.recOrder})`).join('\n') || '• දැනට අවසන් වීමට ආසන්න භාණ්ඩ නැත ✅';
      const dead = a.deadStock.slice(0, 4).map(x => `• ${x.name} (Stock: ${x.stock})`).join('\n') || '• නැත';
      return `**Stock Health Report (${a.productCount} Items | Value: ${fmt(a.stockCostValue)})**\n### ඉක්මනින් Order කළ යුතු භාණ්ඩ:\n${urg}\n### Dead Stock (දින 30ක් නොවිකුණුන):\n${dead}`;
    }
    if (/credit|loan|ණය|naya|debtor|customer|පාරිභෝගික/.test(q)) {
      const top = a.debtors.slice(0, 5).map(c => `• **${c.name}** (${c.phone || 'No phone'}): **${fmt(c.balance)}**`).join('\n') || '• ණය ශේෂ ඇති පාරිභෝගිකයන් නැත ✅';
      return `**ණය සහ ගෙවීම් සාරාංශය**\n• ලැබිය යුතු පාරිභෝගික ණය: **${fmt(a.totalCreditDue)}** (${a.debtorCount} දෙනෙක්)\n${top}\n• ව්‍යාපාරික බැංකු ණය ඉතිරිය: **${fmt(a.totalLoanLiability)}** | නොගෙවූ Invoices: **${a.unpaidInvoiceCount}**`;
    }
    if (/top|best|වැඩියෙන්|fast|selling/.test(q)) {
      const list = a.topSellers.slice(0, 6).map((x, i) => `• ${i + 1}. **${x.name}** — විකිණුනේ: ${x.sold30} | ආදායම: **${fmt(x.rev30)}**`).join('\n') || '• තවම විකුණුම් දත්ත ප්‍රමාණවත් නැත.';
      return `**වැඩියෙන්ම විකිණෙන භාණ්ඩ (පහුගිය දින 30)**\n${list}`;
    }
    return `**${p.aiName} — ${a.shopName} Live Snapshot (${p.ownerCallName})**\n• අද විකුණුම්: **${fmt(a.today.sales)}** | Net Profit: **${fmt(a.today.netProfit)}**\n• Low Stock: **${a.lowStockCount}** items | Customer Credit: **${fmt(a.totalCreditDue)}**\n• Business Loans: **${fmt(a.totalLoanLiability)}** | Unpaid Invoices: **${a.unpaidInvoiceCount}**\n\n💡 *Local Smart AI මගින් පිළිතුරු දෙන ලදී. Bill Scan සහ සම්පූර්ණ Gemini AI සඳහා **Personalize** ටැබ් එකේ නොමිලේ Gemini API Key එක දාන්න.*`;
  }

  async function callGemini({ contents, systemInstruction, generationConfig = null }) {
    const apiKey = getAiKey();
    if (!apiKey || !navigator.onLine) {
      return { ok: false, offline: true, error: 'Add Gemini API Key in Personalize tab' };
    }
    const models = ['gemini-flash-latest', 'gemini-3.5-flash-lite', 'gemini-2.5-flash'];
    let lastErr = 'Gemini API error';
    for (const m of models) {
      try {
        const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(m)}:generateContent?key=${encodeURIComponent(apiKey)}`;
        const res = await fetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            contents,
            systemInstruction: systemInstruction ? { parts: [{ text: systemInstruction }] } : undefined,
            generationConfig: generationConfig || undefined
          })
        });
        const data = await res.json();
        if (res.ok) {
          const text = (data?.candidates?.[0]?.content?.parts || []).map(pt => pt.text || '').join('\n').trim();
          if (text) return { ok: true, text, model: m };
        }
        lastErr = data?.error?.message || `HTTP ${res.status}`;
        if (![404, 429, 503].includes(res.status)) break;
      } catch (e) {
        lastErr = e.message || 'Network error';
      }
    }
    return { ok: false, error: lastErr };
  }

  // ==================== UI INJECTION ====================
  function injectAIButtonsAndModal() {
    const headerRight = document.querySelector('#app-shell header > div:last-child');
    if (headerRight && !document.getElementById('header-ai-btn')) {
      const btn = document.createElement('button');
      btn.id = 'header-ai-btn';
      btn.type = 'button';
      btn.onclick = () => api.openStudio('chat');
      btn.className = 'px-2.5 h-10 rounded-xl bg-gradient-to-r from-[#d4af37]/25 to-[#a855f7]/25 border border-gold/60 text-goldBright font-extrabold text-xs flex items-center gap-1 shadow-md active:scale-95 transition';
      btn.innerHTML = `<i class="fa-solid fa-wand-magic-sparkles text-goldBright"></i><span>AI</span>`;
      headerRight.insertBefore(btn, headerRight.lastElementChild);
    }

    const stockSearch = document.getElementById('stock-search');
    if (stockSearch && !document.getElementById('stock-ai-scan-btn')) {
      const bar = stockSearch.parentElement?.parentElement;
      if (bar) {
        const scanBtn = document.createElement('button');
        scanBtn.id = 'stock-ai-scan-btn';
        scanBtn.type = 'button';
        scanBtn.onclick = () => api.openStudio('scanner');
        scanBtn.className = 'px-3 py-2.5 rounded-xl bg-purple-500/20 border border-purple-400/50 text-purple-300 font-bold text-xs flex items-center gap-1.5 active:scale-95 transition shrink-0';
        scanBtn.innerHTML = `<i class="fa-solid fa-camera"></i> AI Scan`;
        bar.appendChild(scanBtn);
      }
    }

    if (document.getElementById('modal-lakmal-ai')) return;
    const modalContainer = document.createElement('div');
    modalContainer.id = 'lakmal-ai-modals';
    modalContainer.innerHTML = `
      <div id="modal-lakmal-ai" class="modal-backdrop fixed inset-0 z-[62] hidden bg-black/85 backdrop-blur-sm flex items-end sm:items-center justify-center">
        <div class="bg-card border-t sm:border border-gold/40 rounded-t-3xl sm:rounded-3xl w-full max-w-lg h-[90vh] sm:h-[85vh] flex flex-col overflow-hidden shadow-2xl">
          <div class="p-3.5 border-b border-borderDark flex items-center justify-between gap-2 bg-gradient-to-r from-obsidian to-[#1a1524]">
            <div class="flex items-center gap-2.5 min-w-0">
              <div class="w-9 h-9 rounded-xl gold-gradient text-obsidian flex items-center justify-center font-black shadow shrink-0">
                <i class="fa-solid fa-wand-magic-sparkles"></i>
              </div>
              <div class="min-w-0">
                <h3 id="ai-studio-title" class="text-sm font-extrabold text-white truncate">Lakmal AI Assistant</h3>
                <p id="ai-studio-badge" class="text-[10px] text-goldBright font-semibold truncate">Smart Bookshop Intelligence</p>
              </div>
            </div>
            <button type="button" onclick="LakmalAI.closeStudio()" class="w-8 h-8 rounded-full bg-obsidian text-gray-400 flex items-center justify-center shrink-0">
              <i class="fa-solid fa-xmark"></i>
            </button>
          </div>

          <div class="px-2.5 py-2 bg-obsidian border-b border-borderDark flex items-center gap-1 overflow-x-auto no-scrollbar">
            <button type="button" id="aitab-chat" onclick="LakmalAI.setTab('chat')" class="px-2.5 py-1.5 rounded-xl text-[11px] font-bold bg-gold text-obsidian shrink-0"><i class="fa-solid fa-comments mr-1"></i>Analyst</button>
            <button type="button" id="aitab-scanner" onclick="LakmalAI.setTab('scanner')" class="px-2.5 py-1.5 rounded-xl text-[11px] font-bold bg-card text-gray-300 border border-borderDark shrink-0"><i class="fa-solid fa-camera mr-1"></i>Bill Scan</button>
            <button type="button" id="aitab-stock" onclick="LakmalAI.setTab('stock')" class="px-2.5 py-1.5 rounded-xl text-[11px] font-bold bg-card text-gray-300 border border-borderDark shrink-0"><i class="fa-solid fa-stethoscope mr-1"></i>Stock Doc</button>
            <button type="button" id="aitab-studio" onclick="LakmalAI.setTab('studio')" class="px-2.5 py-1.5 rounded-xl text-[11px] font-bold bg-card text-gray-300 border border-borderDark shrink-0"><i class="fa-solid fa-bullhorn mr-1"></i>Marketing</button>
            <button type="button" id="aitab-profile" onclick="LakmalAI.setTab('profile')" class="px-2.5 py-1.5 rounded-xl text-[11px] font-bold bg-card text-gray-300 border border-borderDark shrink-0"><i class="fa-solid fa-sliders mr-1"></i>Setup</button>
          </div>

          <!-- TAB 1: ANALYST CHAT -->
          <div id="aipane-chat" class="flex-1 flex flex-col min-h-0">
            <div class="px-3 pt-2.5 pb-1.5 flex items-center gap-1.5 overflow-x-auto no-scrollbar">
              <button type="button" onclick="LakmalAI.quickAsk('අද ඇත්ත ලාභය සහ මේ මාසයේ තත්ත්වය කොහොමද?')" class="px-2.5 py-1 rounded-full bg-obsidian border border-gold/30 text-[10.5px] font-semibold text-goldBright shrink-0">💰 අද ලාභය?</button>
              <button type="button" onclick="LakmalAI.quickAsk('ඉක්මනින් ඉවර වෙන්න යන භාණ්ඩ සහ order කරන්න ඕන ප්‍රමාණ මොනාද?')" class="px-2.5 py-1 rounded-full bg-obsidian border border-borderDark text-[10.5px] font-semibold text-gray-300 shrink-0">📦 Low Stock</button>
              <button type="button" onclick="LakmalAI.quickAsk('වැඩිම ණය තියෙන පාරිභෝගිකයන් කවුද?')" class="px-2.5 py-1 rounded-full bg-obsidian border border-borderDark text-[10.5px] font-semibold text-gray-300 shrink-0">👥 ණයකාරයෝ</button>
              <button type="button" onclick="LakmalAI.quickAsk('මේ සතියේ වැඩියෙන්ම විකිණුන පොත්/භාණ්ඩ මොනාද?')" class="px-2.5 py-1 rounded-full bg-obsidian border border-borderDark text-[10.5px] font-semibold text-gray-300 shrink-0">🔥 Top Sellers</button>
            </div>
            <div id="ai-chat-messages" class="flex-1 overflow-y-auto p-3 space-y-2.5 text-xs"></div>
            <div class="p-2.5 border-t border-borderDark bg-obsidian flex items-center gap-2">
              <input id="ai-chat-input" type="text" placeholder="Ask anything (සිංහල / Singlish / English)..."
                onkeydown="if(event.key==='Enter') LakmalAI.sendChat()"
                class="flex-1 bg-card border border-borderDark rounded-xl px-3 py-2.5 text-xs text-white placeholder-gray-500 focus:outline-none focus:border-gold" />
              <button id="ai-chat-send-btn" type="button" onclick="LakmalAI.sendChat()" class="px-3.5 py-2.5 rounded-xl gold-gradient text-obsidian font-extrabold text-xs shrink-0 active:scale-95 transition">
                <i class="fa-solid fa-paper-plane"></i>
              </button>
            </div>
          </div>

          <!-- TAB 2: SUPPLIER BILL SCANNER -->
          <div id="aipane-scanner" class="hidden flex-1 overflow-y-auto p-3.5 space-y-3 text-xs">
            <div class="bg-obsidian border border-gold/30 rounded-2xl p-3.5 space-y-2.5">
              <h4 class="font-extrabold text-goldBright flex items-center gap-1.5">
                <i class="fa-solid fa-camera-retro"></i> AI Supplier Bill Scanner (Photo → Stock)
              </h4>
              <p class="text-[11px] text-gray-400">
                Take a photo of your supplier invoice (printed or handwritten). Gemini AI reads all items, qty &amp; cost — you review and save straight to Stock!
              </p>
              <label class="w-full py-3 rounded-xl gold-gradient text-obsidian font-extrabold text-xs flex items-center justify-center gap-2 cursor-pointer shadow active:scale-95 transition">
                <i class="fa-solid fa-cloud-arrow-up"></i> Capture / Upload Supplier Bill Photo
                <input id="ai-bill-file" type="file" accept="image/*" capture="environment" onchange="LakmalAI.handleBillPhoto(event)" class="hidden" />
              </label>
              <div id="ai-scan-status" class="hidden text-[11px] text-goldBright font-semibold text-center py-1"></div>
            </div>

            <div id="ai-scan-results-wrap" class="hidden space-y-2.5">
              <div class="flex items-center justify-between">
                <span class="text-[11px] font-extrabold text-white">Extracted Items Preview (<span id="ai-scan-count">0</span>)</span>
                <label class="flex items-center gap-1.5 text-[10.5px] text-gray-300 cursor-pointer">
                  <input id="ai-scan-log-exp" type="checkbox" checked class="accent-gold" /> Log as Expense
                </label>
              </div>
              <div id="ai-scan-items-list" class="space-y-2"></div>
              <button type="button" onclick="LakmalAI.commitScannedItems()" class="w-full py-3 rounded-xl bg-emeraldAcc text-obsidian font-extrabold text-xs shadow-lg active:scale-95 transition">
                <i class="fa-solid fa-check-double mr-1"></i> Confirm &amp; Save All to Shop Stock
              </button>
            </div>
          </div>

          <!-- TAB 3: STOCK DOCTOR -->
          <div id="aipane-stock" class="hidden flex-1 overflow-y-auto p-3.5 space-y-3 text-xs">
            <div class="flex items-center justify-between">
              <h4 class="font-extrabold text-white flex items-center gap-1.5"><i class="fa-solid fa-chart-line text-gold"></i> 30-Day Stock Velocity &amp; Forecast</h4>
              <button type="button" onclick="LakmalAI.sendSupplierOrderWA()" class="px-2.5 py-1.5 rounded-lg bg-emeraldAcc/15 border border-emeraldAcc/40 text-emeraldAcc font-bold text-[10.5px]">
                <i class="fa-brands fa-whatsapp mr-1"></i> Order List WA
              </button>
            </div>
            <div id="ai-stock-doctor-body" class="space-y-3"></div>
          </div>

          <!-- TAB 4: MARKETING & CREDIT STUDIO -->
          <div id="aipane-studio" class="hidden flex-1 overflow-y-auto p-3.5 space-y-3.5 text-xs">
            <div class="bg-obsidian border border-borderDark rounded-2xl p-3 space-y-2.5">
              <h4 class="font-extrabold text-goldBright"><i class="fa-solid fa-hand-holding-dollar mr-1"></i> Smart Credit Reminder Drafter</h4>
              <div class="grid grid-cols-2 gap-2">
                <select id="ai-cred-cust" class="bg-card border border-borderDark rounded-xl px-2.5 py-2 text-xs text-white"></select>
                <select id="ai-cred-tone" class="bg-card border border-borderDark rounded-xl px-2.5 py-2 text-xs text-goldBright font-bold">
                  <option value="Polite & Friendly">Polite / සුහද</option>
                  <option value="Professional Firm">Firm / විධිමත්</option>
                  <option value="Urgent Final Notice">Urgent / හදිසි</option>
                </select>
              </div>
              <button type="button" onclick="LakmalAI.draftCreditMessage()" class="w-full py-2.5 rounded-xl bg-gold/20 border border-gold/50 text-goldBright font-extrabold text-xs">
                <i class="fa-solid fa-wand-magic-sparkles mr-1"></i> Generate Reminder
              </button>
            </div>

            <div class="bg-obsidian border border-borderDark rounded-2xl p-3 space-y-2.5">
              <h4 class="font-extrabold text-emeraldAcc"><i class="fa-solid fa-bullhorn mr-1"></i> WhatsApp &amp; Facebook Promo Writer</h4>
              <div class="grid grid-cols-2 gap-2">
                <select id="ai-promo-goal" class="bg-card border border-borderDark rounded-xl px-2.5 py-2 text-xs text-white">
                  <option value="School Season & Booklist Offer">School Season / Booklist</option>
                  <option value="Clear Dead Stock with Discount">Dead Stock Clearance</option>
                  <option value="Weekend Flash Sale">Weekend Special Offer</option>
                  <option value="New Arrivals Announcement">New Stock Arrival</option>
                </select>
                <input id="ai-promo-extra" type="text" placeholder="Offer e.g. 10% OFF" class="bg-card border border-borderDark rounded-xl px-2.5 py-2 text-xs text-white" />
              </div>
              <button type="button" onclick="LakmalAI.draftPromoPost()" class="w-full py-2.5 rounded-xl bg-emeraldAcc/20 border border-emeraldAcc/50 text-emeraldAcc font-extrabold text-xs">
                <i class="fa-solid fa-sparkles mr-1"></i> Write Promo Post
              </button>
            </div>

            <div class="space-y-2">
              <label class="text-[10px] font-bold uppercase text-gray-400">Generated Message (Editable)</label>
              <textarea id="ai-studio-output" rows="5" placeholder="Your AI-generated message will appear here..." class="w-full bg-obsidian border border-borderDark rounded-xl p-3 text-xs text-white focus:outline-none focus:border-gold"></textarea>
              <div class="grid grid-cols-2 gap-2">
                <button type="button" onclick="LakmalAI.copyStudioOutput()" class="py-2.5 rounded-xl bg-card border border-borderDark text-gray-200 font-bold text-xs"><i class="fa-solid fa-copy mr-1"></i> Copy Text</button>
                <button type="button" onclick="LakmalAI.sendStudioWhatsApp()" class="py-2.5 rounded-xl bg-emeraldAcc text-obsidian font-extrabold text-xs"><i class="fa-brands fa-whatsapp mr-1"></i> Open WhatsApp</button>
              </div>
            </div>
          </div>

          <!-- TAB 5: SETUP & PERSONALIZE -->
          <div id="aipane-profile" class="hidden flex-1 overflow-y-auto p-3.5 space-y-3 text-xs">
            <div class="bg-obsidian border border-gold/40 rounded-2xl p-3.5 space-y-2.5">
              <div class="flex items-center justify-between">
                <span class="text-[11px] font-extrabold text-goldBright"><i class="fa-solid fa-key mr-1"></i> Gemini AI API Key (Free Google AI Studio)</span>
                <span id="aip-conn-pill" class="text-[10px] font-bold px-2 py-0.5 rounded bg-gold/15 text-goldBright">Checking...</span>
              </div>
              <p class="text-[10px] text-gray-400">Paste your free Gemini API Key once — saved to your shop Cloud so every shop phone works automatically!</p>
              <div class="flex gap-1.5">
                <input id="aip-local-key" type="password" placeholder="AIzaSy... (from aistudio.google.com)" class="flex-1 bg-card border border-borderDark rounded-xl px-2.5 py-2 text-xs text-white font-mono" />
                <button type="button" onclick="LakmalAI.saveApiKey()" class="px-3 py-2 rounded-xl gold-gradient text-obsidian font-extrabold text-xs shrink-0">Save</button>
              </div>
              <button type="button" id="aip-test-btn" onclick="LakmalAI.testConnection()" class="w-full py-2 rounded-xl bg-emeraldAcc/15 border border-emeraldAcc/40 text-emeraldAcc font-extrabold text-xs">
                <i class="fa-solid fa-plug-circle-check mr-1"></i> Test Gemini AI Connection
              </button>
              <p id="aip-test-out" class="text-[10.5px] font-mono text-gray-400 hidden"></p>
            </div>

            <div class="bg-obsidian border border-borderDark rounded-2xl p-3.5 space-y-3">
              <h4 class="font-extrabold text-white"><i class="fa-solid fa-user-astronaut text-gold mr-1"></i> Personalize Your AI</h4>
              <div class="grid grid-cols-2 gap-2">
                <div>
                  <label class="text-[10px] text-gray-400 block mb-1">AI Name</label>
                  <input id="aip-name" type="text" placeholder="Lakmal AI" class="w-full bg-card border border-borderDark rounded-xl px-3 py-2 text-xs text-white" />
                </div>
                <div>
                  <label class="text-[10px] text-gray-400 block mb-1">Call Me</label>
                  <input id="aip-owner" type="text" placeholder="Boss / Lakmal" class="w-full bg-card border border-borderDark rounded-xl px-3 py-2 text-xs text-white" />
                </div>
              </div>
              <div class="grid grid-cols-2 gap-2">
                <div>
                  <label class="text-[10px] text-gray-400 block mb-1">Language</label>
                  <select id="aip-lang" class="w-full bg-card border border-borderDark rounded-xl px-2.5 py-2 text-xs font-bold text-goldBright">
                    <option value="Singlish">Sinhala + English (Singlish)</option>
                    <option value="Sinhala">Pure Sinhala (සිංහල)</option>
                    <option value="English">English</option>
                    <option value="Auto">Auto Match</option>
                  </select>
                </div>
                <div>
                  <label class="text-[10px] text-gray-400 block mb-1">AI Style</label>
                  <select id="aip-tone" class="w-full bg-card border border-borderDark rounded-xl px-2.5 py-2 text-xs text-white">
                    <option value="Friendly Business Partner">Friendly Partner</option>
                    <option value="Strict Financial Auditor">Strict Auditor</option>
                    <option value="Short & Direct Executive">Short &amp; Direct</option>
                  </select>
                </div>
              </div>
              <div>
                <label class="text-[10px] text-gray-400 block mb-1">Custom Instructions (Optional)</label>
                <textarea id="aip-custom" rows="2" placeholder="e.g. Give short Sinhala tips for bookshop stock & credit recovery." class="w-full bg-card border border-borderDark rounded-xl px-3 py-2 text-xs text-white"></textarea>
              </div>
              <button type="button" onclick="LakmalAI.savePersonalization()" class="w-full py-2.5 rounded-xl bg-gold/20 border border-gold/40 text-goldBright font-extrabold text-xs">Save Personalization</button>
            </div>
          </div>
        </div>
      </div>
    `;
    document.body.appendChild(modalContainer);
  }

  function renderChat() {
    const el = document.getElementById('ai-chat-messages');
    if (!el) return;
    const p = getProfile();
    if (!chatHistory.length) {
      const a = computeShopAnalytics();
      chatHistory.push({
        role: 'model',
        text: `ආයුබෝවන් **${p.ownerCallName}**! මම **${p.aiName}** — **${a.shopName}** හි ඔබේ AI සහායකයා. අද විකුණුම් **${B().fmtRs(a.today.sales)}** (බිල් ${a.today.count}). මොනවාද දැනගන්න ඕනි?`
      });
    }
    el.innerHTML = chatHistory.map(m => {
      const isU = m.role === 'user';
      return `<div class="flex ${isU ? 'justify-end' : 'justify-start'}"><div class="${isU ? 'bg-gold text-obsidian font-semibold rounded-2xl rounded-br-sm' : 'bg-obsidian border border-borderDark text-gray-100 rounded-2xl rounded-bl-sm'} px-3.5 py-2.5 max-w-[88%] leading-relaxed">${isU ? esc(m.text) : formatMdLite(m.text)}</div></div>`;
    }).join('');
    el.scrollTop = el.scrollHeight;
  }

  function renderStockDoctor() {
    const body = document.getElementById('ai-stock-doctor-body');
    if (!body) return;
    const a = computeShopAnalytics();
    const fmt = B().fmtRs;
    const urgHtml = a.urgentRestock.length
      ? a.urgentRestock.map(x => `
        <div class="bg-obsidian border ${x.daysLeft <= 3 ? 'border-crimsonAcc/40' : 'border-amberAcc/30'} rounded-xl p-2.5 flex items-center justify-between gap-2">
          <div class="min-w-0">
            <p class="font-bold text-white truncate">${esc(x.name)}</p>
            <p class="text-[10px] text-gray-400">Stock: <b class="text-crimsonAcc">${x.stock}</b> • 30d Sold: ${x.sold30} • Left: <b class="text-amberAcc">${x.daysLeft >= 999 ? 'Low' : x.daysLeft + 'd'}</b></p>
          </div>
          <span class="px-2 py-1 rounded-lg bg-gold/15 text-goldBright font-extrabold text-[10.5px] shrink-0">Order +${x.recOrder}</span>
        </div>`).join('')
      : `<div class="bg-obsidian border border-emeraldAcc/30 rounded-xl p-3 text-emeraldAcc text-center font-bold">All stock levels look healthy! ✅</div>`;

    const deadHtml = a.deadStock.length
      ? a.deadStock.map(x => `
        <div class="bg-obsidian border border-borderDark rounded-xl p-2.5 flex items-center justify-between gap-2">
          <div class="min-w-0">
            <p class="font-semibold text-gray-200 truncate">${esc(x.name)}</p>
            <p class="text-[10px] text-gray-500">0 sales in 30d • Tied capital: ${fmt(x.stock * x.costPrice)}</p>
          </div>
          <span class="text-[10px] font-bold text-amberAcc shrink-0">Qty: ${x.stock}</span>
        </div>`).join('')
      : `<div class="text-[11px] text-gray-500 text-center py-2">No dead stock detected.</div>`;

    body.innerHTML = `
      <div class="space-y-1.5"><p class="text-[10.5px] font-extrabold uppercase tracking-wider text-crimsonAcc">🔥 Urgent Restock Predictions</p>${urgHtml}</div>
      <div class="space-y-1.5"><p class="text-[10.5px] font-extrabold uppercase tracking-wider text-amberAcc">🧊 Slow / Dead Stock (30d)</p>${deadHtml}</div>
    `;
  }

  function renderScannedItems() {
    const wrap = document.getElementById('ai-scan-results-wrap');
    const list = document.getElementById('ai-scan-items-list');
    const cnt = document.getElementById('ai-scan-count');
    if (!wrap || !list) return;
    if (!scannedItems.length) { wrap.classList.add('hidden'); return; }
    wrap.classList.remove('hidden');
    if (cnt) cnt.textContent = String(scannedItems.length);

    const prods = B().getState().products || [];
    list.innerHTML = scannedItems.map((it, idx) => {
      const match = prods.find(p => (p.name || '').toLowerCase() === (it.name || '').toLowerCase() || (it.sku && p.sku && p.sku.toLowerCase() === it.sku.toLowerCase()));
      return `
        <div class="bg-obsidian border ${match ? 'border-emeraldAcc/40' : 'border-gold/40'} rounded-xl p-2.5 space-y-1.5">
          <div class="flex items-center justify-between gap-1.5">
            <span class="text-[9.5px] font-extrabold px-2 py-0.5 rounded-full ${match ? 'bg-emeraldAcc/15 text-emeraldAcc' : 'bg-gold/15 text-goldBright'}">${match ? 'RESTOCK EXISTING' : 'NEW PRODUCT'}</span>
            <button type="button" onclick="LakmalAI.removeScannedItem(${idx})" class="text-crimsonAcc text-xs px-1.5"><i class="fa-solid fa-trash-can"></i></button>
          </div>
          <input type="text" value="${esc(it.name)}" onchange="LakmalAI.editScannedItem(${idx},'name',this.value)" class="w-full bg-card border border-borderDark rounded-lg px-2 py-1 text-xs font-bold text-white" />
          <div class="grid grid-cols-3 gap-1.5">
            <div><span class="text-[9px] text-gray-400">Qty</span><input type="number" min="1" value="${it.qty}" onchange="LakmalAI.editScannedItem(${idx},'qty',this.value)" class="w-full bg-card border border-borderDark rounded-lg px-2 py-1 text-xs text-white text-center" /></div>
            <div><span class="text-[9px] text-gray-400">Cost (Rs.)</span><input type="number" min="0" value="${it.costPrice}" onchange="LakmalAI.editScannedItem(${idx},'costPrice',this.value)" class="w-full bg-card border border-borderDark rounded-lg px-2 py-1 text-xs text-gray-200 text-right" /></div>
            <div><span class="text-[9px] text-gray-400">Sell (Rs.)</span><input type="number" min="0" value="${it.sellingPrice}" onchange="LakmalAI.editScannedItem(${idx},'sellingPrice',this.value)" class="w-full bg-card border border-borderDark rounded-lg px-2 py-1 text-xs font-bold text-goldBright text-right" /></div>
          </div>
        </div>`;
    }).join('');
  }

  function compressImageToBase64(file, maxDim = 1280) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        const img = new Image();
        img.onload = () => {
          let { width, height } = img;
          if (width > maxDim || height > maxDim) {
            const ratio = Math.min(maxDim / width, maxDim / height);
            width = Math.round(width * ratio);
            height = Math.round(height * ratio);
          }
          const canvas = document.createElement('canvas');
          canvas.width = width; canvas.height = height;
          canvas.getContext('2d').drawImage(img, 0, 0, width, height);
          resolve(canvas.toDataURL('image/jpeg', 0.82).split(',')[1]);
        };
        img.onerror = reject;
        img.src = reader.result;
      };
      reader.onerror = reject;
      reader.readAsDataURL(file);
    });
  }

  const api = {
    init() { try { injectAIButtonsAndModal(); } catch (e) { console.warn('LakmalAI init:', e); } },

    openStudio(tab = 'chat') {
      const p = getProfile();
      const hasKey = Boolean(getAiKey());
      const titleEl = document.getElementById('ai-studio-title');
      const badgeEl = document.getElementById('ai-studio-badge');
      if (titleEl) titleEl.textContent = `${p.aiName} — ${B().getState().settings?.shopName || 'Lakmal Booshop'}`;
      if (badgeEl) badgeEl.textContent = hasKey ? '🟢 Gemini AI Active' : '🟡 Offline Local AI (Add Free Key in Setup)';
      api.setTab(tab);
      B().openModal('modal-lakmal-ai');
    },

    closeStudio() { B().closeModal('modal-lakmal-ai'); },

    setTab(tab) {
      ['chat', 'scanner', 'stock', 'studio', 'profile'].forEach(t => {
        const btn = document.getElementById('aitab-' + t);
        const pane = document.getElementById('aipane-' + t);
        if (pane) pane.classList.toggle('hidden', t !== tab);
        if (btn) btn.className = t === tab
          ? 'px-2.5 py-1.5 rounded-xl text-[11px] font-bold bg-gold text-obsidian shrink-0'
          : 'px-2.5 py-1.5 rounded-xl text-[11px] font-bold bg-card text-gray-300 border border-borderDark shrink-0';
      });
      if (tab === 'chat') renderChat();
      else if (tab === 'stock') renderStockDoctor();
      else if (tab === 'studio') api.populateStudioSelectors();
      else if (tab === 'profile') api.populateProfileForm();
    },

    quickAsk(text) {
      const inp = document.getElementById('ai-chat-input');
      if (inp) inp.value = text;
      api.sendChat();
    },

    async sendChat() {
      const inp = document.getElementById('ai-chat-input');
      const btn = document.getElementById('ai-chat-send-btn');
      const q = (inp?.value || '').trim();
      if (!q) return;
      inp.value = '';
      chatHistory.push({ role: 'user', text: q });
      chatHistory.push({ role: 'model', text: '⏳ *Thinking...*' });
      renderChat();
      if (btn) btn.disabled = true;

      const contents = buildCleanContents(chatHistory.slice(0, -1).slice(-10));
      const res = await callGemini({ contents, systemInstruction: buildSystemInstruction() });
      chatHistory.pop();
      if (res.ok) chatHistory.push({ role: 'model', text: res.text });
      else chatHistory.push({ role: 'model', text: (res.offline ? '' : `⚠️ *Note: ${res.error}*\n\n`) + localSmartAnswer(q) });
      renderChat();
      if (btn) btn.disabled = false;
    },

    async handleBillPhoto(ev) {
      const file = ev.target.files?.[0];
      ev.target.value = '';
      if (!file) return;
      const statusEl = document.getElementById('ai-scan-status');
      if (!getAiKey()) {
        B().showToast('Add your free Gemini API Key in the Setup tab first!', 'error');
        api.setTab('profile');
        return;
      }
      statusEl.classList.remove('hidden');
      statusEl.innerHTML = '<i class="fa-solid fa-spinner fa-spin mr-1"></i> Reading supplier bill with Gemini Vision...';
      try {
        const b64 = await compressImageToBase64(file);
        const prompt = `Extract all purchased line items from this supplier invoice/bill image.
Return ONLY a valid JSON array (no markdown fences) where each element has:
{"name":"Product Name","qty":1,"costPrice":100,"sellingPrice":130,"category":"Books","sku":""}
If sellingPrice is not shown, set sellingPrice to Math.round(costPrice * 1.25). Use numbers for qty, costPrice, sellingPrice.`;
        const res = await callGemini({
          contents: [{ role: 'user', parts: [{ text: prompt }, { inline_data: { mime_type: 'image/jpeg', data: b64 } }] }],
          generationConfig: { temperature: 0.1 }
        });
        if (!res.ok) throw new Error(res.error || 'Scan failed');
        const cleaned = res.text.replace(/```json|```/gi, '').trim();
        const match = cleaned.match(/\[[\s\S]*\]/);
        const arr = JSON.parse(match ? match[0] : cleaned);
        if (!Array.isArray(arr) || !arr.length) throw new Error('No items detected on this photo');
        scannedItems = arr.map(x => ({
          name: String(x.name || 'Item').trim(),
          qty: Math.max(1, Number(x.qty || 1)),
          costPrice: Math.max(0, Number(x.costPrice || 0)),
          sellingPrice: Math.max(0, Number(x.sellingPrice || Math.round(Number(x.costPrice || 0) * 1.25))),
          category: String(x.category || 'Stationery').trim(),
          sku: String(x.sku || '').trim()
        }));
        statusEl.innerHTML = `<span class="text-emeraldAcc">✅ Extracted ${scannedItems.length} items! Review &amp; Confirm below.</span>`;
        renderScannedItems();
      } catch (err) {
        statusEl.innerHTML = `<span class="text-crimsonAcc">❌ ${esc(err.message)}</span>`;
      }
    },

    editScannedItem(idx, field, val) {
      if (!scannedItems[idx]) return;
      scannedItems[idx][field] = field === 'name' ? String(val || '').trim() : Math.max(0, Number(val || 0));
    },
    removeScannedItem(idx) { scannedItems.splice(idx, 1); renderScannedItems(); },

    async commitScannedItems() {
      if (!scannedItems.length) return;
      const prods = B().getState().products || [];
      let totalCost = 0, added = 0, restocked = 0;
      for (const it of scannedItems) {
        if (!it.name || it.qty <= 0) continue;
        totalCost += it.costPrice * it.qty;
        const ex = prods.find(p => (p.name || '').toLowerCase() === it.name.toLowerCase() || (it.sku && p.sku && p.sku.toLowerCase() === it.sku.toLowerCase()));
        if (ex) {
          await B().dbSave('products', {
            stock: Number(ex.stock || 0) + it.qty,
            costPrice: it.costPrice > 0 ? it.costPrice : ex.costPrice,
            sellingPrice: it.sellingPrice > 0 ? it.sellingPrice : ex.sellingPrice
          }, ex.id);
          restocked++;
        } else {
          await B().dbSave('products', {
            name: it.name, sku: it.sku || '', category: it.category || 'Stationery',
            costPrice: it.costPrice, sellingPrice: it.sellingPrice || Math.round(it.costPrice * 1.25) || 100,
            stock: it.qty, lowStockAlert: 5, showOnline: true
          });
          added++;
        }
      }
      if (document.getElementById('ai-scan-log-exp')?.checked && totalCost > 0) {
        await B().dbSave('transactions', {
          type: 'expense', title: `AI Scanned Supplier Bill (${added + restocked} items)`, category: 'Stock Purchase',
          amount: totalCost, note: `Added ${added} new, restocked ${restocked}`, createdAt: Date.now(), auto: false
        });
      }
      scannedItems = [];
      renderScannedItems();
      B().showToast(`Saved! ${added} new + ${restocked} restocked!`);
    },

    sendSupplierOrderWA() {
      const a = computeShopAnalytics();
      if (!a.urgentRestock.length) { B().showToast('No urgent items to order!', 'error'); return; }
      const lines = [
        `*${a.shopName} — Stock Reorder List*`,
        `Date: ${new Date().toLocaleDateString('en-LK')}`,
        `--------------------------`,
        ...a.urgentRestock.map((x, i) => `${i + 1}. ${x.name} — Qty: *${x.recOrder}* (Current: ${x.stock})`),
        `--------------------------`,
        `Please confirm availability & wholesale prices. Thank you!`
      ].join('\n');
      window.open(`https://wa.me/?text=${encodeURIComponent(lines)}`, '_blank');
    },

    populateStudioSelectors() {
      const sel = document.getElementById('ai-cred-cust');
      if (!sel) return;
      const debtors = (B().getState().customers || []).filter(c => Number(c.balance || 0) > 0);
      sel.innerHTML = debtors.length
        ? debtors.map(c => `<option value="${esc(c.id)}">${esc(c.name)} (${B().fmtRs(c.balance)})</option>`).join('')
        : '<option value="">No pending debtors</option>';
    },

    async draftCreditMessage() {
      const cid = document.getElementById('ai-cred-cust')?.value;
      const tone = document.getElementById('ai-cred-tone')?.value || 'Polite & Friendly';
      const c = (B().getState().customers || []).find(x => x.id === cid);
      const out = document.getElementById('ai-studio-output');
      if (!c || !out) { B().showToast('Select a customer with credit balance', 'error'); return; }
      const s = B().getState().settings || {};
      const p = getProfile();
      out.value = '⏳ Drafting message...';
      const res = await callGemini({
        contents: [{ role: 'user', parts: [{ text: `Write a short WhatsApp payment reminder (${tone} tone) from "${s.shopName || 'Lakmal Booshop'}" to "${c.name}" for balance ${B().fmtRs(c.balance)}. Shop phone: ${s.shopPhone || ''}. Language: ${p.language}. Ready to send verbatim without quotes.` }] }],
        systemInstruction: buildSystemInstruction()
      });
      out.value = res.ok ? res.text : `ආයුබෝවන් ${c.name} මහත්මයා/මහත්මිය,\n\n*${s.shopName || 'Lakmal Booshop'}* හි ඔබගේ ඉතිරි ගිණුම් ශේෂය *${B().fmtRs(c.balance)}* බව කාරුණිකව මතක් කර සිටිමු.\n\nස්තූතියි!\n${s.shopName || 'Lakmal Booshop'}${s.shopPhone ? ' • ' + s.shopPhone : ''}`;
    },

    async draftPromoPost() {
      const goal = document.getElementById('ai-promo-goal')?.value || 'Weekend Flash Sale';
      const extra = document.getElementById('ai-promo-extra')?.value.trim() || '';
      const out = document.getElementById('ai-studio-output');
      if (!out) return;
      const a = computeShopAnalytics();
      const s = B().getState().settings || {};
      const p = getProfile();
      out.value = '⏳ Writing promo post...';
      const featured = (goal.includes('Dead') ? a.deadStock : a.topSellers).slice(0, 4).map(x => `${x.name} (${B().fmtRs(x.sellingPrice)})`).join(', ');
      const res = await callGemini({
        contents: [{ role: 'user', parts: [{ text: `Write a catchy WhatsApp/Facebook promo post for "${a.shopName}" (Bookshop & Stationery). Campaign: ${goal}. ${extra ? 'Special: ' + extra + '.' : ''} Featured: ${featured || 'school books & stationery'}. Phone: ${s.shopPhone || ''}. Address: ${s.shopAddress || ''}. Language: ${p.language}.` }] }],
        systemInstruction: buildSystemInstruction()
      });
      out.value = res.ok ? res.text : `📚 *${a.shopName} — විශේෂ දීමනාවක්!* ✨\n\n${extra ? `🔥 ${extra}\n` : ''}${featured ? `🛍️ ${featured}\n` : ''}\nඅදම පැමිණෙන්න නැත්නම් WhatsApp හරහා ඇණවුම් කරන්න!\n📞 ${s.shopPhone || ''}`;
    },

    copyStudioOutput() {
      const txt = document.getElementById('ai-studio-output')?.value || '';
      if (!txt) return;
      navigator.clipboard?.writeText(txt);
      B().showToast('Copied!');
    },

    sendStudioWhatsApp() {
      const txt = document.getElementById('ai-studio-output')?.value || '';
      if (!txt) return;
      const cid = document.getElementById('ai-cred-cust')?.value;
      const c = (B().getState().customers || []).find(x => x.id === cid);
      const phone = c?.phone ? B().formatPhoneForWA(c.phone) : '';
      window.open(`https://wa.me/${phone}?text=${encodeURIComponent(txt)}`, '_blank');
    },

    populateProfileForm() {
      const p = getProfile();
      const k = getAiKey();
      const setV = (id, v) => { const e = document.getElementById(id); if (e) e.value = v; };
      setV('aip-name', p.aiName);
      setV('aip-owner', p.ownerCallName);
      setV('aip-lang', p.language);
      setV('aip-tone', p.tone);
      setV('aip-custom', p.customPrompt || '');
      setV('aip-local-key', k);
      const pill = document.getElementById('aip-conn-pill');
      if (pill) pill.textContent = k ? '🟢 Gemini Key Set' : '🟡 Offline Local AI';
    },

    async savePersonalization() {
      const aiProfile = {
        aiName: document.getElementById('aip-name')?.value.trim() || 'Lakmal AI',
        ownerCallName: document.getElementById('aip-owner')?.value.trim() || 'Boss',
        language: document.getElementById('aip-lang')?.value || 'Singlish',
        tone: document.getElementById('aip-tone')?.value || 'Friendly Business Partner',
        customPrompt: document.getElementById('aip-custom')?.value.trim() || ''
      };
      localStorage.setItem(LS_AI_PROFILE, JSON.stringify(aiProfile));
      await B().dbSave('settings', { aiProfile }, 'shop_config');
      chatHistory = [];
      B().showToast('AI Personalization saved!');
    },

    async saveApiKey() {
      const k = (document.getElementById('aip-local-key')?.value || '').trim();
      if (k) localStorage.setItem(LS_AI_KEY, k);
      else localStorage.removeItem(LS_AI_KEY);
      await B().dbSave('settings', { geminiApiKey: k }, 'shop_config');
      api.populateProfileForm();
      B().showToast(k ? 'Gemini API Key saved & synced to all shop phones!' : 'API Key cleared');
    },

    async testConnection() {
      const btn = document.getElementById('aip-test-btn');
      const out = document.getElementById('aip-test-out');
      if (btn) { btn.disabled = true; btn.innerHTML = '<i class="fa-solid fa-spinner fa-spin mr-1"></i> Testing...'; }
      if (out) { out.classList.remove('hidden'); out.className = 'text-[10.5px] font-mono text-gray-300'; out.textContent = 'Pinging Gemini AI...'; }
      const t0 = Date.now();
      const res = await callGemini({ contents: [{ role: 'user', parts: [{ text: 'Reply with ONLY the word: OK' }] }] });
      if (out) {
        if (res.ok) {
          out.className = 'text-[10.5px] font-mono text-emeraldAcc font-bold';
          out.textContent = `✅ LIVE! Connected (${res.model}) in ${Date.now() - t0}ms`;
        } else {
          out.className = 'text-[10.5px] font-mono text-crimsonAcc font-bold';
          out.textContent = `❌ Failed: ${res.error}`;
        }
      }
      if (btn) { btn.disabled = false; btn.innerHTML = '<i class="fa-solid fa-plug-circle-check mr-1"></i> Test Gemini AI Connection'; }
    }
  };

  window.LakmalAI = api;
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => setTimeout(() => api.init(), 120));
  } else {
    setTimeout(() => api.init(), 120);
  }
})();
