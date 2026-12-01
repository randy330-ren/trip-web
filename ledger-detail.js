(function (root, factory) {
    const api = factory();
    if (typeof module === 'object' && module.exports) module.exports = api;
    else root.LedgerDetail = api;
})(typeof self !== 'undefined' ? self : this, function () {
    // ---------- 純計算（可用 node 測試） ----------
    function parseNum(v) {
        if (typeof v === 'number') return isFinite(v) ? v : NaN;
        if (typeof v === 'string') { const t = v.replace(/[^0-9.\-]/g, ''); return t === '' ? NaN : parseFloat(t); }
        return NaN;
    }
    function toBool(v, d) {
        if (v === undefined || v === null) return d;
        if (typeof v === 'string') return !/^(false|0|no|n|否)$/i.test(v.trim());
        return !!v;
    }
    // lines: [{item, n}]（item.taxMode 有填時優先於 s.taxMode，用於同一張收據內外稅／內稅混合）；s: {basis:'before'|'after', disc:乘數, taxMode:'excl'|'incl'}；結果皆為整數日圓
    function calcPerson(lines, s) {
        const disc = s.disc == null ? 1 : s.disc;
        let base = 0, tax = 0, refund = 0;
        for (const { item, n } of lines) {
            const incl = (item.taxMode || s.taxMode) === 'incl', p = item.unit * n * disc, r = item.rate / 100;
            const b = incl ? p / (1 + r) : p, t = incl ? p - b : p * r;
            base += b; tax += t;
            if (item.star) refund += t;
        }
        const gross = base + tax;
        return { raw: gross, base: Math.round(base), tax: Math.round(tax), gross: Math.round(gross), refund: Math.round(refund), amount: Math.round(s.basis === 'after' ? gross - refund : gross) };
    }
    // 最大餘數法：把各人未進位的金額調成整數，且加總剛好等於 total（差幾円分給小數餘數最大的人）
    function alignTotals(raws, total) {
        const fl = raws.map(Math.floor), fr = raws.map((x, i) => x - fl[i]), idx = raws.map((_, i) => i);
        let diff = total - fl.reduce((a, b) => a + b, 0);
        idx.sort((a, b) => (diff >= 0 ? fr[b] - fr[a] : fr[a] - fr[b]) || a - b);
        const out = fl.slice();
        for (let k = 0; diff !== 0 && k < 1000; k++) { const i = idx[k % idx.length]; if (diff > 0) { out[i]++; diff--; } else { out[i]--; diff++; } }
        return out;
    }
    // 把每人明細整理成一段文字，放進支出備註
    function buildNote(rows, S, receipt, notes) {
        const y = (n) => '¥' + Math.round(Math.abs(n)).toLocaleString('en-US');
        const head = `【明細分帳】${receipt.name}（${S.basis === 'after' ? '免稅後' : '免稅前'}${S.disc < 1 ? `，含 ${receipt.couponPercent}% 折扣` : ''}）`;
        const body = rows.map(({ p, lines, c, adj, amount }) => {
            const L = lines.map((l) => `  ・${l.item.zh || l.item.jp} × ${fmtQty(l.n)}　${y(l.item.unit * l.n * S.disc)}${l.item.star ? '' : '（不退稅）'}`).join('\n');
            const eq = `  小計 ${y(c.base)} ＋ 稅 ${y(c.tax)}${S.basis === 'after' ? ` － 退稅 ${y(c.refund)}` : ''}${adj ? ` ${adj > 0 ? '＋' : '－'} 進位 ${y(adj)}` : ''} ＝ ${y(amount)}`;
            const rf = S.basis === 'before' && c.refund > 0 ? `\n  預計可退 ${y(c.refund)}` : '', nt = ((notes || {})[p.id] || '').trim();
            return `▸ ${p.name}　${y(amount)}\n${L}\n${eq}${rf}${nt ? `\n  備註：${nt}` : ''}`;
        });
        return [head, ...body].join('\n');
    }
    function extractJSON(text) {
        if (typeof text !== 'string' || !text.trim()) return { error: '內容是空的' };
        const t = text.trim();
        try { return { value: JSON.parse(t) }; } catch (e) { }
        const a = t.indexOf('{'), b = t.lastIndexOf('}');
        if (a >= 0 && b > a) {
            try { return { value: JSON.parse(t.slice(a, b + 1)) }; } catch (e) { return { error: '格式有誤：' + e.message }; }
        }
        return { error: '找不到 JSON 內容（需要以 { 開頭、} 結尾）' };
    }
    function parseReceipt(text) {
        const j = extractJSON(text);
        if (j.error) return { error: j.error };
        return parseReceiptObj(j.value);
    }
    // 個人記帳可一次匯入多張：{"receipts":[…]}；單張格式也照樣接受
    function parseReceipts(text, sd) {
        const j = extractJSON(text);
        if (j.error) return { error: j.error };
        const v = j.value;
        if (v && Array.isArray(v.receipts)) {
            const list = [], errs = [];
            v.receipts.forEach((x, i) => { const p = parseReceiptObj(x && (x.receipt || x), sd); if (p.error) errs.push(`第 ${i + 1} 張：${p.error}`); else list.push(p.receipt); });
            return list.length ? { receipts: list, errs } : { error: errs.join('；') || 'receipts 是空的' };
        }
        const p = parseReceiptObj(v, sd);
        return p.error ? { error: p.error } : { receipts: [p.receipt], errs: [] };
    }
    // sd：品項沒填 star 時的預設（團體預設 true；個人匯入傳 false＝預設不退稅）
    function parseReceiptObj(obj, sd) {
        if (sd === undefined) sd = true;
        const raw = obj && (obj.receipt || (Array.isArray(obj.items) ? obj : null));
        if (!raw || !Array.isArray(raw.items) || !raw.items.length) return { error: '缺少 items（品項清單），或清單是空的' };
        const items = [], errs = [], idMap = {};
        raw.items.forEach((it, i) => {
            if (!it || typeof it !== 'object') { errs.push(`第 ${i + 1} 筆不是物件`); return; }
            const label = it.jp || it.zh || '?';
            const unit = parseNum(it.unit);
            const qty = it.qty == null ? 1 : parseNum(it.qty);
            const rate = it.rate == null ? 10 : parseNum(it.rate);
            if (!(unit >= 0)) { errs.push(`第 ${i + 1} 筆（${label}）的 unit 不是有效數字`); return; }
            if (!(qty >= 1) || Math.floor(qty) !== qty) { errs.push(`第 ${i + 1} 筆（${label}）的 qty 必須是 1 以上的整數`); return; }
            if (!(rate >= 0 && rate <= 100)) { errs.push(`第 ${i + 1} 筆（${label}）的 rate 不是有效稅率`); return; }
            idMap[String(it.id != null ? it.id : i + 1)] = items.length + 1;
            items.push({ id: items.length + 1, jp: String(it.jp || it.zh || '品項 ' + (i + 1)), zh: String(it.zh || it.jp || ''), unit, qty, rate, star: toBool(it.star, sd), rate0: rate, star0: toBool(it.star, sd), taxMode: /^incl/.test(String(it.taxMode)) ? 'incl' : /^excl/.test(String(it.taxMode)) ? 'excl' : '', cat: String(it.cat || '').trim().slice(0, 20) });
        });
        if (errs.length) return { error: errs.slice(0, 4).join('；') + (errs.length > 4 ? `…（共 ${errs.length} 處）` : '') };
        const cp = parseNum(raw.couponPercent), total = parseNum(raw.receiptTotal !== undefined ? raw.receiptTotal : raw.total);
        const refund = parseNum(raw.receiptRefund !== undefined ? raw.receiptRefund : raw.refund);
        const ic = parseNum(raw.itemCount);
        const ds = String(raw.date || '').replace(/\//g, '-');
        const date = /^\d{4}-\d{2}-\d{2}$/.test(ds) ? ds : '', store = String(raw.store || '');
        return {
            idMap,
            receipt: {
                name: (String(raw.name || '').trim() || [store, date].filter(Boolean).join(' ') || '未命名收據').slice(0, 50),
                store, date, taxMode: raw.taxMode === 'incl' || raw.taxMode === 'included' ? 'incl' : 'excl',
                couponPercent: cp >= 0 && cp <= 100 ? cp : 0, discounts: (Array.isArray(raw.discounts) ? raw.discounts : []).map((d) => ({ name: String((d && d.name) || '折扣').trim().slice(0, 30), amount: Math.round(Math.abs(parseNum(d && d.amount))) })).filter((d) => d.amount > 0).slice(0, 10), total: total > 0 ? total : null, refund: refund >= 0 ? refund : null, itemCount: ic > 0 ? Math.floor(ic) : null, items
            }
        };
    }
    const fixedDisc = (r) => (r.discounts || []).reduce((a, d) => a + d.amount, 0);
    const discText = (r) => (r.discounts || []).map((d) => `${d.name} −¥${d.amount.toLocaleString('en-US')}`).join('、');
    // 同一次匯入裡內容相同的收據（店名、日期、合計、品項都一樣）：回傳 [先出現的索引, 重複的索引]
    function findDupes(list) {
        const seen = new Map(), out = [];
        list.forEach((r, i) => {
            const k = [(r.store || '').trim(), r.date || '', r.total || 0, r.items.map((it) => [it.jp, it.unit, it.qty].join('~')).sort().join('|')].join('#');
            if (seen.has(k)) out.push([seen.get(k), i]); else seen.set(k, i);
        });
        return out;
    }
    // 把收據分到草稿：一張收據不拆開，每份草稿盡量不超過 cap 項（單張超過 cap 的自成一份）；同店同日、同日優先放一起。
    // base：目前草稿 {n: 已有項數, keys: ['店|日期'], dates: [日期]}；回傳 [放進目前草稿的收據, 第二份, …]
    function packReceipts(list, cap, base) {
        const mk = (b) => ({ n: (b && b.n) || 0, rs: [], keys: new Set((b && b.keys) || []), dates: new Set((b && b.dates) || []) });
        const bins = [mk(base)];
        list.forEach((r) => {
            const c = r.items.length, st = (r.store || '').trim(), sk = st ? st + '|' + (r.date || '') : '', dk = r.date || '';
            const ok = bins.filter((b) => b.n === 0 || b.n + c <= cap);
            let b = (sk && ok.find((x) => x.keys.has(sk))) || (dk && ok.find((x) => x.dates.has(dk))) || ok[0];
            if (!b) { b = mk(); bins.push(b); }
            b.rs.push(r); b.n += c; if (sk) b.keys.add(sk); if (dk) b.dates.add(dk);
        });
        return bins.map((b) => b.rs);
    }
    // 寫進每筆個人支出的收據快照（之後整張編輯用）
    const rcOf = (it) => ({ u: it.unit, q: it.qty, r: it.rate, s: it.star ? 1 : 0, t: it.taxMode || '' });
    const metaOf = (y) => ({ tm: y.receipt.taxMode, cp: y.receipt.couponPercent || 0, ca: y.coupon ? 1 : 0, b: y.basis, tot: y.receipt.total || 0, st: y.receipt.store || '', ds: y.receipt.discounts || [], ic: y.receipt.itemCount || 0 });
    // 把已記的一張收據（同一個 rg 的幾筆個人支出）還原成編輯畫面的資料；舊資料沒有快照（legacy），只能改名稱、日期、支付方式、分類、刪除
    function editFromRows(rows) {
        const first = rows[0].e, legacy = rows.some((r) => !(r.e.rcp && r.e.rcp.u >= 0 && r.e.rcp.q >= 1)), m = (!legacy && first.rgm) || {};
        const cat = {}, fixed = {};
        const items = rows.map(({ e }, i) => {
            const c = legacy ? {} : e.rcp, id = i + 1;
            cat[id] = e.cat || ''; fixed[id] = e.amount;
            return { id, jp: String(e.title || '品項'), zh: '', unit: legacy ? e.amount : c.u, qty: legacy ? 1 : c.q, rate: legacy ? 10 : c.r, star: !legacy && !!c.s, taxMode: legacy ? '' : (c.t || ''), cat: e.cat || '' };
        });
        return {
            legacy, rowIds: rows.map((r) => r.id), cat, fixed, name: first.rgName || '收據', date: first.date || '', pay: first.pay || '',
            basis: m.b === 'after' ? 'after' : 'before', coupon: m.ca !== 0,
            receipt: { name: first.rgName || '收據', store: m.st || '', date: first.date || '', taxMode: m.tm === 'incl' ? 'incl' : 'excl', couponPercent: m.cp > 0 ? m.cp : 0, discounts: Array.isArray(m.ds) ? m.ds : [], total: m.tot > 0 ? m.tot : null, refund: null, itemCount: m.ic > 0 ? m.ic : null, items }
        };
    }
    function taxLabel(r) {
        const m = new Set(r.items.map((i) => i.taxMode || r.taxMode));
        return m.size > 1 ? '含稅與未稅混合' : m.has('incl') ? '含稅' : '未稅';
    }
    // 個人記帳用：每個品項各自的日圓金額；品項全收、與收據合計差 5 円內時，用最大餘數法對齊合計
    function itemAmounts(r, coupon, basis) {
        const disc = coupon && r.couponPercent > 0 ? 1 - r.couponPercent / 100 : 1;
        const cs = r.items.map((item) => calcPerson([{ item, n: item.qty }], { basis, taxMode: r.taxMode, disc }));
        if (basis !== 'after' && r.total > 0 && (coupon || !(r.couponPercent > 0))) {
            const raws = cs.map((c) => c.raw);
            if (Math.abs(Math.round(raws.reduce((a, b) => a + b, 0)) - r.total) <= 5) return alignTotals(raws, r.total);
        }
        return cs.map((c) => c.amount);
    }
    // 完整性檢查：回傳警告文字陣列（漏拍／混入別張／缺合計）；applyCoupon 為是否套用收據折扣
    function checkReceipt(r, applyCoupon) {
        const w = [], items = r.items || [];
        const disc = applyCoupon !== false && r.couponPercent > 0 ? 1 - r.couponPercent / 100 : 1;
        const qty = items.reduce((a, i) => a + i.qty, 0);
        if (r.itemCount && r.itemCount !== qty) w.push(`件數對不上：收據點數 ${r.itemCount} 件，匯入 ${qty} 件（${qty < r.itemCount ? `少 ${r.itemCount - qty} 件，可能漏拍或 AI 漏列` : `多 ${qty - r.itemCount} 件，可能混入別張或重複`}）`);
        let over = !!(r.itemCount && qty > r.itemCount);
        if (!(r.total > 0)) w.push('沒有收據合計，無法核對是否漏拍或混入別張');
        else if (disc < 1 || !(r.couponPercent > 0)) {
            const gross = calcPerson(items.map((item) => ({ item, n: item.qty })), { basis: 'before', taxMode: r.taxMode, disc }).gross - fixedDisc(r), diff = gross - r.total;
            if (Math.abs(diff) > 5) { over = over || diff > 0; w.push(`金額對不上：品項加總${fixedDisc(r) ? '（已扣折扣）' : ''} ¥${gross.toLocaleString('en-US')}，收據 ¥${r.total.toLocaleString('en-US')}（${diff < 0 ? `少 ¥${-diff}，可能漏拍上／下半部` : `多 ¥${diff}，可能混入別張或重複拍到`}）`); }
        }
        if (r.refund != null) {
            const rf = calcPerson(items.map((item) => ({ item, n: item.qty })), { basis: 'before', taxMode: r.taxMode, disc }).refund, d = rf - r.refund;
            if (Math.abs(d) > 5) w.push(`退稅額對不上：預計退稅 ¥${rf.toLocaleString('en-US')}，收據 ¥${r.refund.toLocaleString('en-US')}（${d < 0 ? '少' : '多'} ¥${Math.abs(d)}，請檢查 ★ 退稅標記與稅率）`);
        }
        if (over) {
            const seen = {}, dup = [];
            items.forEach((i) => { const k = [i.jp, i.unit, i.qty].join('|'); if (seen[k] && !dup.includes(i.jp)) dup.push(i.jp); seen[k] = 1; });
            if (dup.length) w.push(`疑似重複品項：${dup.slice(0, 5).join('、')}${dup.length > 5 ? '…' : ''}（多張照片重疊拍到時常見）`);
        }
        return w;
    }
    // 匯入檔若含舊版的朋友與分配（朋友名單 people、分配 assign），依名字對應到目前的團員
    function parseImport(text, people) {
        const p = parseReceipt(text);
        if (p.error) return p;
        const res = { receipt: p.receipt, assign: null, basis: null, coupon: null, matched: [], missing: [] };
        const j = extractJSON(text).value;
        if (!j || !Array.isArray(j.people) || !j.assign || typeof j.assign !== 'object') return res;
        const norm = (x) => String(x || '').trim().toLowerCase(), byName = {}, pmap = {}, used = new Set();
        (people || []).forEach((x) => { if (!(norm(x.name) in byName)) byName[norm(x.name)] = x.id; });
        Object.values(j.assign).forEach((row) => { if (row && typeof row === 'object') Object.keys(row).forEach((k) => { if (parseNum(row[k]) > 0) used.add(k); }); });
        j.people.forEach((op) => {
            if (!op || typeof op.id !== 'string' || !used.has(op.id)) return;
            const nid = byName[norm(op.name)];
            if (nid) { pmap[op.id] = nid; res.matched.push(String(op.name)); } else res.missing.push(String(op.name));
        });
        res.assign = {};
        for (const oid in j.assign) {
            const nid = p.idMap[oid], row = j.assign[oid];
            if (!nid || !row || typeof row !== 'object') continue;
            let left = p.receipt.items[nid - 1].qty;
            const out = {};
            for (const op in row) {
                const np = pmap[op];
                let n = Math.floor(parseNum(row[op]));
                if (!np || !(n > 0) || left <= 0) continue;
                n = Math.min(n, left); out[np] = (out[np] || 0) + n; left -= n;
            }
            if (Object.keys(out).length) res.assign[nid] = out;
        }
        const so = j.s || j.settings || {};
        res.basis = so.basis === 'after' ? 'after' : 'before';
        res.coupon = so.coupon !== false;
        return res;
    }
    // 件數顯示：整數照寫；平分出來的小數盡量寫成分數（如 1/3、1 1/2）
    function fmtQty(n) {
        if (Math.abs(n - Math.round(n)) < 1e-6) return String(Math.round(n));
        for (let d = 2; d <= 12; d++) {
            const x = n * d;
            if (Math.abs(x - Math.round(x)) < 1e-6) { const w = Math.floor(Math.round(x) / d), r = Math.round(x) - w * d; return (w ? w + ' ' : '') + r + '/' + d; }
        }
        return String(Math.round(n * 100) / 100);
    }
    // 品項分配 = 手動分配的件數 + 每筆平分（k 件平均分給 ids）
    function mergeShares(man, batches) {
        const o = {};
        Object.entries(man || {}).forEach(([p, n]) => { if (n > 1e-6) o[p] = (o[p] || 0) + n; });
        (batches || []).forEach((b) => { if (b.ids && b.ids.length) b.ids.forEach((p) => { o[p] = (o[p] || 0) + b.k / b.ids.length; }); });
        return o;
    }
    function buildPrompt(cats, multi) {
        const withCat = Array.isArray(cats) && cats.length;
        return [
            '你是收據資料整理助手。我會附上日本購物收據的照片（可能有多張，是同一張收據的不同段落）。請把所有品項整理成下面格式的 JSON。請只輸出一個 json 程式碼區塊，欄位名稱不要改。',
            '', 'JSON 格式：', '{', '  "receipt": {', '    "name": "店名 日期（例如：唐吉訶德米子店 2026-11-05）",', '    "store": "店名",', '    "date": "YYYY-MM-DD",',
            '    "taxMode": "excl",', '    "couponPercent": 0,', '    "discounts": [],', '    "receiptTotal": 0,', '    "receiptRefund": null,', '    "itemCount": 0,', '    "items": [',
            '      {"jp": "收據上的原文品名", "zh": "簡短中文品名（可推測）", "unit": 249, "qty": 1, "star": true, "rate": 8' + (withCat ? ', "cat": "餐飲"' : '') + '}', '    ]', '  }', '}', '',
            '欄位規則：',
            '1. items：每個品項一筆。收據寫「3コ×単227 ¥681」就是 unit=227、qty=3。同名但條碼不同的品項要分成兩筆。品名前的部門碼（如 0101、0055）和單獨一行的條碼數字不是品項，品名請去掉這些數字。收據只有一行總價、沒有「單價×數量」時，unit 填該行總價、qty 填 1，品名裡的「9枚」「9コ」等入數留在品名，不要拿來當 qty。',
            '2. unit：收據上的單價數字，不要自己換算或加減稅。',
            '3. taxMode：品項價格是未稅（合計 ＝ 小計 ＋ 稅額）填 "excl"；價格已含稅（內稅／税込）填 "incl"。請用「小計、稅額、合計」是否相加成立來判斷。價格後面的「外」是外稅、「内」是內稅標記。若同一張收據內有些品項外稅、有些內稅（收據會分別列出「外稅對象額」與「內稅對象額」），收據的 taxMode 填大多數品項的，與它不同的品項各自加上 "taxMode": "incl" 或 "excl"。',
            '4. rate：消費稅率，只填 8 或 10。請看這張收據自己的註腳，找出哪個標記代表軽減稅率（8%）：常見有「*」「軽」「※」「◆」，食品飲料（酒類除外）通常是 8，其餘是 10。若註腳說明某標記是別的意思（例如「*印はセルフメディケーション対象」），不要當成 8%。',
            '5. star：該品項是否為觀光客退稅（免稅）對象。只有收據明確標示免稅／退稅的品項才填 true，其餘一律填 false。注意「★は免税事業者の標準税率商品」是指店家為免稅事業者，不是退稅標記，請填 false。',
            '6. couponPercent：收據上的整單折扣百分比（例如「クーポン割引 5%」填 5），沒有填 0。固定金額的折扣、クーポン、ポイント利用、端數値引等，每一項放進 discounts，例如 [{"name": "クーポン", "amount": 100}]，amount 填正整數日圓（折掉的金額），沒有就填 []。',
            '7. receiptTotal：收據最終合計（含稅總額，日圓整數）。receiptRefund：收據上的免稅返金額／退稅額，沒有就填 null。',
            '8. 請自行核對：所有品項 unit × qty 加總要等於收據的折扣前小計，總件數要等於收據的點數。不一致時，請在 JSON 外面列出可能漏掉或看錯的品項。',
            '9. 看不清楚的品名請用最接近的文字，並在 JSON 外面標註。',
            '10. itemCount：收據上印的總點數／總件數（例如「点数 12」「合計点数 1点」「5点買」「2個」），沒印就填 0。「客数」是人數，不是件數。',
            (multi ? '11. 若照片只拍到收據的一部分（缺上半或下半、沒看到合計），請先在 JSON 外面說明並詢問我，不要硬湊；多張照片重疊的品項只列一次。' : '11. 若照片只拍到收據的一部分（缺上半或下半、沒看到合計），或混入不屬於同一張收據的照片，請先在 JSON 外面說明並詢問我，不要硬湊；多張照片重疊的品項只列一次。')
        ].concat(withCat ? [`12. cat：每個品項的分類，只能從這些選一個：${cats.map((c) => `「${c}」`).join('')}。判斷不出來填「其他」。`] : [],
            multi ? ['13. 我可能一次附上好幾張「不同的收據」。每張收據各整理成一包（就是上面 receipt 裡面的那包欄位），全部放進陣列，輸出成 {"receipts": [第一張收據, 第二張收據, …]}；同一張收據拍成多張照片（上半、下半）請合併成一包。每張收據的 name、date、receiptTotal、itemCount 要分開填。無法判斷某張照片屬於哪一張收據時，請先在 JSON 外面詢問我。'] : []).join('\n');
    }

    // ---------- 介面（只在瀏覽器執行） ----------
    const COLORS = ['#d9381e', '#2b7de9', '#1f9d6b', '#a855f7', '#e8a317', '#0ea5b7'];
    const KEY = 'ledger_dt';
    const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    const yen = (n) => '¥' + Math.round(n).toLocaleString('en-US');
    const blank = () => ({ id: 'd' + Date.now().toString(36), ts: Date.now(), name: '', date: '', payer: '', notes: {}, receipt: null, assign: {}, basis: 'before', coupon: true, active: '' });
    // 待處理資料：每份收據一個草稿（名稱、日期、付款人各自獨立），每次輸入都會暫存，按 ✕ 不會刪除
    let DB = { drafts: {} };
    try {
        const v = typeof cacheLoad === 'function' && cacheLoad(KEY);
        if (v && v.drafts && typeof v.drafts === 'object') DB = { drafts: v.drafts };
        else if (v && v.receipt && Array.isArray(v.receipt.items)) { const d = { ...blank(), ...v, name: v.receipt.name || '', date: v.receipt.date || '' }; DB.drafts[d.id] = d; }
    } catch (e) { }
    const meaningful = (d) => !!(d.receipt || d.name || d.date || d.payer);
    const flush = () => { try { if (typeof cacheSave === 'function') cacheSave(KEY, DB); } catch (e) { } };
    const keep = (d) => { if (meaningful(d)) { d.ts = Date.now(); DB.drafts[d.id] = d; } else delete DB.drafts[d.id]; flush(); };
    function list() {
        return Object.values(DB.drafts).sort((a, b) => b.ts - a.ts).map((d) => {
            const its = d.receipt ? d.receipt.items : [];
            return { id: d.id, title: d.name || (d.receipt && d.receipt.name) || '未命名收據', date: d.date || '', qty: its.reduce((a, i) => a + i.qty, 0),
                got: Object.values(d.assign || {}).reduce((a, r) => a + Object.values(r).reduce((x, y) => x + y, 0), 0), has: !!d.receipt };
        });
    }
    function remove(id) { delete DB.drafts[id]; flush(); }
    let cur = null, curOpts = null;

    // ---------- 加速 AI 流程（複製並開啟 AI、貼上匯入） ----------
    const AI_URL = { 'ai-claude': 'https://claude.ai/new?q=', 'ai-gpt': 'https://chatgpt.com/?q=', 'ai-gemini': 'https://gemini.google.com/app' };
    function copyText(t) {
        try { if (navigator.clipboard && window.isSecureContext) return navigator.clipboard.writeText(t).then(() => true, () => false); } catch (e) { }
        try { const ta = document.createElement('textarea'); ta.value = t; ta.style.cssText = 'position:fixed;opacity:0'; document.body.appendChild(ta); ta.select(); const ok = document.execCommand('copy'); ta.remove(); return Promise.resolve(!!ok); } catch (e) { return Promise.resolve(false); }
    }
    function aiToolsHtml(fileId) {
        return `<p class="ld-sec">① 把提示詞送去 AI</p>
            <div class="ld-btns"><button type="button" class="lg-btn sm" data-a="ai-claude">開啟 Claude</button><button type="button" class="lg-btn sm" data-a="ai-gpt">開啟 ChatGPT</button><button type="button" class="lg-btn sm" data-a="ai-gemini">開啟 Gemini</button><button type="button" class="lg-btn sm ghost" data-a="ai-copy">只複製提示詞</button></div>
            <p class="lg-muted">按下按鈕會先複製提示詞，再開啟該 AI。Claude、ChatGPT 會自動帶入提示詞；Gemini 需要在輸入框長按貼上。收據照片要在 AI 裡手動選擇上傳，再送出。</p>
            <p class="ld-sec">② 把 AI 的回覆帶回來</p>
            <div class="ld-btns"><button type="button" class="lg-btn sm" data-a="ai-paste">📋 貼上並匯入</button><label class="lg-btn sm ghost" for="${fileId}">選擇檔案匯入</label><input type="file" id="${fileId}" hidden accept=".json,.txt,application/json,text/plain"></div>
            <p class="lg-muted">AI 回覆後，複製它給的 JSON，回到這裡按「貼上並匯入」；也可以貼到下方文字框。</p>`;
    }
    // o: {prompt: () => 提示詞, onText(text, 來源), say(文字, 是否錯誤)}
    function wireAi(root, o) {
        root.addEventListener('click', (ev) => {
            const b = ev.target.closest && ev.target.closest('[data-a^="ai-"]');
            if (!b) return;
            const a = b.dataset.a, t = o.prompt();
            if (AI_URL[a]) {
                copyText(t);
                window.open(a === 'ai-gemini' ? AI_URL[a] : AI_URL[a] + encodeURIComponent(t), '_blank');
                o.say(a === 'ai-gemini' ? '已複製提示詞並開啟 Gemini。請在輸入框長按貼上提示詞，手動上傳收據照片後送出；AI 回覆後複製 JSON，再回來按「貼上並匯入」。'
                    : '已複製提示詞並開啟 AI；若沒有自動帶入，請在輸入框長按貼上。請手動上傳收據照片後送出；AI 回覆後複製 JSON，再回來按「貼上並匯入」。');
            } else if (a === 'ai-copy') {
                copyText(t).then((ok) => (ok ? o.say('已複製提示詞。貼給 AI 並手動上傳收據照片，再把回傳的 JSON 帶回來。') : o.say('無法自動複製，請改用「開啟 Claude／ChatGPT」。', true)));
            } else if (a === 'ai-paste') {
                if (!navigator.clipboard || !navigator.clipboard.readText) return o.say('此瀏覽器不能自動讀取剪貼簿，請把 JSON 貼到下方文字框再按匯入。', true);
                navigator.clipboard.readText().then((x) => o.onText(x, '剪貼簿'), () => o.say('沒有取得剪貼簿權限，請把 JSON 貼到下方文字框再按匯入。', true));
            }
        });
    }

    // ---------- 個人記帳：逐品項匯入（可多張收據，每張各自的支付方式） ----------
    // 待處理草稿：只存在本機（與團體的明細分帳分開存），每次變動都會暫存，按 ✕ 不會刪除，寫入個人記帳成功才清掉
    const PKEY = 'ledger_dp';
    const rk = () => 'k' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5);
    // 舊版草稿（單張收據）轉成收據清單
    function migrateP(d) {
        if (d && d.receipt && !Array.isArray(d.receipts)) {
            d.receipts = [{ key: rk(), receipt: d.receipt, name: d.name || '', date: d.date || '', pay: d.pay || '', basis: d.basis || 'before', coupon: d.coupon !== false, cat: d.cat || {}, flag: d.flag || {}, off: d.off || {} }];
        }
        if (d) { delete d.receipt; delete d.name; delete d.date; delete d.pay; delete d.basis; delete d.coupon; delete d.cat; delete d.flag; delete d.off; if (!Array.isArray(d.receipts)) d.receipts = []; }
        return d;
    }
    let PDB = { drafts: {} };
    try { const v = typeof cacheLoad === 'function' && cacheLoad(PKEY); if (v && v.drafts && typeof v.drafts === 'object') { PDB = { drafts: v.drafts }; Object.values(PDB.drafts).forEach(migrateP); } } catch (e) { }
    const flushP = () => { try { if (typeof cacheSave === 'function') cacheSave(PKEY, PDB); } catch (e) { } };
    function listPersonal() {
        return Object.values(PDB.drafts).filter((d) => d && d.receipts && d.receipts.length).sort((a, b) => b.ts - a.ts).map((d) => {
            const f = d.receipts[0], n = d.receipts.length;
            return { id: d.id, title: (f.name || f.receipt.name || '未命名收據') + (n > 1 ? `　等 ${n} 張` : ''), date: f.date || '', count: d.receipts.reduce((a, x) => a + x.receipt.items.length, 0) };
        });
    }
    function removePersonal(id) { delete PDB.drafts[id]; flushP(); }
    let curPOpts = null;
    function closePersonal() {
        const el = typeof document !== 'undefined' && document.getElementById('ldp-root');
        if (!el) return;
        el.remove(); document.body.style.overflow = '';
        const o = curPOpts; curPOpts = null;
        if (o && o.onClose) o.onClose();
    }
    function openPersonal(opts) {
        closePersonal();
        const cats = opts.cats || [], pays = opts.pays || [], dflt = cats.includes('其他') ? '其他' : cats[0];
        curPOpts = opts;
        const ed = opts.edit ? editFromRows(opts.edit.rows) : null;
        const fresh = () => ({ id: 'p' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5), ts: Date.now(), receipts: [], target: 'add' });
        const st = ed ? { id: 'edit', ts: Date.now(), target: 'add', receipts: [{ key: rk(), receipt: ed.receipt, name: ed.name, date: ed.date, pay: ed.pay, basis: ed.basis, coupon: ed.coupon, cat: ed.cat, flag: {}, off: {}, legacy: ed.legacy, fixed: ed.fixed }] } : Object.assign(fresh(), migrateP((opts.id && PDB.drafts[opts.id]) || {}));
        if (!ed) st.receipts.forEach((x) => x.receipt.items.forEach((it) => { if (!cats.includes(x.cat[it.id])) x.cat[it.id] = dflt; }));
        const keepP = () => { if (!ed && st.receipts.length) { st.ts = Date.now(); PDB.drafts[st.id] = { ...st }; flushP(); } };
        const el = document.createElement('div');
        el.id = 'ldp-root'; el.className = 'ld';
        el.innerHTML = `<div class="ld-head"><b>${ed ? '✏️ 編輯整張收據' : '🧾 逐品項匯入個人記帳'}</b><button type="button" data-a="p-close" aria-label="關閉">✕</button></div>
            <div class="ld-scroll">
                ${ed ? '' : `<details class="ld-card" id="ldp-imp" open><summary>匯入收據（AI 整理的 JSON，可一次多張）</summary>
                    <p class="lg-muted lg-mt">每個品項會各記一筆個人支出（日圓），並由 AI 先分好類，匯入後可逐項修改分類，也可點品項右邊的稅率、退稅標記修正 AI 看錯的地方。可一次匯入多張收據，每張各自選支付方式。</p>
                    <div id="ldp-target"></div>
                    ${aiToolsHtml('ldp-file')}
                    <textarea id="ldp-paste" class="lg-in lg-mt" rows="4" placeholder="把 AI 回傳的 JSON 貼在這裡"></textarea>
                    <button type="button" class="lg-btn sm lg-mt" data-a="p-import">匯入貼上的內容</button>
                </details>`}
                <p class="ld-msg" id="ldp-msg" role="status"></p>
                <div id="ldp-main"></div>
            </div>
            <div class="ld-foot"><button type="button" class="lg-btn wide" id="ldp-apply" data-a="p-apply" disabled>${ed ? '儲存修改' : '寫入個人記帳'}</button></div>`;
        document.body.appendChild(el);
        document.body.style.overflow = 'hidden';
        const $ = (q) => el.querySelector(q);
        const say = (t, bad) => { const m = $('#ldp-msg'); m.textContent = t; m.className = 'ld-msg' + (bad ? ' bad' : ''); };
        const byKey = (k) => st.receipts.find((x) => x.key === k);
        const amts = (x) => (x.legacy ? x.receipt.items.map((it) => x.fixed[it.id]) : itemAmounts(x.receipt, x.coupon, x.basis));
        const picked = (x) => { const am = amts(x); return x.receipt.items.map((it, i) => ({ it, amount: am[i] })).filter((y) => !x.off[y.it.id] && y.amount > 0); };
        const okDate = (x) => /^\d{4}-\d{2}-\d{2}$/.test(x.date);
        function renderTarget() {
            if (!$('#ldp-target')) return;
            $('#ldp-target').innerHTML = st.receipts.length ? `<p class="ld-sec">這次匯入的收據要放在</p><div class="lg-seg sm">${[['add', '加入目前這份草稿'], ['new', '另存為新草稿']].map(([k, l]) => `<button type="button" data-a="p-target" data-v="${k}" class="${st.target === k ? 'on' : ''}">${l}</button>`).join('')}</div>` : '';
        }
        function renderFoot() {
            const b = $('#ldp-apply');
            if (ed) {
                const x = st.receipts[0], ps = picked(x), d = Object.keys(x.off).length, sum = ps.reduce((a, y) => a + y.amount, 0);
                b.disabled = !ps.length || !x.pay || !okDate(x);
                b.textContent = !ps.length ? '至少要留一個品項' : !x.pay ? '請先選擇支付方式' : !okDate(x) ? '請選擇日期' : `儲存修改（${ps.length} 筆・${yen(sum)}${d ? `・刪除 ${d} 筆` : ''}）`;
                return;
            }
            const act = st.receipts.map((x) => ({ x, ps: picked(x) })).filter((y) => y.ps.length);
            if (!st.receipts.length) { b.disabled = true; b.textContent = '寫入個人記帳'; return; }
            const n = act.reduce((a, y) => a + y.ps.length, 0), sum = act.reduce((a, y) => a + y.ps.reduce((u, v) => u + v.amount, 0), 0);
            const noPay = act.some((y) => !y.x.pay), noDate = act.some((y) => !okDate(y.x));
            b.disabled = !act.length || noPay || noDate;
            b.textContent = !act.length ? '沒有可寫入的品項' : noPay ? '請先為每張收據選擇支付方式' : noDate ? '請為每張收據選擇日期' : `寫入個人記帳（${act.length} 張・${n} 筆・${yen(sum)}）`;
        }
        // 試算每個品項的稅額，以及依稅率、退稅彙總
        const taxOf = (x, it) => calcPerson([{ item: it, n: it.qty }], { basis: 'before', taxMode: x.receipt.taxMode, disc: x.coupon && x.receipt.couponPercent > 0 ? 1 - x.receipt.couponPercent / 100 : 1 });
        function taxSum(x) {
            const by = {}; let all = 0, rf = 0;
            x.receipt.items.forEach((it) => { if (x.off[it.id]) return; const c = taxOf(x, it); by[it.rate] = (by[it.rate] || 0) + c.tax; all += c.tax; rf += it.star ? c.refund : 0; });
            const ks = Object.keys(by).sort((a, b) => a - b);
            return `🧾 試算稅額：${ks.map((k) => `${k}% ${yen(by[k])}`).join('・') || '—'}（共 ${yen(all)}）${rf > 0 ? `・預計可退 ${yen(rf)}` : ''}`;
        }
        function recHtml(x, idx) {
            const r = x.receipt, am = amts(x), q = r.items.reduce((a, i) => a + i.qty, 0), warns = x.legacy ? [] : checkReceipt(r, x.coupon), k = esc(x.key);
            const cp = r.couponPercent > 0 ? `<label class="ld-chk"><input type="checkbox" data-a="p-coupon" data-k="${k}" ${x.coupon ? 'checked' : ''}> 套用收據上的 ${r.couponPercent}% 折扣</label>` : '';
            return `<div class="ld-card ldp-rec"><div class="ldp-rh"><p class="lg-h">${st.receipts.length > 1 ? `第 ${idx + 1} 張　` : ''}${esc(r.name)}<small>　${r.items.length} 項／${q} 件${x.legacy ? '' : `・價格為${taxLabel(r)}`}${r.total ? '・收據合計 ' + yen(r.total) : ''}</small></p>${ed ? '' : `<button type="button" class="lg-btn sm ghost danger" data-a="p-rm" data-k="${k}">移除這張</button>`}</div>
                <label class="lg-lbl">收據名稱（列表群組標題）</label><input class="lg-in" data-a="p-name" data-k="${k}" maxlength="50" value="${esc(x.name)}">
                <label class="lg-lbl">日期</label><input type="date" class="lg-in" data-a="p-date" data-k="${k}" value="${esc(x.date)}">
                <label class="lg-lbl">支付方式</label><div class="lg-seg sm">${pays.map(([pk, l]) => `<button type="button" data-a="p-pay" data-k="${k}" data-v="${esc(pk)}" class="${x.pay === pk ? 'on' : ''}">${esc(l)}</button>`).join('')}</div>
                ${x.legacy ? '' : `<div class="lg-seg sm lg-mt">${[['before', '免稅前（含稅價）'], ['after', '免稅後（扣預計退稅）']].map(([bk, l]) => `<button type="button" data-a="p-basis" data-k="${k}" data-v="${bk}" class="${x.basis === bk ? 'on' : ''}">${l}</button>`).join('')}</div>`}
                ${cp}
                ${warns.map((w) => `<p class="ld-note warn">⚠️ ${esc(w)}</p>`).join('')}
                ${x.legacy ? '<p class="lg-muted">這張收據是舊版匯入的，沒有儲存稅與折扣資料，只能修改名稱、日期、支付方式與分類。</p>' : ''}
                ${!x.legacy && (r.couponPercent > 0 || fixedDisc(r)) ? `<p class="lg-muted">🏷️ 折扣／優惠：${esc([r.couponPercent > 0 ? `整單折扣 ${r.couponPercent}%（${x.coupon ? '已套用' : '未套用'}）` : '', discText(r)].filter(Boolean).join('、'))}${fixedDisc(r) ? '。固定金額折扣不會分攤到品項，品項金額為折扣前' : ''}</p>` : ''}
                ${x.legacy ? '' : `<p class="lg-muted">${esc(taxSum(x))}</p>`}
                <p class="ld-sec">${ed ? '各品項分類（取消勾選＝刪除這筆個人支出）' : '各品項分類（取消勾選＝不記這一項）'}</p>
                <div class="ld-items">${r.items.map((it, i) => `<div class="ld-item"><input type="checkbox" data-a="p-on" data-k="${k}" data-i="${it.id}" ${x.off[it.id] ? '' : 'checked'} aria-label="記入"><div class="ld-i"><b>${esc(it.zh && it.zh !== it.jp ? it.zh : it.jp)}</b><small class="ld-meta">${x.legacy ? '' : `${yen(it.unit)} × ${it.qty}・稅 ${yen(taxOf(x, it).tax)}<button type="button" class="ld-tg" data-a="p-rate" data-k="${k}" data-i="${it.id}">${it.rate}%</button><button type="button" class="ld-tg ${it.star ? 'on' : ''}" data-a="p-star" data-k="${k}" data-i="${it.id}">${it.star ? '★ 退稅' : '不退稅'}</button>`}</small>${x.flag[it.id] ? `<small class="ld-flag">AI 填「${esc(x.flag[it.id])}」不在分類清單，已先歸「${esc(dflt)}」</small>` : ''}</div><div class="ldp-r"><b>${yen(am[i])}</b><select class="lg-in ldp-cat" data-a="p-cat" data-k="${k}" data-i="${it.id}">${(cats.includes(x.cat[it.id]) || !x.cat[it.id] ? cats : [...cats, x.cat[it.id]]).map((c) => `<option value="${esc(c)}" ${x.cat[it.id] === c ? 'selected' : ''}>${esc(c)}</option>`).join('')}</select></div></div>`).join('')}</div></div>`;
        }
        function renderMain() {
            $('#ldp-main').innerHTML = st.receipts.length ? st.receipts.map(recHtml).join('') : '<div class="ld-card"><p class="lg-muted">還沒有收據。請先匯入。</p></div>';
            renderTarget(); renderFoot();
        }
        async function doImport(text, from) {
            const p = parseReceipts(text, false);
            if (p.error) { say(`匯入失敗${from ? '（' + from + '）' : ''}：${p.error}`, true); return; }
            let list = p.receipts, skipped = 0;
            const dup = findDupes(list);
            if (dup.length && await ask(`這次匯入有 ${dup.length} 張收據看起來重複（店名、日期、品項、合計都相同）：\n${dup.map(([i, j]) => `第 ${i + 1} 張與第 ${j + 1} 張「${list[i].name}」`).join('\n')}\n\n按「確定」略過重複的，按「取消」全部保留。`)) {
                const drop = new Set(dup.map((d) => d[1]));
                list = list.filter((_, i) => !drop.has(i)); skipped = drop.size;
            }
            if (st.receipts.length && st.target === 'new') { keepP(); Object.assign(st, fresh()); }
            const first = st.receipts[0] || {}, pay0 = first.pay || '', basis0 = first.basis || 'before';
            const base = { n: st.receipts.reduce((a, x) => a + x.receipt.items.length, 0), keys: st.receipts.filter((x) => (x.receipt.store || '').trim()).map((x) => x.receipt.store.trim() + '|' + (x.receipt.date || '')), dates: st.receipts.map((x) => x.receipt.date).filter(Boolean) };
            let nf = 0, nw = 0, extra = 0;
            packReceipts(list, 10, base).forEach((g, gi) => {
                if (!g.length) return;
                const xs = g.map((r) => {
                    const x = { key: rk(), receipt: r, name: r.name, date: r.date || opts.today || '', pay: pay0, basis: basis0, coupon: true, cat: {}, flag: {}, off: {} };
                    r.items.forEach((it) => { if (cats.includes(it.cat)) x.cat[it.id] = it.cat; else { x.cat[it.id] = dflt; if (it.cat) x.flag[it.id] = it.cat; } });
                    nf += Object.keys(x.flag).length; nw += checkReceipt(r, true).length;
                    return x;
                });
                if (gi === 0) st.receipts.push(...xs);
                else { const d = Object.assign(fresh(), { receipts: xs }); PDB.drafts[d.id] = d; extra++; }
            });
            st.target = 'add';
            renderMain();
            say([`已匯入 ${list.length} 張收據：${list.map((r) => `「${r.name}」${r.items.length} 項`).join('、')}。`, skipped ? `已略過 ${skipped} 張重複收據。` : '', extra ? `每份草稿最多約 10 項（一張收據不拆開），已多分出 ${extra} 份草稿，在「待處理的收據匯入」清單裡。` : '', p.errs.length ? `有 ${p.errs.length} 張無法匯入：${p.errs.join('；')}` : '', nf ? `${nf} 項的分類不在清單內，已先歸「${dflt}」，請確認。` : '', nw ? '⚠️ 有收據可能不完整，請看各張收據下方的警告（仍可繼續）。' : ''].filter(Boolean).join('\n'), p.errs.length > 0 || nf > 0 || nw > 0);
            keepP(); flushP();
            $('#ldp-imp').open = false;
            $('#ldp-paste').value = '';
        }
        if (!ed) wireAi(el, { prompt: () => buildPrompt(cats, true), onText: doImport, say });
        el.addEventListener('click', async (ev) => {
            const b = ev.target.closest && ev.target.closest('[data-a^="p-"]');
            if (!b) return;
            const a = b.dataset.a, x = b.dataset.k && byKey(b.dataset.k);
            if (a === 'p-close') closePersonal();
            else if (a === 'p-import') doImport($('#ldp-paste').value);
            else if (a === 'p-target') { st.target = b.dataset.v; renderTarget(); }
            else if (a === 'p-pay' && x) { st.receipts.forEach((y) => { y.pay = b.dataset.v; }); keepP(); renderMain(); }
            else if ((a === 'p-rate' || a === 'p-star') && x) {
                const it = x.receipt.items.find((y) => y.id === +b.dataset.i);
                if (it) { if (a === 'p-star') it.star = !it.star; else it.rate = it.rate === 8 ? 10 : 8; keepP(); renderMain(); }
            }
            else if (a === 'p-basis' && x) { st.receipts.forEach((y) => { y.basis = b.dataset.v; }); keepP(); renderMain(); }
            else if (a === 'p-rm' && x) {
                if (!await ask(`移除「${x.name || x.receipt.name}」這張收據？`)) return;
                st.receipts = st.receipts.filter((y) => y !== x);
                if (st.receipts.length) keepP(); else { removePersonal(st.id); }
                renderMain();
            }
            else if (a === 'p-apply') {
                if (b.disabled) return;
                if (ed) {
                    const y = st.receipts[0], am = amts(y), dels = Object.keys(y.off).length;
                    if (dels && !await ask(`有 ${dels} 個品項取消勾選，儲存後會刪除這 ${dels} 筆個人支出，確定嗎？`)) return;
                    b.disabled = true;
                    Promise.resolve(opts.onApply({ edit: true, rid: opts.edit.rid, legacy: y.legacy, name: y.name.trim() || y.receipt.name, date: y.date, pay: y.pay, meta: metaOf(y),
                        rows: y.receipt.items.map((it, i) => ({ rowId: ed.rowIds[i], del: !!y.off[it.id], amount: am[i], cat: y.cat[it.id] || dflt, rc: rcOf(it) })) })).then((ok) => { if (ok !== false) closePersonal(); else renderFoot(); }, () => renderFoot());
                    return;
                }
                const receipts = st.receipts.map((y) => ({ rid: 'r' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5), name: y.name.trim() || y.receipt.name, date: y.date, pay: y.pay,
                    meta: metaOf(y), rows: picked(y).map((z) => ({ rc: rcOf(z.it), title: (z.it.zh && z.it.zh !== z.it.jp ? z.it.zh : z.it.jp) + (z.it.qty > 1 ? ` ×${z.it.qty}` : ''), jp: z.it.jp, amount: z.amount, cat: y.cat[z.it.id] || dflt })) })).filter((y) => y.rows.length);
                b.disabled = true;
                Promise.resolve(opts.onApply({ receipts })).then((ok) => { if (ok !== false) { removePersonal(st.id); closePersonal(); } else renderFoot(); }, () => renderFoot());
            }
        });
        el.addEventListener('change', (ev) => {
            const t = ev.target, d = t.dataset || {}, x = d.k && byKey(d.k);
            if (t.id === 'ldp-file') {
                const f = t.files && t.files[0]; if (!f) return;
                const rd = new FileReader();
                rd.onload = () => doImport(String(rd.result), f.name);
                rd.onerror = () => say('讀取檔案失敗', true);
                rd.readAsText(f); t.value = '';
            } else if (!x) return;
            else if (d.a === 'p-cat') { x.cat[+d.i] = t.value; keepP(); }
            else if (d.a === 'p-on') { if (t.checked) delete x.off[+d.i]; else x.off[+d.i] = true; keepP(); renderFoot(); }
            else if (d.a === 'p-coupon') { x.coupon = t.checked; keepP(); renderMain(); }
            else if (d.a === 'p-date') { st.receipts.forEach((y) => { y.date = t.value; }); keepP(); renderMain(); }
        });
        el.addEventListener('input', (ev) => { const t = ev.target, x = t.dataset && t.dataset.a === 'p-name' && byKey(t.dataset.k); if (x) { x.name = t.value; keepP(); } });
        renderMain();
        if (!ed && st.receipts.length) $('#ldp-imp').open = false;
        if (ed && !ed.legacy) {
            const x = st.receipts[0], am = amts(x), n = x.receipt.items.filter((it, i) => am[i] !== ed.fixed[it.id]).length;
            if (n) say(`有 ${n} 項的金額與匯入時不同（可能曾單獨修改過）。儲存後會以這裡的計算結果為準。`, true);
        }
    }

    function open(opts) {
        close();
        const people = opts.people || [];
        if (!people.length) return;
        curOpts = opts;
        const st = cur = (opts.id && DB.drafts[opts.id]) || blank();
        if (!st.notes || typeof st.notes !== 'object') st.notes = {};
        if (!people.some((p) => p.id === st.active)) st.active = people[0].id;
        const el = document.createElement('div');
        el.id = 'ld-root'; el.className = 'ld';
        el.innerHTML = `<div class="ld-head"><b>🧾 明細分帳</b><button type="button" data-a="close" aria-label="關閉">✕</button></div>
            <div class="ld-scroll">
                <details class="ld-card" id="ld-imp"><summary>匯入收據（AI 整理的 JSON，或舊版匯出檔）</summary>
                    <p class="lg-muted lg-mt">新收據：用下方按鈕把提示詞帶去 AI、上傳收據照片，再把回傳的 JSON 貼回來。可一次匯入多張收據：一張收據一份草稿，這份還沒有收據時第一張放進來，其餘（或這份已有收據時）會另存為新的待處理草稿，不會蓋掉現有內容。舊版匯出檔（含朋友與分配）會依名字對應到團員。</p>
                    ${aiToolsHtml('ld-file')}
                    <textarea id="ld-paste" class="lg-in lg-mt" rows="4" placeholder="把 AI 回傳的 JSON 貼在這裡（含 \`\`\`json 也沒關係）"></textarea>
                    <button type="button" class="lg-btn sm lg-mt" data-a="import">匯入貼上的內容</button>
                </details>
                <div class="ld-card">
                    <p class="lg-h">這筆記帳資料<small>　獨立暫存，按 ✕ 不會刪除，可從記帳頁「待處理」繼續</small></p>
                    <label class="lg-lbl" for="ld-name">名稱</label><input id="ld-name" class="lg-in" maxlength="50" placeholder="例：唐吉訶德 米子店">
                    <label class="lg-lbl" for="ld-date">日期</label><input id="ld-date" type="date" class="lg-in">
                    <label class="lg-lbl" for="ld-payer">付款人</label><select id="ld-payer" class="lg-in"><option value="">請選擇付款人</option>${people.map((p) => `<option value="${esc(p.id)}">${esc(p.name)}</option>`).join('')}</select>
                </div>
                <p class="ld-msg" id="ld-msg" role="status"></p>
                <div class="ld-card" id="ld-main"></div>
                <div class="ld-card" id="ld-res"></div>
            </div>
            <div class="ld-foot"><button type="button" class="lg-btn wide" id="ld-apply" data-a="apply">套用到記帳</button></div>`;
        document.body.appendChild(el);
        document.body.style.overflow = 'hidden';
        const $ = (s) => el.querySelector(s);
        $('#ld-name').value = st.name; $('#ld-date').value = st.date; $('#ld-payer').value = people.some((p) => p.id === st.payer) ? st.payer : '';
        const items = () => (st.receipt ? st.receipt.items : []);
        const EPS = 1e-6;
        const asg = (iid, pid) => ((st.assign[iid] || {})[pid]) || 0;
        const tot = (iid) => Object.values(st.assign[iid] || {}).reduce((a, b) => a + b, 0);
        const cnt = (pid) => items().reduce((a, it) => a + asg(it.id, pid), 0);
        const remain = (it) => { const r = it.qty - tot(it.id); return r > EPS ? r : 0; };
        const linesFor = (pid) => items().map((item) => ({ item, n: asg(item.id, pid) })).filter((l) => l.n > 0);
        const cfg = () => { const r = st.receipt; return { basis: st.basis, taxMode: r.taxMode, disc: st.coupon && r.couponPercent > 0 ? 1 - r.couponPercent / 100 : 1 }; };
        const edited = (it) => { const m = []; if (it.rate0 != null && it.rate !== it.rate0) m.push(`稅率原 ${it.rate0}%`); if (it.star0 != null && it.star !== it.star0) m.push(`退稅原${it.star0 ? '為 ★' : '為不退稅'}`); return m.length ? `<span class="ld-edt">✎ 已手動改（${m.join('、')}）</span>` : ''; };
        const shut = {};
        let itemsShut = false, splitIid = null, amode = 'manual', confirmK = null, editIid = null, draft = null, editErr = '';
        const splitSel = new Set(), bulkSel = new Set(), pickSel = new Set(), pot = {};
        st.man = st.man || {}; st.spl = st.spl || {};
        const manOf = (iid) => st.man[iid] || {}, splOf = (iid) => st.spl[iid] || [];
        const manTot = (iid) => Object.values(manOf(iid)).reduce((a, b) => a + b, 0), splTot = (iid) => splOf(iid).reduce((a, b) => a + b.k, 0);
        const hasMan = (iid) => manTot(iid) > EPS, lockedIt = (it) => splTot(it.id) > EPS && remain(it) === 0;
        const potOf = (it) => { const r = remain(it), v = pot[it.id] == null ? r : pot[it.id]; return Math.max(Math.min(v, r), Math.min(1, r)); };
        function recompute(iid) { const o = mergeShares(manOf(iid), splOf(iid)); if (Object.keys(o).length) st.assign[iid] = o; else delete st.assign[iid]; }
        // 匯入、清除等動作直接改了 assign 時，把它當成手動分配重建
        function normalize() {
            items().forEach((it) => {
                const a = st.assign[it.id] || {}, d = mergeShares(manOf(it.id), splOf(it.id)), ks = new Set([...Object.keys(a), ...Object.keys(d)]);
                if ([...ks].some((k) => Math.abs((a[k] || 0) - (d[k] || 0)) > EPS)) { delete st.spl[it.id]; if (Object.keys(a).length) st.man[it.id] = { ...a }; else delete st.man[it.id]; }
            });
        }
        function setMan(iid, pid, n) {
            const it = items().find((x) => x.id === iid); if (!it) return;
            n = Math.max(0, Math.min(n, (manOf(iid)[pid] || 0) + remain(it)));
            st.man[iid] = st.man[iid] || {};
            if (n > EPS) st.man[iid][pid] = n; else delete st.man[iid][pid];
            if (!hasMan(iid)) delete st.man[iid];
            recompute(iid);
        }
        function addBatch(iid, ids, k) { (st.spl[iid] = st.spl[iid] || []).push({ k, ids: [...ids] }); delete pot[iid]; recompute(iid); }
        const dMax = (it, ri) => it.qty - manTot(it.id) - draft.reduce((a, b, j) => a + (j === ri ? 0 : b.k), 0);
        // 每人結果；品項全部分完、收據有合計、折扣設定一致、差距在 5 円內時，把每人金額對齊收據合計
        const rows = () => {
            const S = cfg(), r = st.receipt, out = [];
            people.forEach((p) => { const lines = linesFor(p.id); if (lines.length) { const c = calcPerson(lines, S); out.push({ p, lines, c, adj: 0, amount: c.amount }); } });
            out.aligned = false;
            if (out.length && r.total > 0 && items().every((it) => remain(it) === 0) && (st.coupon || !(r.couponPercent > 0))
                && Math.abs(Math.round(out.reduce((a, x) => a + x.c.raw, 0)) - r.total) <= 5) {
                const al = alignTotals(out.map((x) => x.c.raw), r.total);
                out.forEach((x, i) => { x.adj = al[i] - x.c.gross; x.amount = x.c.amount + x.adj; });
                out.aligned = true;
            }
            return out;
        };
        const color = (pid) => COLORS[Math.max(0, people.findIndex((p) => p.id === pid)) % COLORS.length];
        function say(t, bad) { const m = $('#ld-msg'); m.textContent = t; m.className = 'ld-msg' + (bad ? ' bad' : ''); }

        function editPanel(it) {
            const rows = draft.map((b, ri) => `<div class="ld-brow"><div class="ld-brow-h"><b>第 ${ri + 1} 筆</b><span class="ld-pot">件數 <button type="button" data-a="d-k" data-r="${ri}" data-d="-1" aria-label="減少">−</button><b>${fmtQty(b.k)}</b><button type="button" data-a="d-k" data-r="${ri}" data-d="1" aria-label="增加">＋</button></span><button type="button" class="ld-tg on" data-a="d-del" data-r="${ri}">刪除此筆</button></div>
                <div class="lg-chips">${people.map((p) => `<button type="button" data-a="d-m" data-r="${ri}" data-id="${esc(p.id)}" class="lg-chip ${b.ids.includes(p.id) ? 'on' : ''}" style="--c:${color(p.id)}">${esc(p.name)}</button>`).join('')}</div>
                <div class="ld-bdgs">${b.ids.length ? b.ids.map((id) => { const p = people.find((x) => x.id === id); return p ? `<span class="ld-bdg" style="--c:${color(id)}">${esc(p.name)}×${fmtQty(b.k / b.ids.length)}</span>` : ''; }).join('') : '<span class="lg-muted">尚未選人</span>'}</div></div>`).join('');
            const sum = mergeShares(manOf(it.id), draft), cf = confirmK && confirmK.k === 'e-unsplit' && confirmK.i === it.id;
            return `<div class="ld-split"><p class="ld-sec">編輯「${esc(it.zh || it.jp)}」的平分</p>${rows || '<p class="lg-muted">沒有平分紀錄了，儲存後會清空這個品項的平分。</p>'}
                <div class="ld-sum"><p class="lg-muted">每人加總（含手動分配）</p><div class="ld-bdgs">${Object.keys(sum).map((id) => { const p = people.find((x) => x.id === id); return p ? `<span class="ld-bdg" style="--c:${color(id)}">${esc(p.name)}×${fmtQty(sum[id])}</span>` : ''; }).join('') || '<span class="lg-muted">無</span>'}</div></div>
                ${editErr ? `<p class="ld-msg bad">${esc(editErr)}</p>` : ''}
                <div class="ld-btns">${cf ? `<span class="ld-tg on">確定取消整個品項的平分？</span><button type="button" class="ld-tg sel" data-a="e-unsplit-ok" data-i="${it.id}">確定</button><button type="button" class="ld-tg" data-a="cf-no">返回</button>` : `<button type="button" class="lg-btn sm" data-a="e-save" data-i="${it.id}">儲存修改</button><button type="button" class="lg-btn sm ghost" data-a="e-back">返回</button><button type="button" class="ld-tg on" data-a="e-unsplit" data-i="${it.id}">取消平分</button>`}</div></div>`;
        }
        function renderMain() {
            const r = st.receipt, box = $('#ld-main');
            if (r) normalize();
            if (!r) { box.innerHTML = '<p class="lg-muted">還沒有收據。請先展開上方「匯入收據」。</p>'; return; }
            const cp = r.couponPercent > 0 ? `<label class="ld-chk"><input type="checkbox" data-a="coupon" ${st.coupon ? 'checked' : ''}> 套用收據上的 ${r.couponPercent}% 折扣</label>` : '';
            const q = items().reduce((a, i) => a + i.qty, 0);
            box.innerHTML = `<p class="lg-h">${esc(r.name)}<small>　${items().length} 項／${q} 件・價格為${taxLabel(r)}${r.total ? '・收據合計 ' + yen(r.total) : ''}</small></p>
                ${r.discounts && r.discounts.length ? `<p class="lg-muted">🏷️ 收據折扣／優惠：${esc(discText(r))}（僅供參考，不影響分帳金額）</p>` : ''}
                <div class="lg-seg sm">${[['before', '免稅前（含稅價）'], ['after', '免稅後（扣預計退稅）']].map(([k, l]) => `<button type="button" data-a="basis" data-v="${k}" class="${st.basis === k ? 'on' : ''}">${l}</button>`).join('')}</div>
                <p class="lg-muted">${st.basis === 'before' ? '依刷卡當下的價格記帳，預計退稅會一併記下，旅程結束後可在支出明細用「退稅分配」還給大家。' : '直接扣掉預計退稅後記帳，之後不需要再分配退稅。'}</p>
                ${cp}
                <p class="lg-muted">品項右邊的「★ 退稅／不退稅」和「8%／10%」可以點一下切換，用來修正 AI 看錯的地方。</p>
                <div class="lg-seg sm">${[['manual', '手動分配'], ['split', '選擇品項與成員']].map(([k, l]) => `<button type="button" data-a="amode" data-v="${k}" class="${amode === k ? 'on' : ''}">${l}</button>`).join('')}</div>
                ${amode === 'manual' ? `<p class="ld-sec">分配給誰</p>
                <div class="lg-chips">${people.map((p) => `<button type="button" data-a="actp" data-id="${esc(p.id)}" class="lg-chip ${p.id === st.active ? 'on' : ''}" style="--c:${color(p.id)}">${esc(p.name)} ${fmtQty(cnt(p.id))}</button>`).join('')}</div>` : `<p class="ld-sec">選擇成員</p>
                <p class="lg-muted">先選人，再勾選下方想平分的品項，按「平分」一次套用。手動分配過的品項會鎖住，要先取消手動分配。</p>
                <div class="lg-chips">${people.map((p) => `<button type="button" data-a="bulkp" data-id="${esc(p.id)}" class="lg-chip ${bulkSel.has(p.id) ? 'on' : ''}" style="--c:${color(p.id)}">${esc(p.name)}</button>`).join('')}<button type="button" class="lg-chip ghost" data-a="bulkall">全選</button>${bulkSel.size ? '<button type="button" class="lg-chip ghost" data-a="bulkclr">清除</button>' : ''}</div>`}
                <div class="ld-btns">${amode === 'manual' ? '<button type="button" class="lg-btn sm ghost" data-a="takeall">拿走剩餘</button><button type="button" class="lg-btn sm ghost" data-a="clearp">清除此人</button>' : ''}<button type="button" class="lg-btn sm ghost danger" data-a="resetall">清除全部</button><button type="button" class="lg-btn sm ghost" data-a="items">${itemsShut ? '展開品項' : '全部收合'}</button></div>
                <div class="ld-items">${itemsShut ? `<p class="lg-muted">品項已收合（共 ${items().length} 項）。</p>` : items().map((it) => {
                    const mine = asg(it.id, st.active), rem = remain(it), lk = lockedIt(it), man = hasMan(it.id), sp = splTot(it.id) > EPS, picked = pickSel.has(it.id), open = splitIid === it.id;
                    const badges = people.map((p) => (asg(it.id, p.id) ? `<span class="ld-bdg" style="--c:${color(p.id)}">${esc(p.name)}×${fmtQty(asg(it.id, p.id))}</span>` : '')).join('');
                    const cfm = (k, label) => (confirmK && confirmK.k === k && confirmK.i === it.id ? `<span class="ld-tg on">確定${label}？</span><button type="button" class="ld-tg sel" data-a="${k}-ok" data-i="${it.id}">確定</button><button type="button" class="ld-tg" data-a="cf-no">返回</button>` : '');
                    let acts = '';
                    if (man) acts += cfm('unman', '取消手動分配') || `<button type="button" class="ld-tg on" data-a="unman" data-i="${it.id}">🔒 取消手動分配</button>`;
                    if (sp) acts += `<button type="button" class="ld-tg ${lk ? 'on' : ''}" data-a="edit" data-i="${it.id}">${lk ? '🔒 ' : ''}編輯已平分</button>`;
                    if (amode === 'split' && !lk && !man) acts += `<button type="button" class="ld-tg ${picked ? 'sel' : ''}" data-a="pickit" data-i="${it.id}" ${bulkSel.size < 2 ? 'disabled' : ''}>${picked ? '☑ 已勾選' : '☐ 勾選平分'}</button><button type="button" class="ld-tg ${open ? 'sel' : ''}" data-a="split" data-i="${it.id}">自選人平分</button>`;
                    const potUi = (picked || open) && !lk && !man && it.qty > 1 ? `<div class="ld-pot">平分件數 <button type="button" data-a="potm" data-i="${it.id}" aria-label="減少">−</button><b>${fmtQty(potOf(it))}</b><button type="button" data-a="potp" data-i="${it.id}" aria-label="增加">＋</button>／剩 ${fmtQty(rem)}</div>` : '';
                    return `<div class="ld-item ${mine ? 'sel' : ''}"><div class="ld-i"><b>${esc(it.jp)}</b>${it.zh && it.zh !== it.jp ? `<small>${esc(it.zh)}</small>` : ''}
                        <small class="ld-meta">${yen(it.unit)} × ${it.qty}<button type="button" class="ld-tg ${it.star ? 'on' : ''}" data-a="star" data-i="${it.id}">${it.star ? '★ 退稅' : '不退稅'}</button><button type="button" class="ld-tg" data-a="rate" data-i="${it.id}">${it.rate}%</button>${edited(it)}${it.qty > 1 || rem !== it.qty ? `剩 ${fmtQty(rem)}` : ''}</small>
                        ${acts ? `<div class="ld-acts">${acts}</div>` : ''}${badges ? `<span class="ld-bdgs">${badges}</span>` : ''}${picked ? potUi : ''}</div>
                        ${amode === 'manual' ? `<div class="ld-step"><button type="button" data-a="dec" data-i="${it.id}" ${lk || !(manOf(it.id)[st.active]) ? 'disabled' : ''} aria-label="減少">−</button><span>${lk ? '–' : fmtQty(mine)}</span><button type="button" data-a="inc" data-i="${it.id}" ${lk || rem <= 0 ? 'disabled' : ''} aria-label="增加">＋</button></div>` : ''}</div>${open && !lk && !man ? `<div class="ld-split"><p class="lg-muted">選擇要平分「${esc(it.zh || it.jp)}」的人：</p>
                        <div class="lg-chips">${people.map((p) => `<button type="button" data-a="splitp" data-id="${esc(p.id)}" class="lg-chip ${splitSel.has(p.id) ? 'on' : ''}" style="--c:${color(p.id)}">${esc(p.name)}</button>`).join('')}</div>${potUi}
                        <div class="ld-btns"><button type="button" class="lg-btn sm" data-a="splitgo" data-i="${it.id}">平分（${splitSel.size} 人）</button><button type="button" class="lg-btn sm ghost" data-a="splitall">全選</button><button type="button" class="lg-btn sm ghost" data-a="splitx">取消</button></div></div>` : ''}${editIid === it.id ? editPanel(it) : ''}`;
                }).join('')}</div>
                ${amode === 'split' && pickSel.size ? `<div class="ld-bar"><span class="lg-muted">已勾選 ${pickSel.size} 個品項，${bulkSel.size} 人</span><button type="button" class="lg-btn sm" data-a="sp-apply" ${bulkSel.size < 2 ? 'disabled' : ''}>平分 ${bulkSel.size} 人</button></div>` : ''}`;
        }
        function renderRes() {
            const box = $('#ld-res'), btn = $('#ld-apply');
            if (!st.receipt) { box.innerHTML = ''; btn.disabled = true; btn.textContent = '套用到記帳'; return; }
            const S = cfg(), r = st.receipt;
            const RW = rows(), anyOpen = RW.some((x) => !shut[x.p.id]);
            let html = `<div class="ld-rhead"><p class="lg-h">每人結果</p>${RW.length ? `<button type="button" class="lg-btn sm ghost" data-a="rall">${anyOpen ? '全部收合' : '全部展開'}</button>` : ''}</div>`, sum = 0, any = false;
            RW.forEach(({ p, lines, c, adj, amount }) => {
                any = true; sum += amount;
                const open = !shut[p.id];
                html += `<div class="ld-rp"><button type="button" class="ld-rh" data-a="rexp" data-id="${esc(p.id)}"><span style="color:${color(p.id)};font-weight:800">${esc(p.name)}<i>${open ? '▲' : '▼'}</i><small>${fmtQty(lines.reduce((a, l) => a + l.n, 0))} 件${S.basis === 'before' && c.refund > 0 ? `・預計退稅 ${yen(c.refund)}` : ''}</small></span><b>${yen(amount)}</b></button>` + (!open && st.notes[p.id] ? `<p class="ld-pnote">📝 ${esc(st.notes[p.id])}</p>` : '') +
                    (open ? `<ul class="ld-rl">${lines.map((l) => `<li><span>${esc(l.item.zh || l.item.jp)} × ${fmtQty(l.n)}${l.item.star ? '' : '（不退稅）'}</span><span>${yen(l.item.unit * l.n * S.disc)}</span></li>`).join('')}</ul>
                        <div class="ld-rb"><div><span>品項小計（${S.disc < 1 ? '折後、' : ''}未稅）</span><span>${yen(c.base)}</span></div><div><span>消費稅</span><span>${yen(c.tax)}</span></div>
                        ${S.basis === 'after' ? `<div class="neg"><span>預計退稅</span><span>−${yen(c.refund)}</span></div>` : ''}${adj ? `<div class="note"><span>進位調整（對齊收據合計）</span><span>${adj > 0 ? '+' : '−'}${yen(Math.abs(adj))}</span></div>` : ''}<div><b>應付（${S.basis === 'after' ? '免稅後' : '免稅前'}）</b><b>${yen(amount)}</b></div>
                        ${S.basis === 'before' && c.refund > 0 ? `<div class="note"><span>出境後預計可退（不含於上方）</span><span>${yen(c.refund)}</span></div>` : ''}</div>
                        <input class="lg-in ld-pn" data-pn="${esc(p.id)}" maxlength="60" placeholder="${esc(p.name)} 的備註（選填）" value="${esc(st.notes[p.id] || '')}">` : '') + '</div>';
            });
            if (!any) html += '<p class="lg-muted">尚未分配任何品項。</p>';
            checkReceipt(r, st.coupon).forEach((x) => { html += `<p class="ld-note warn">⚠️ ${esc(x)}</p>`; });
            const left = items().map((item) => ({ item, n: remain(item) })).filter((l) => l.n > 0);
            if (left.length) {
                const c = calcPerson(left, S);
                html += `<p class="ld-note warn">還有 ${fmtQty(left.reduce((a, l) => a + l.n, 0))} 件（${yen(c.amount)}）沒人認領，不會計入這筆記帳。</p>`;
            } else if (RW.aligned) {
                html += `<p class="ld-note">已對齊收據合計 ${yen(r.total)}（每人金額最多調整 ¥1）。</p>`;
            } else if (any && r.total > 0 && (st.coupon || !(r.couponPercent > 0))) {
                const full = calcPerson(items().map((item) => ({ item, n: item.qty })), { ...S, basis: 'before' }), diff = full.gross - r.total;
                html += `<p class="ld-note ${Math.abs(diff) > 5 ? 'warn' : ''}">對帳：品項加總 ${yen(full.gross)}，收據 ${yen(r.total)}（差 ${diff} 円${Math.abs(diff) <= 5 ? '，逐筆進位造成' : '，請確認品項、數量、稅率與稅別'}）。</p>`;
            }
            box.innerHTML = html;
            btn.disabled = !any;
            btn.textContent = any ? `套用到記帳（共 ${yen(sum)}）` : '套用到記帳';
        }
        const renderAll = () => { renderMain(); renderRes(); keep(st); };

        // 把解析結果填進草稿（不覆蓋已有的名稱與日期）
        function fillDraft(d, p) {
            d.receipt = p.receipt; d.assign = p.assign || {};
            if (p.assign) { d.basis = p.basis; d.coupon = p.coupon; } else d.coupon = true;
            if (!d.name) d.name = p.receipt.name;
            if (!d.date && p.receipt.date) d.date = p.receipt.date;
        }
        // 一張收據一份草稿：目前這份還沒有收據時，第一張放進來；其餘（或這份已有收據時的全部）另存為新的待處理草稿，不會蓋掉現有內容
        function doImport(text, from) {
            const j = extractJSON(text).value;
            let list, errs = [];
            if (j && Array.isArray(j.receipts)) {
                const m = parseReceipts(text);
                if (m.error) { say(`匯入失敗${from ? '（' + from + '）' : ''}：${m.error}`, true); return; }
                list = m.receipts.map((receipt) => ({ receipt, assign: null, matched: [], missing: [] })); errs = m.errs;
            } else {
                const p = parseImport(text, people);
                if (p.error) { say(`匯入失敗${from ? '（' + from + '）' : ''}：${p.error}`, true); return; }
                list = [p];
            }
            const fresh = [], lines = [];
            let warnAny = false;
            list.forEach((p) => {
                const intoCur = !st.receipt;
                const d = intoCur ? st : blank();
                if (!intoCur) d.id = 'd' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5);
                fillDraft(d, p);
                if (!intoCur) { keep(d); fresh.push(d); }
                const warns = checkReceipt(p.receipt, d.coupon);
                if (warns.length) warnAny = true;
                lines.push(`${intoCur ? '放進目前這份' : '另存為新的待處理草稿'}：「${p.receipt.name}」，共 ${p.receipt.items.length} 項。`
                    + (p.assign ? (p.matched.length ? `\n  已依名字帶入分配：${p.matched.join('、')}` : '\n  檔案裡的朋友名字都和團員名單對不上，分配沒有帶入。') : '')
                    + (p.missing.length ? `\n  找不到對應團員，這些人的分配沒帶入：${p.missing.join('、')}（請先在團員名單用相同名字新增，再重新匯入）` : '')
                    + (warns.length ? '\n  ⚠️ 收據可能不完整：' + warns.join('；') : ''));
            });
            $('#ld-name').value = st.name; $('#ld-date').value = st.date;
            renderAll();
            const miss = list.some((p) => p.missing.length);
            say([...lines, errs.length ? `有 ${errs.length} 張無法匯入：${errs.join('；')}` : '',
                fresh.length ? `新草稿已存好，不會動到目前這份。關閉後到記帳頁「待處理」按「繼續」處理（共 ${fresh.length} 份）。` : '',
                warnAny ? '請確認照片是否完整、有無混入別張收據；仍可繼續。' : ''].filter(Boolean).join('\n'), miss || warnAny || errs.length > 0);
            $('#ld-imp').open = miss || warnAny || errs.length > 0 || fresh.length > 0;
            $('#ld-paste').value = '';
        }
        function copy(t) {
            try { if (navigator.clipboard && window.isSecureContext) return navigator.clipboard.writeText(t).then(() => true, () => false); } catch (e) { }
            try { const ta = document.createElement('textarea'); ta.value = t; ta.style.cssText = 'position:fixed;opacity:0'; document.body.appendChild(ta); ta.select(); const ok = document.execCommand('copy'); ta.remove(); return Promise.resolve(!!ok); } catch (e) { return Promise.resolve(false); }
        }
        el.addEventListener('click', async (ev) => {
            const b = ev.target.closest('[data-a]'); if (!b || b.disabled || b.tagName === 'INPUT') return;
            const a = b.dataset.a, iid = +b.dataset.i;
            if (!['unman', 'e-unsplit'].includes(a)) confirmK = null;
            if (a === 'close') close();
            else if (a === 'basis') { st.basis = b.dataset.v; renderAll(); }
            else if (a === 'star' || a === 'rate') {
                const it = items().find((x) => x.id === iid);
                if (it) { if (a === 'star') it.star = !it.star; else it.rate = it.rate === 8 ? 10 : 8; renderAll(); }
            }
            else if (a === 'items') { itemsShut = !itemsShut; renderMain(); }
            else if (a === 'rall') { const RW = rows(), anyOpen = RW.some((x) => !shut[x.p.id]); RW.forEach((x) => { shut[x.p.id] = anyOpen; }); renderRes(); }
            else if (a === 'rexp') { shut[b.dataset.id] = !shut[b.dataset.id]; renderRes(); }
            else if (a === 'amode') { amode = b.dataset.v; bulkSel.clear(); pickSel.clear(); splitIid = null; splitSel.clear(); editIid = null; draft = null; confirmK = null; renderMain(); say(amode === 'split' ? '已切到「選擇品項與成員」。' : '已切到手動分配。'); }
            else if (a === 'actp') { st.active = b.dataset.id; renderAll(); }
            else if (a === 'bulkp') { const id = b.dataset.id; bulkSel.has(id) ? bulkSel.delete(id) : bulkSel.add(id); if (!bulkSel.size) pickSel.clear(); renderMain(); }
            else if (a === 'bulkall') { people.forEach((p) => bulkSel.add(p.id)); renderMain(); }
            else if (a === 'bulkclr') { bulkSel.clear(); pickSel.clear(); renderMain(); }
            else if (a === 'pickit') { pickSel.has(iid) ? pickSel.delete(iid) : pickSel.add(iid); renderMain(); }
            else if (a === 'potp' || a === 'potm') { const it = items().find((x) => x.id === iid); if (it) { const r = remain(it), v = potOf(it) + (a === 'potp' ? 1 : -1); pot[iid] = Math.max(Math.min(1, r), Math.min(v, r)); renderMain(); } }
            else if (a === 'sp-apply') {
                const ids = people.filter((p) => bulkSel.has(p.id)).map((p) => p.id); let n = 0;
                if (ids.length < 2) return say('請至少選 2 個人來平分。', true);
                items().forEach((it) => { if (pickSel.has(it.id) && remain(it) > 0 && !hasMan(it.id)) { addBatch(it.id, ids, potOf(it)); n++; } });
                pickSel.clear(); renderAll(); say(`已把 ${n} 個品項平分給 ${ids.length} 人（每次平分是獨立一筆，可在「編輯已平分」逐筆修改）。`);
            }
            else if (a === 'split') { splitSel.clear(); if (splitIid === iid) splitIid = null; else { splitIid = iid; bulkSel.clear(); pickSel.clear(); editIid = null; draft = null; } renderMain(); }
            else if (a === 'splitp') { const id = b.dataset.id; splitSel.has(id) ? splitSel.delete(id) : splitSel.add(id); renderMain(); }
            else if (a === 'splitall') { people.forEach((p) => splitSel.add(p.id)); renderMain(); }
            else if (a === 'splitx') { splitIid = null; splitSel.clear(); renderMain(); }
            else if (a === 'splitgo') {
                const it = items().find((x) => x.id === iid), ids = people.filter((p) => splitSel.has(p.id)).map((p) => p.id);
                if (!it) return;
                if (ids.length < 2) return say('請至少選 2 個人來平分。', true);
                addBatch(iid, ids, potOf(it)); splitIid = null; splitSel.clear(); renderAll(); say(`已平分「${it.zh || it.jp}」給 ${ids.length} 人。`);
            }
            else if (a === 'cf-no') { confirmK = null; renderMain(); }
            else if (a === 'unman') { confirmK = { k: 'unman', i: iid }; renderMain(); }
            else if (a === 'unman-ok') { delete st.man[iid]; recompute(iid); confirmK = null; renderAll(); say('已取消手動分配，可以改用平分。'); }
            else if (a === 'edit') { editIid = iid; editErr = ''; splitIid = null; splitSel.clear(); bulkSel.clear(); pickSel.clear(); draft = splOf(iid).map((x) => ({ k: x.k, ids: [...x.ids] })); renderMain(); say('每次平分是獨立一筆，可分別改人員和件數。'); }
            else if (a === 'e-back') { editIid = null; draft = null; confirmK = null; editErr = ''; renderMain(); }
            else if (a === 'd-k') { const it = items().find((x) => x.id === editIid), ri = +b.dataset.r; if (it && draft[ri]) { draft[ri].k = Math.max(1, Math.min(draft[ri].k + +b.dataset.d, dMax(it, ri))); renderMain(); } }
            else if (a === 'd-m') { const bt = draft[+b.dataset.r], id = b.dataset.id; if (bt) { const j = bt.ids.indexOf(id); j >= 0 ? bt.ids.splice(j, 1) : bt.ids.push(id); bt.ids.sort((x, y) => people.findIndex((p) => p.id === x) - people.findIndex((p) => p.id === y)); renderMain(); } }
            else if (a === 'd-del') { draft.splice(+b.dataset.r, 1); renderMain(); }
            else if (a === 'e-save') {
                if (draft.some((x) => x.ids.length < 2)) { editErr = '每一筆至少要選 2 個人，或刪除該筆。'; return renderMain(); }
                if (draft.length) st.spl[iid] = draft.map((x) => ({ k: x.k, ids: [...x.ids] })); else delete st.spl[iid];
                recompute(iid); editIid = null; draft = null; editErr = ''; renderAll(); say('已更新平分。');
            }
            else if (a === 'e-unsplit') { confirmK = { k: 'e-unsplit', i: iid }; renderMain(); }
            else if (a === 'e-unsplit-ok') { delete st.spl[iid]; recompute(iid); editIid = null; draft = null; confirmK = null; renderAll(); say('已取消這個品項的平分，可以重新分配。'); }
            else if (a === 'inc' || a === 'dec') { setMan(iid, st.active, (manOf(iid)[st.active] || 0) + (a === 'inc' ? 1 : -1)); renderAll(); }
            else if (a === 'takeall') { items().forEach((it) => { const r = remain(it); if (r > 0) setMan(it.id, st.active, (manOf(it.id)[st.active] || 0) + r); }); renderAll(); }
            else if (a === 'clearp') { items().forEach((it) => { if (st.man[it.id]) { delete st.man[it.id][st.active]; if (!hasMan(it.id)) delete st.man[it.id]; } if (st.spl[it.id]) { st.spl[it.id] = st.spl[it.id].map((x) => ({ ...x, ids: x.ids.filter((p) => p !== st.active) })).filter((x) => x.ids.length); if (!st.spl[it.id].length) delete st.spl[it.id]; } recompute(it.id); }); renderAll(); }
            else if (a === 'resetall') { if (await ask('清除所有人的品項分配？')) { st.assign = {}; st.man = {}; st.spl = {}; renderAll(); } }
            else if (a === 'import') doImport($('#ld-paste').value);
            else if (a === 'apply') {
                const S = cfg(), parts = {}, rf = {}, members = [];
                const RW = rows();
                RW.forEach(({ p, c, amount }) => {
                    if (amount <= 0) return;
                    parts[p.id] = String(amount); members.push(p.id);
                    if (S.basis === 'before' && c.refund > 0) rf[p.id] = c.refund;
                });
                if (!members.length) return;
                const out = { id: st.id, name: st.name.trim() || st.receipt.name, date: st.date || st.receipt.date, payer: people.some((p) => p.id === st.payer) ? st.payer : '', members, parts, rf, note: buildNote(RW.filter((x) => x.amount > 0), cfg(), st.receipt, st.notes) };
                const o = curOpts;
                close();
                o.onApply(out);
            }
        });
        el.addEventListener('input', (ev) => {
            const t = ev.target;
            if (t.dataset && t.dataset.pn) { if (t.value.trim()) st.notes[t.dataset.pn] = t.value; else delete st.notes[t.dataset.pn]; keep(st); }
            else if (t.id === 'ld-name') { st.name = t.value; keep(st); }
            else if (t.id === 'ld-date') { st.date = t.value; keep(st); }
        });
        el.addEventListener('change', (ev) => {
            const t = ev.target;
            if (t.id === 'ld-payer') { st.payer = t.value; keep(st); }
            else if (t.id === 'ld-date') { st.date = t.value; keep(st); }
            else if (t.dataset && t.dataset.a === 'coupon') { st.coupon = t.checked; renderAll(); }
            else if (t.id === 'ld-file') {
                const f = t.files && t.files[0]; if (!f) return;
                const rd = new FileReader();
                rd.onload = () => doImport(String(rd.result), f.name);
                rd.onerror = () => say('讀取檔案失敗', true);
                rd.readAsText(f); t.value = '';
            }
        });
        wireAi(el, { prompt: () => buildPrompt(opts.cats, true), onText: doImport, say });
        $('#ld-imp').open = !st.receipt;
        renderAll();
    }
    function close() {
        const el = typeof document !== 'undefined' && document.getElementById('ld-root');
        if (!el) return;
        el.remove(); document.body.style.overflow = '';
        if (cur) keep(cur);
        const o = curOpts; cur = curOpts = null;
        if (o && o.onClose) o.onClose();
    }
    return { open, close, openPersonal, editFromRows, closePersonal, listPersonal, removePersonal, itemAmounts, packReceipts, findDupes, parseReceipts, list, remove, calcPerson, alignTotals, fmtQty, mergeShares, buildNote, parseReceipt, parseImport, buildPrompt, parseNum, checkReceipt };
});
