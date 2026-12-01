(function () {
    const DANGER = /刪除|清除|移除|捨棄|消失|失效/;
    const FAIL = /失敗|錯誤|無法|不正確|無效|不符|不能|已中止|請輸入|格式/;
    let queue = Promise.resolve(), css = false;

    function style() {
        if (css) return;
        css = true;
        const s = document.createElement('style');
        s.textContent = '#dlg-toasts{position:fixed;top:calc(env(safe-area-inset-top) + 12px);left:0;right:0;z-index:9600;display:flex;flex-direction:column;align-items:center;gap:8px;pointer-events:none}'
            + '.dlg-toast{max-width:min(92vw,24rem);padding:10px 16px;border-radius:14px;background:#2f3a34;color:#fff;font-size:13px;font-weight:700;line-height:1.5;box-shadow:0 6px 18px rgba(0,0,0,.28);pointer-events:auto;animation:dlgIn .2s ease-out;word-break:break-word}'
            + '.dlg-toast.ok{background:#2f7d4f}.dlg-toast.err{background:#b4382f}'
            + '@keyframes dlgIn{from{opacity:0;transform:translateY(-8px)}to{opacity:1;transform:none}}'
            + '.dlg-mask{position:fixed;inset:0;z-index:9500;display:flex;align-items:center;justify-content:center;padding:16px;background:rgba(0,0,0,.45)}'
            + '.dlg-box{width:100%;max-width:20rem;max-height:88vh;overflow-y:auto;background:#fff;border-radius:18px;padding:20px;box-shadow:0 12px 32px rgba(0,0,0,.3);animation:dlgIn .15s ease-out;color:#374151}'
            + '.dlg-msg{font-size:14px;line-height:1.65;white-space:pre-line;word-break:break-word;font-weight:600}'
            + '.dlg-in{display:block;width:100%;margin-top:12px;padding:9px 12px;border:1px solid #d1d5db;border-radius:10px;font-size:15px;color:#111827;background:#fff}'
            + '.dlg-acts{display:flex;flex-wrap:wrap;gap:8px;margin-top:16px}'
            + '.dlg-acts button{flex:1 1 40%;padding:10px 0;border-radius:12px;font-size:14px;font-weight:700}'
            + '.dlg-no{background:#f3f4f6;color:#4b5563}.dlg-yes{background:#3b4d43;color:#fff}.dlg-yes.danger{background:#dc2626}'
            + 'html[data-lg-style="hand"].on-hand .dlg-box{border:3px solid #3a3535;box-shadow:3px 4px 0 #3a3535;background:#fffaf0;color:#3a3535}'
            + 'html[data-lg-style="hand"].on-hand .dlg-acts button,html[data-lg-style="hand"].on-hand .dlg-in{border:2.5px solid #3a3535;box-shadow:2px 3px 0 #3a3535}'
            + 'html[data-lg-style="hand"].on-hand .dlg-no{background:#fff;color:#3a3535}html[data-lg-style="hand"].on-hand .dlg-yes{background:#a9d4ee;color:#3a3535}html[data-lg-style="hand"].on-hand .dlg-yes.danger{background:#f4a6a0}'
            + 'html[data-lg-style="hand"].on-hand .dlg-toast{border:2.5px solid #3a3535;box-shadow:2px 3px 0 #3a3535;background:#fff;color:#3a3535}html[data-lg-style="hand"].on-hand .dlg-toast.ok{background:#bfe6c8}html[data-lg-style="hand"].on-hand .dlg-toast.err{background:#f4a6a0}';
        document.head.appendChild(s);
    }

    // 以排隊方式顯示對話框，避免同時疊出多個
    function modal(msg, o) {
        style();
        const job = queue.then(() => new Promise((resolve) => {
            const mask = document.createElement('div');
            mask.className = 'dlg-mask';
            mask.setAttribute('role', 'dialog');
            const box = document.createElement('div');
            box.className = 'dlg-box';
            const p = document.createElement('div');
            p.className = 'dlg-msg';
            p.textContent = msg;
            box.appendChild(p);
            let input = null;
            if (o.input) {
                input = document.createElement('input');
                input.className = 'dlg-in';
                input.type = o.type || 'text';
                input.value = o.def || '';
                input.autocomplete = 'off';
                if (o.placeholder) input.placeholder = o.placeholder;
                box.appendChild(input);
            }
            const acts = document.createElement('div');
            acts.className = 'dlg-acts';
            const no = document.createElement('button');
            no.type = 'button';
            no.className = 'dlg-no';
            no.textContent = o.cancel || '取消';
            const yes = document.createElement('button');
            yes.type = 'button';
            yes.className = 'dlg-yes' + (o.danger ? ' danger' : '');
            yes.textContent = o.ok || '確定';
            if (!o.noCancel) acts.appendChild(no);
            if (o.third) {
                const th = document.createElement('button');
                th.type = 'button';
                th.className = 'dlg-no';
                th.textContent = o.third;
                th.addEventListener('click', () => done('third'));
                acts.appendChild(th);
            }
            acts.appendChild(yes);
            box.appendChild(acts);
            mask.appendChild(box);
            const done = (v) => {
                document.removeEventListener('keydown', key, true);
                mask.remove();
                resolve(v);
            };
            const accept = () => done(input ? input.value : true);
            const reject = () => done(o.noCancel ? true : (input ? null : false));
            const key = (e) => {
                if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); reject(); }
                else if (e.key === 'Enter' && input && e.target === input) { e.preventDefault(); accept(); }
            };
            yes.addEventListener('click', accept);
            no.addEventListener('click', reject);
            mask.addEventListener('click', (e) => { if (e.target === mask) reject(); });
            document.addEventListener('keydown', key, true);
            document.body.appendChild(mask);
            (input || (o.danger && !o.noCancel ? no : yes)).focus();
            if (input) input.select();
        }));
        queue = job.catch(() => { });
        return job;
    }

    // 確認：回傳 true / false；訊息含「刪除」等字眼時，確定鈕自動變紅
    window.ask = (msg, o) => modal(msg, Object.assign({ danger: DANGER.test(msg) }, o));
    // 輸入文字：回傳字串，按取消回傳 null
    window.askText = (msg, o) => modal(msg, Object.assign({ input: true }, o));
    // 只有「知道了」的訊息視窗
    window.say = (msg, o) => modal(msg, Object.assign({ noCancel: true, ok: '知道了' }, o));
    // 提示：短訊息用不打斷操作的提示條，長訊息或多行改用訊息視窗
    window.notify = (msg) => {
        msg = String(msg == null ? '' : msg);
        if (msg.length > 70 || msg.indexOf('\n') >= 0) { say(msg); return; }
        style();
        let box = document.getElementById('dlg-toasts');
        if (!box) {
            box = document.createElement('div');
            box.id = 'dlg-toasts';
            document.body.appendChild(box);
        }
        const t = document.createElement('div');
        const bad = FAIL.test(msg);
        t.className = 'dlg-toast' + (msg.charAt(0) === '✨' ? ' ok' : bad ? ' err' : '');
        t.textContent = msg;
        const off = () => { clearTimeout(timer); t.remove(); };
        const timer = setTimeout(off, bad ? 5000 : 3500);
        t.addEventListener('click', off);
        box.appendChild(t);
        while (box.children.length > 3) box.firstChild.remove();
    };
})();
