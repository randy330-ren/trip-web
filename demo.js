/* 範例旅程：記憶體假資料庫＋假登入＋東京 3 天 2 夜資料。只有網址帶 ?demo=1 時才會載入，不連 Firebase、不寫任何真實資料。 */
(function (g) {
    'use strict';
    g.DEMO_ON = true;

    // 範例中的本機儲存只放記憶體（保留目前的風格），避免汙染真實設定
    try {
        let style = null; try { style = g.localStorage.getItem('lgStyle'); } catch (e) { }
        const m = new Map(); if (style) m.set('lgStyle', style);
        Object.defineProperty(g, 'localStorage', { configurable: true, value: {
            getItem: (k) => (m.has(String(k)) ? m.get(String(k)) : null), setItem: (k, v) => { m.set(String(k), String(v)); },
            removeItem: (k) => { m.delete(String(k)); }, clear: () => m.clear(), key: (i) => [...m.keys()][i] || null, get length() { return m.size; }
        } });
    } catch (e) { }

    // ---------- 記憶體版 Realtime Database ----------
    const ROOT = {};
    const SV = { '.sv': 'timestamp' };
    const segs = (p) => String(p || '').split('/').filter(Boolean);
    const clone = (v) => (v === undefined ? v : JSON.parse(JSON.stringify(v)));
    const norm = (v) => {
        if (v === undefined || v === null) return undefined;
        if (v && v['.sv'] === 'timestamp') return Date.now();
        if (Array.isArray(v)) v = Object.assign({}, v);
        if (typeof v === 'object') {
            const o = {};
            Object.keys(v).forEach((k) => { const x = norm(v[k]); if (x !== undefined) o[k] = x; });
            return Object.keys(o).length ? o : undefined;
        }
        return v;
    };
    const arrayify = (v) => {
        if (!v || typeof v !== 'object') return v;
        const ks = Object.keys(v), o = {};
        ks.forEach((k) => { o[k] = arrayify(v[k]); });
        return ks.length && ks.every((k, i) => String(i) === k) ? ks.map((k) => o[k]) : o;
    };
    const cmpKey = (a, b) => { const na = /^\d+$/.test(a), nb = /^\d+$/.test(b); return na && nb ? a - b : na ? -1 : nb ? 1 : a < b ? -1 : a > b ? 1 : 0; };
    const getAt = (s) => { let n = ROOT; for (const k of s) { if (!n || typeof n !== 'object' || !(k in n)) return undefined; n = n[k]; } return n; };
    function setAt(s, v) {
        v = norm(v);
        if (!s.length) { Object.keys(ROOT).forEach((k) => delete ROOT[k]); if (v) Object.assign(ROOT, v); return; }
        const chain = [ROOT]; let n = ROOT;
        for (let i = 0; i < s.length - 1; i++) {
            if (!n[s[i]] || typeof n[s[i]] !== 'object') { if (v === undefined) return; n[s[i]] = {}; }
            n = n[s[i]]; chain.push(n);
        }
        if (v === undefined) delete n[s[s.length - 1]]; else n[s[s.length - 1]] = v;
        for (let i = chain.length - 1; i > 0; i--) if (!Object.keys(chain[i]).length) delete chain[i - 1][s[i - 1]];
    }

    const listeners = new Set();
    let pending = null;
    const overlap = (a, b) => { const n = Math.min(a.length, b.length); for (let i = 0; i < n; i++) if (a[i] !== b[i]) return false; return true; };
    function touch(s) {
        const hit = [...listeners].filter((l) => overlap(l.s, s));
        if (!hit.length) return;
        if (!pending) { pending = new Set(); Promise.resolve().then(() => { const p = pending; pending = null; p.forEach((l) => listeners.has(l) && l.fire()); }); }
        hit.forEach((l) => pending.add(l));
    }

    function snap(s, q) {
        const raw = s.join('/') === '.info/connected' ? true : getAt(s);
        let val = raw === undefined ? null : clone(raw);
        if (val && typeof val === 'object' && q && q.limit) {
            const ks = Object.keys(val).sort(cmpKey), pick = q.last ? ks.slice(-q.limit) : ks.slice(0, q.limit), o = {};
            pick.forEach((k) => { o[k] = val[k]; });
            val = o;
        }
        const mk = (v, key) => ({
            key, val: () => arrayify(clone(v === undefined ? null : v)), exists: () => v !== undefined && v !== null,
            child: (p) => { let x = v; for (const k of segs(p)) x = x && typeof x === 'object' ? x[k] : undefined; return mk(x, segs(p).pop() || key); },
            hasChild: (p) => { let x = v; for (const k of segs(p)) x = x && typeof x === 'object' ? x[k] : undefined; return x !== undefined; },
            numChildren: () => (v && typeof v === 'object' ? Object.keys(v).length : 0),
            forEach: (cb) => { if (!v || typeof v !== 'object') return false; for (const k of Object.keys(v).sort(cmpKey)) if (cb(mk(v[k], k)) === true) return true; return false; }
        });
        return mk(val === null ? undefined : val, s[s.length - 1] || null);
    }

    const ok = () => Promise.resolve();
    const PUSH = '-0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ_abcdefghijklmnopqrstuvwxyz';
    let lastT = 0, seq = 0;
    const timeKey = (t) => { let a = ''; for (let i = 0; i < 8; i++) { a = PUSH[t % 64] + a; t = Math.floor(t / 64); } return a; };
    const pushId = () => {
        const t = Date.now(); if (t === lastT) seq++; else { lastT = t; seq = 0; }
        return timeKey(t) + String(seq).padStart(4, '0') + Array.from({ length: 8 }, () => PUSH[Math.floor(Math.random() * 64)]).join('');
    };

    function mkRef(s, q) {
        const r = {
            key: s[s.length - 1] || null,
            child: (p) => mkRef(s.concat(segs(p))),
            get parent() { return s.length ? mkRef(s.slice(0, -1)) : null; },
            get root() { return mkRef([]); },
            toString: () => 'demo://' + s.join('/'),
            on(ev, cb) {
                const l = { s, cb, fire() { try { cb(snap(s, q)); } catch (e) { console.error(e); } } };
                listeners.add(l);
                setTimeout(() => listeners.has(l) && l.fire(), 0);
                return cb;
            },
            off(ev, cb) { [...listeners].forEach((l) => { if (l.s.join('/') === s.join('/') && (!cb || l.cb === cb)) listeners.delete(l); }); },
            once() { return Promise.resolve(snap(s, q)); },
            set(v) { setAt(s, v); touch(s); return ok(); },
            update(o) { Object.keys(o || {}).forEach((k) => { const p = s.concat(segs(k)); setAt(p, o[k]); touch(p); }); return ok(); },
            remove() { setAt(s, null); touch(s); return ok(); },
            push(v) {
                const k = pushId(), c = mkRef(s.concat(k)), p = v === undefined ? ok() : c.set(v);
                return Object.assign(Object.create(c), { then: (a, b) => p.then(a, b), catch: (b) => p.catch(b) });
            },
            onDisconnect: () => ({ set: ok, update: ok, remove: ok, cancel: ok }),
            orderByKey: () => mkRef(s, Object.assign({}, q)),
            orderByChild: () => mkRef(s, Object.assign({}, q)),
            limitToLast: (n) => mkRef(s, Object.assign({}, q, { limit: n, last: true })),
            limitToFirst: (n) => mkRef(s, Object.assign({}, q, { limit: n, last: false }))
        };
        return r;
    }
    const fakeDb = { ref: (p) => mkRef(segs(p)) };

    // ---------- 假登入：永遠是已登入的「體驗者」 ----------
    const UID = 'demo-user';
    const user = {
        uid: UID, displayName: '體驗者', email: 'demo@member.local', providerData: [],
        updateProfile(p) { Object.assign(user, p); return ok(); }, getIdToken: () => Promise.resolve('demo')
    };
    const noAuth = () => Promise.reject({ code: 'x/demo', message: '範例模式無法使用' });
    const fakeAuth = {
        currentUser: user,
        onAuthStateChanged(cb) { setTimeout(() => cb(user), 0); return () => { }; },
        getRedirectResult: () => Promise.resolve({ user: null }),
        signOut() { g.location.href = g.location.pathname; return ok(); },
        signInWithEmailAndPassword: noAuth, createUserWithEmailAndPassword: noAuth, signInWithPopup: noAuth, signInWithRedirect: noAuth
    };
    g.DEMO = {
        UID,
        firebase: {
            apps: [{}], initializeApp: () => { },
            database: Object.assign(() => fakeDb, { ServerValue: { TIMESTAMP: SV } }),
            auth: Object.assign(() => fakeAuth, { GoogleAuthProvider: function () { }, EmailAuthProvider: { credential: () => ({}) } })
        }
    };

    // ---------- 東京 3 天 2 夜（日期從 7 天後開始，天氣預報才抓得到） ----------
    const now = new Date();
    let s0 = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 7);
    if (s0.getMonth() === 11 && s0.getDate() > 29) s0 = new Date(s0.getFullYear() + 1, 0, 3);
    const D = [0, 1, 2].map((i) => new Date(s0.getFullYear(), s0.getMonth(), s0.getDate() + i));
    const p2 = (n) => String(n).padStart(2, '0'), md = (d) => p2(d.getMonth() + 1) + '.' + p2(d.getDate());
    const PL = {
        '羽田機場': [35.5494, 139.7798], '淺草寺': [35.7148, 139.7967], '東京晴空塔': [35.7101, 139.8107], '新宿範例飯店': [35.6896, 139.7006],
        '明治神宮': [35.6764, 139.6993], '竹下通': [35.6702, 139.7027], '澀谷十字路口': [35.6595, 139.7005], 'SHIBUYA SKY': [35.6584, 139.7022],
        '築地場外市場': [35.6655, 139.7707], '銀座': [35.6717, 139.7649],
        '淺草・雷門天丼': [35.7118, 139.7965], '新宿・思出橫丁燒鳥': [35.6931, 139.6996], '原宿・可麗餅攤': [35.6703, 139.7058],
        '澀谷・味噌拉麵範例亭': [35.6612, 139.6985], '築地場外・玉子燒攤': [35.6663, 139.7703], '銀座・洋食範例屋': [35.6721, 139.7637]
    };
    const gkey = (n) => String(n).trim().slice(0, 100).replace(/[.$#\[\]\/%]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase());
    const T = '自行解決';
    const days = [
        { tag: '抵達・淺草', title: '抵達東京、淺草與晴空塔', meals: [T, '淺草・雷門天丼', '新宿・思出橫丁燒鳥'], steps: ['09:30 抵達羽田機場', '13:00 淺草寺・雷門', '17:00 東京晴空塔'] },
        { tag: '原宿・澀谷', title: '明治神宮、原宿與澀谷夜景', meals: [T, '原宿・可麗餅攤', '澀谷・味噌拉麵範例亭'], steps: ['09:00 明治神宮', '11:00 竹下通', '16:00 SHIBUYA SKY'] },
        { tag: '築地・銀座', title: '築地早餐、銀座散步後返家', meals: ['築地場外・玉子燒攤', '銀座・洋食範例屋', T], steps: ['09:00 築地場外市場', '11:00 銀座散步', '15:30 羽田機場'] }
    ].map((d, i) => Object.assign(d, { month: D[i].getMonth() + 1, day: D[i].getDate(), foodLabel: '今日美食', wx: 'x' }));
    g.DEMO.trip = {
        pageTitle: '東京三日遊（範例）', title: '東京・三日小旅行', subtitle: `東京 ｜ ${s0.getFullYear()}.${md(D[0])} - ${md(D[2])}`, eyebrow: `${s0.getFullYear()} JAPAN / TOKYO`,
        shortName: '東京範例', year: s0.getFullYear(), splash: { from: 'TPE', to: 'HND', eyebrow: `${s0.getFullYear()} JAPAN / TOKYO`, title: '東京三日遊' },
        map: { center: [35.68, 139.76], zoom: 11, farKm: 60, region: '東京' }, weather: { places: { x: ['東京', 35.6812, 139.7671] } },
        notes: ['西瓜卡（Suica）可以直接加進手機錢包，搭電車與便利商店都能用。', '週末景點人多，建議早點出門。'], days
    };

    const stepsOf = {
        d1: [
            { time: '09:30', title: '抵達羽田機場', type: 'station', place: '羽田機場', note: '入境後領行李，順便買西瓜卡。' },
            { time: '11:30', title: '午餐：淺草・雷門天丼', type: 'lunch', link: { t: 'meal', k: 'd1_lunch', n: '淺草・雷門天丼' } },
            { time: '13:00', title: '淺草寺・雷門', type: 'spot', place: '淺草寺', note: '仲見世通可以邊走邊吃。' },
            { time: '15:30', title: '入住：新宿範例飯店', type: 'stay', link: { t: 'stay', id: 'stay1' } },
            { time: '17:00', title: '東京晴空塔', type: 'spot', place: '東京晴空塔', note: '日落前後上去，可以同時看日景與夜景。' },
            { time: '19:00', title: '晚餐：新宿・思出橫丁燒鳥', type: 'dinner', link: { t: 'meal', k: 'd1_dinner', n: '新宿・思出橫丁燒鳥' } }
        ],
        d2: [
            { time: '09:00', title: '明治神宮', type: 'spot', place: '明治神宮', note: '早上人少，參道很安靜。' },
            { time: '11:00', title: '竹下通', type: 'spot', place: '竹下通' },
            { time: '12:30', title: '午餐：原宿・可麗餅攤', type: 'lunch', link: { t: 'meal', k: 'd2_lunch', n: '原宿・可麗餅攤' } },
            { time: '14:30', title: '澀谷十字路口', type: 'spot', place: '澀谷十字路口' },
            { time: '16:00', title: 'SHIBUYA SKY', type: 'spot', place: 'SHIBUYA SKY', note: '建議事先預約日落時段。' },
            { time: '19:00', title: '晚餐：澀谷・味噌拉麵範例亭', type: 'dinner', link: { t: 'meal', k: 'd2_dinner', n: '澀谷・味噌拉麵範例亭' } }
        ],
        d3: [
            { time: '07:30', title: '早餐：築地場外・玉子燒攤', type: 'breakfast', link: { t: 'meal', k: 'd3_breakfast', n: '築地場外・玉子燒攤' } },
            { time: '09:00', title: '築地場外市場', type: 'spot', place: '築地場外市場' },
            { time: '11:00', title: '銀座散步', type: 'spot', place: '銀座' },
            { time: '12:30', title: '午餐：銀座・洋食範例屋', type: 'lunch', link: { t: 'meal', k: 'd3_lunch', n: '銀座・洋食範例屋' } },
            { time: '15:30', title: '前往羽田機場', type: 'station', place: '羽田機場', note: '預留 2 小時辦理登機。' }
        ]
    };
    const route = {};
    Object.keys(stepsOf).forEach((d) => { route[d] = {}; stepsOf[d].forEach((st, i) => { route[d]['s' + (i + 1)] = Object.assign({ place: '', placeUrl: '', note: '', order: i }, st); }); });
    const photo = (f, caption, author, uid) => ({ url: 'demo/' + f + '.svg', thumb: 'demo/' + f + '.svg', caption, author, uid });
    const now0 = Date.now();
    const geo = {};
    Object.keys(PL).forEach((n) => { geo[gkey(n)] = { lat: PL[n][0], lng: PL[n][1], src: 'pin', ts: now0 }; });
    const texts = {};
    days.forEach((d, i) => d.meals.forEach((m, j) => { if (m === T) texts['d' + (i + 1) + '_' + ['breakfast', 'lunch', 'dinner'][j] + '__0'] = '@text'; }));
    const seed = {
        members: { [UID]: { name: '體驗者' }, 'demo-u1': { name: '小明' }, 'demo-u2': { name: '小美' } },
        admins: { [UID]: 'demo' },
        presence: { 'demo-u1': { name: '小明', role: 'member', state: 'online', ts: now0 }, 'demo-u2': { name: '小美', role: 'member', state: 'away', ts: now0 - 3e5 } },
        route_steps: route, geo, meal_links: texts, settings: { legacyTypeFixed: true, routeMigrated: true },
        map_spots: { stay1: { day: 'Day 1-2', title: '新宿範例飯店', desc: '離新宿站步行 5 分鐘', query: '新宿範例飯店', customUrl: '', type: 'lodging', address: '東京都新宿區（範例地址）', checkIn: '15:00-22:00', checkOut: '～11:00', phone: '' } },
        day_photos: {
            d1: { p1: photo('ph-asakusa', '雷門大燈籠', '小明', 'demo-u1'), p2: photo('ph-skytree', '晴空塔夕陽', '小美', 'demo-u2') },
            d2: { p1: photo('ph-meiji', '明治神宮鳥居', '小美', 'demo-u2'), p2: photo('ph-shibuya', '澀谷夜景', '小明', 'demo-u1') },
            d3: { p1: photo('ph-tsukiji', '現烤玉子燒', '小明', 'demo-u1'), p2: photo('ph-ginza', '銀座街景', '小美', 'demo-u2') }
        },
        todos: { t1: { text: '買西瓜卡並儲值', author: '小明', uid: 'demo-u1' }, t2: { text: '預約 SHIBUYA SKY 日落時段', author: '小美', uid: 'demo-u2' }, t3: { text: '換好日幣現金', author: '小明', uid: 'demo-u1' } },
        buys: { b1: { text: '藥妝店：眼藥水、面膜', author: '小美', uid: 'demo-u2' }, b2: { text: '東京香蕉（送同事）', author: '小明', uid: 'demo-u1' } },
        trip_notes: { n1: { text: '行李只帶一個登機箱，回程才有空間買東西。' } }
    };
    // ---------- 記帳（日圓為主，固定匯率 1 JPY = 0.215 TWD；分攤已用記帳模組算好）----------
    const LG = {"x01":{"title":"西瓜卡儲值","amount":6000,"cur":"JPY","dec":0,"rate":"0.215","rateRef":"table:JPY@1","base":"TWD","baseAmt":1290,"d":0,"pay":"card","payer":"p2","mode":"equal","unit":null,"parts":null,"rf":null,"shares":{"p1":{"o":2000,"b":430},"p2":{"o":2000,"b":430},"p3":{"o":2000,"b":430}},"seed":0,"cat":"交通","note":""},"x02":{"title":"淺草・雷門天丼 ×3","amount":5400,"cur":"JPY","dec":0,"rate":"0.215","rateRef":"table:JPY@1","base":"TWD","baseAmt":1161,"d":0,"pay":"cash","payer":"p1","mode":"equal","unit":null,"parts":null,"rf":null,"shares":{"p1":{"o":1800,"b":387},"p2":{"o":1800,"b":387},"p3":{"o":1800,"b":387}},"seed":1,"cat":"餐飲","note":""},"x03":{"title":"晴空塔門票","amount":6300,"cur":"JPY","dec":0,"rate":"0.215","rateRef":"table:JPY@1","base":"TWD","baseAmt":1355,"d":0,"pay":"card","payer":"p3","mode":"equal","unit":null,"parts":null,"rf":null,"shares":{"p1":{"o":2100,"b":452},"p2":{"o":2100,"b":451},"p3":{"o":2100,"b":452}},"seed":2,"cat":"門票","note":""},"x04":{"title":"新宿・思出橫丁燒鳥","amount":7800,"cur":"JPY","dec":0,"rate":"0.215","rateRef":"table:JPY@1","base":"TWD","baseAmt":1677,"d":0,"pay":"card","payer":"p2","mode":"equal","unit":null,"parts":null,"rf":null,"shares":{"p1":{"o":2600,"b":559},"p2":{"o":2600,"b":559},"p3":{"o":2600,"b":559}},"seed":3,"cat":"餐飲","note":""},"x05":{"title":"飯店住宿 2 晚","amount":36000,"cur":"JPY","dec":0,"rate":"0.215","rateRef":"table:JPY@1","base":"TWD","baseAmt":7740,"d":0,"pay":"card","payer":"p1","mode":"equal","unit":null,"parts":null,"rf":null,"shares":{"p1":{"o":12000,"b":2580},"p2":{"o":12000,"b":2580},"p3":{"o":12000,"b":2580}},"seed":4,"cat":"住宿","note":""},"x06":{"title":"SHIBUYA SKY 門票","amount":4000,"cur":"JPY","dec":0,"rate":"0.215","rateRef":"table:JPY@1","base":"TWD","baseAmt":860,"d":1,"pay":"card","payer":"p3","mode":"equal","unit":null,"parts":null,"rf":null,"shares":{"p1":{"o":2000,"b":430},"p3":{"o":2000,"b":430}},"seed":5,"cat":"門票","note":""},"x07":{"title":"原宿・可麗餅","amount":2400,"cur":"JPY","dec":0,"rate":"0.215","rateRef":"table:JPY@1","base":"TWD","baseAmt":516,"d":1,"pay":"cash","payer":"p2","mode":"equal","unit":null,"parts":null,"rf":null,"shares":{"p1":{"o":800,"b":172},"p2":{"o":800,"b":172},"p3":{"o":800,"b":172}},"seed":6,"cat":"餐飲","note":""},"x08":{"title":"澀谷拉麵晚餐","amount":4200,"cur":"JPY","dec":0,"rate":"0.215","rateRef":"table:JPY@1","base":"TWD","baseAmt":903,"d":1,"pay":"cash","payer":"p1","mode":"equal","unit":null,"parts":null,"rf":null,"shares":{"p1":{"o":1400,"b":301},"p2":{"o":1400,"b":301},"p3":{"o":1400,"b":301}},"seed":7,"cat":"餐飲","note":""},"x09":{"title":"築地早餐","amount":3600,"cur":"JPY","dec":0,"rate":"0.215","rateRef":"table:JPY@1","base":"TWD","baseAmt":774,"d":2,"pay":"cash","payer":"p3","mode":"equal","unit":null,"parts":null,"rf":null,"shares":{"p1":{"o":1200,"b":258},"p2":{"o":1200,"b":258},"p3":{"o":1200,"b":258}},"seed":8,"cat":"餐飲","note":""},"x10":{"title":"藥妝店採買","amount":8800,"cur":"JPY","dec":0,"rate":"0.215","rateRef":"table:JPY@1","base":"TWD","baseAmt":1892,"d":2,"pay":"card","payer":"p2","mode":"equal","unit":null,"parts":null,"rf":null,"shares":{"p2":{"o":4400,"b":946},"p3":{"o":4400,"b":946}},"seed":9,"cat":"購物","note":""},"x11":{"title":"機場接送預約","amount":1200,"cur":"TWD","dec":0,"rate":"1","rateRef":"base","base":"TWD","baseAmt":1200,"d":0,"pay":"card","payer":"p1","mode":"equal","unit":null,"parts":null,"rf":null,"shares":{"p1":{"o":400,"b":400},"p2":{"o":400,"b":400},"p3":{"o":400,"b":400}},"seed":10,"cat":"交通","note":""}};
    const ymd = (d) => d.getFullYear() + '-' + p2(d.getMonth() + 1) + '-' + p2(d.getDate());
    const pUid = { p1: UID, p2: 'demo-u1', p3: 'demo-u2' }, pName = { p1: '體驗者', p2: '小明', p3: '小美' };
    const expenses = {};
    Object.keys(LG).forEach((id, i, a) => {
        const e = Object.assign({}, LG[id]), di = e.d; delete e.d;
        if (e.rateRef.indexOf('table:') === 0) e.rateRef = 'table:' + e.cur + '@' + now0;
        expenses[id] = Object.assign(e, { date: ymd(D[di]), by: pUid[e.payer], byName: pName[e.payer], ts: now0 - (a.length - i) * 36e5, updBy: pUid[e.payer], updName: pName[e.payer], uts: now0 - (a.length - i) * 36e5 });
    });
    seed.ledger = {
        people: { p1: { name: pName.p1, active: true, ts: now0 - 1e7, uid: UID }, p2: { name: pName.p2, active: true, ts: now0 - 9e6 }, p3: { name: pName.p3, active: true, ts: now0 - 8e6 } },
        expenses, rates: { JPY: { rate: '0.215', dec: 0, src: 'manual', ts: now0, by: '管理員' } }, migr: { tails1: { n: 0, by: UID, ts: now0 } }
    };

    // ---------- 花絮 ----------
    const hlAt = (di, h, k) => timeKey(D[di].getTime() + h * 36e5) + 'dm' + String(k).padStart(10, '0');
    const HLP = [
        [0, 10, 'ph-asakusa', '雷門前人潮好多，先拍一張！', 'demo-u1', '小明', ['e1', 'e2'], ['這張構圖不錯', '燈籠超大']],
        [0, 18, 'ph-skytree', '晴空塔日落，這個時間上來剛剛好', 'demo-u2', '小美', ['e2', 'e5'], ['好美！']],
        [1, 9, 'ph-meiji', '早上的明治神宮好安靜', 'demo-u2', '小美', ['e1'], []],
        [1, 19, 'ph-shibuya', '澀谷夜景，十字路口人超多', 'demo-u1', '小明', ['e6', 'e3'], ['下次也要來']],
        [2, 8, 'ph-tsukiji', '現烤玉子燒，一口吃掉', UID, '體驗者', ['e1', 'e4'], ['看起來好好吃']],
        [2, 11, 'ph-ginza', '銀座街景，散步剛剛好', 'demo-u1', '小明', ['e1'], []]
    ];
    const emo = ['👍', '❤️', '😂', '😮', '🥹', '🔥'];
    seed.settings.hl_emojis = Object.fromEntries(emo.map((e, i) => ['e' + (i + 1), { e, o: i }]));
    seed.highlights = {}; seed.hl_react = {}; seed.hl_rts = {}; seed.hl_comments = {};
    const voters = [UID, 'demo-u1', 'demo-u2'], names = { [UID]: '體驗者', 'demo-u1': '小明', 'demo-u2': '小美' };
    HLP.forEach(([di, h, f, cap, uid, author, rx, cm], k) => {
        const day = 'd' + (di + 1), id = hlAt(di, h, k), t = D[di].getTime() + h * 36e5;
        (seed.highlights[day] = seed.highlights[day] || {})[id] = { url: 'demo/' + f + '.svg', thumb: 'demo/' + f + '.svg', caption: cap, author, uid };
        const who = voters.filter((v) => v !== uid);
        seed.hl_react[day] = seed.hl_react[day] || {}; seed.hl_rts[day] = seed.hl_rts[day] || {}; seed.hl_comments[day] = seed.hl_comments[day] || {};
        seed.hl_react[day][id] = {}; seed.hl_rts[day][id] = {};
        rx.forEach((e, i) => { const v = who[i % who.length]; seed.hl_react[day][id][v] = e; seed.hl_rts[day][id][v] = t + (i + 1) * 6e4; });
        if (cm.length) seed.hl_comments[day][id] = Object.fromEntries(cm.map((x, i) => { const v = who[i % who.length]; return [timeKey(t + (i + 2) * 6e4) + 'dm' + String(i).padStart(10, '0'), { uid: v, name: names[v], text: x, ts: t + (i + 2) * 6e4 }]; }));
    });
    setAt(['trips', 'demo'], seed);

    // 匯率參考資料也用固定值（1 TWD = 4.65 JPY），不連外部服務
    const realFetch = g.fetch.bind(g);
    g.fetch = (u, o) => {
        if (!/currency-api|er-api\.com/.test(String(u))) return realFetch(u, o);
        const body = /er-api/.test(String(u)) ? { time_last_update_unix: Math.floor(Date.now() / 1000), rates: { TWD: 1, JPY: 4.65, USD: 0.031, KRW: 43.3 } } : { date: ymd(now), twd: { jpy: 4.65, usd: 0.031, krw: 43.3 } };
        return Promise.resolve(new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } }));
    };

    // ---------- 畫面調整（等主程式載入完成後再套用） ----------
    const css = document.createElement('style');
    css.textContent = '#dr-admin,#drawer [onclick*="openTripPicker"],#drawer [onclick*="changeMemberName"],#drawer [onclick*="changeMemberPassword"],#drawer [onclick*="linkGoogle"],#drawer [onclick*="openPasswordModal"]{display:none!important}' +
        '#demo-bar{background:#fff3cd;color:#7a5b00;font-size:12px;font-weight:700;text-align:center;padding:6px 12px;display:flex;gap:10px;align-items:center;justify-content:center}' +
        '#demo-bar button{background:#3b4d43;color:#fff;border-radius:999px;padding:3px 12px;font-size:12px;font-weight:700}';
    document.head.appendChild(css);
    const exit = () => { g.location.href = g.location.pathname; };
    g.exitDemo = exit;
    g.addEventListener('load', () => {
        const wrap = document.getElementById('sticky-wrapper');
        if (wrap) wrap.insertAdjacentHTML('afterbegin', '<div id="demo-bar"><span>🧪 範例模式：操作不會儲存，重新整理會恢復原狀</span><button type="button" onclick="exitDemo()">離開範例</button></div>');
        const out = document.querySelector('#drawer .dr-out'); if (out) out.textContent = '離開範例';
        g.logoutMember = exit;
        // 範例不上傳到圖床：選好的照片只存在這次瀏覽的記憶體
        g.uploadToImgbb = async (file) => { const u = URL.createObjectURL(await g.resizeImage(file)); return { url: u, thumb: u, del: '' }; };
        // 第一次進範例自動開教學
        let tries = 0;
        const t = setInterval(() => {
            if (++tries > 40) return clearInterval(t);
            const adm = document.getElementById('dr-admin');
            if (typeof g.tourOpen !== 'function' || !adm || adm.classList.contains('hidden')) return;
            clearInterval(t);
            try { if (sessionStorage.getItem('demoTour')) return; sessionStorage.setItem('demoTour', '1'); } catch (e) { }
            g.tourOpen();
        }, 250);
    });
})(window);
