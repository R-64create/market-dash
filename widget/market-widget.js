// マーケット一覧ウィジェット（iPhone / Scriptable 用）
// 中サイズ：ナスダック100先物・S&P500先物・ダウ先物・ビットコイン・VIX・Fear&Greed
//           （週末は先物の段がサンデー4銘柄に入れ替わる）
// 大サイズ：上に加えてサンデー4銘柄（ナス・ダウ・ゴールド・オイル）とプットコールレシオ
// 小サイズ：ナスダック100先物・VIX・Fear&Greed
// ウィジェットをタップすると、Scriptableの中で「ライブ表示」が開き、30秒ごとに数字が自動更新される

const LIVE_SEC = 30; // ライブ表示の更新間隔（秒）

const C = {
  bg: new Color("#0e1117"), card: new Color("#161b26"), ink: new Color("#eef1f6"),
  muted: new Color("#8a93a6"), up: new Color("#2fb36b"), down: new Color("#e5484d"),
};
const UA = "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1";

// ───────── データ取得 ─────────
// URLの末尾に毎回ちがう数字を付けて、古い保存データ（キャッシュ）が返ってこないようにする
const fresh = (url) => url + (url.includes("?") ? "&" : "?") + "_=" + Date.now();

async function getJSON(url, headers = {}) {
  const r = new Request(fresh(url));
  r.headers = Object.assign({ "User-Agent": UA, "Accept": "application/json", "Cache-Control": "no-cache" }, headers);
  r.timeoutInterval = 15;
  return await r.loadJSON();
}

// 前日比は「前の通常取引日の終値」と比べる（感謝祭などの短縮取引日は出来高が少ないので飛ばす）
async function quote(sym) {
  const j = await getJSON(`https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(sym)}?range=1mo&interval=1d`);
  const res = j.chart.result[0];
  const q = res.indicators.quote[0];
  const rows = res.timestamp.map((t, i) => ({ c: q.close[i], v: q.volume[i] || 0 })).filter(r => r.c != null);
  const last = res.meta.regularMarketPrice ?? rows[rows.length - 1].c;
  let past = rows.slice(0, -1);
  const isCrypto = sym.endsWith("-USD");
  if (!isCrypto) {
    const vols = past.map(r => r.v).filter(v => v > 0).sort((a, b) => a - b);
    const med = vols.length ? vols[Math.floor(vols.length / 2)] : 0;
    if (med > 0) past = past.filter(r => r.v >= med * 0.4);
  }
  const prev = past.length ? past[past.length - 1].c : last;
  return { last, chg: last - prev, pct: (last / prev - 1) * 100 };
}

async function fearGreed() {
  const j = await getJSON("https://production.dataviz.cnn.io/index/fearandgreed/graphdata/",
    { "Referer": "https://edition.cnn.com/", "Origin": "https://edition.cnn.com" });
  const fg = j.fear_and_greed;
  return { score: Math.round(fg.score), rating: fg.rating, prev: Math.round(fg.previous_close) };
}

async function putCall() {
  // CBOEの日次統計：今日から過去へさかのぼって最新の営業日を探す
  const d = new Date();
  for (let i = 0; i < 10; i++) {
    const ny = new Date(d.getTime() - i * 86400000 - 5 * 3600000);
    const wd = ny.getUTCDay();
    if (wd === 0 || wd === 6) continue;
    const day = ny.toISOString().slice(0, 10);
    try {
      const j = await getJSON(`https://cdn.cboe.com/data/us/options/market_statistics/daily/${day}_daily_options`);
      const m = {};
      (j.ratios || []).forEach(x => m[x.name] = parseFloat(x.value));
      if (m["TOTAL PUT/CALL RATIO"]) return { day, total: m["TOTAL PUT/CALL RATIO"], equity: m["EQUITY PUT/CALL RATIO"] };
    } catch (e) { /* その日はデータなし */ }
  }
  return null;
}

// サンデー銘柄（IG証券の週末CFD）。IGの公開価格ページから売値・買値・前日比を読む
const SUNDAY = [
  { name: "サンデーナス", url: "https://www.ig.com/en/indices/markets-indices/weekend-us-tech-100-e1", digits: 0 },
  { name: "サンデーダウ", url: "https://www.ig.com/en/indices/markets-indices/weekend-wall-street", digits: 0 },
  { name: "サンデー金", url: "https://www.ig.com/en/indices/markets-indices/weekend-gold", digits: 1 },
  { name: "サンデー原油", url: "https://www.ig.com/en/indices/markets-indices/weekend-oil---us-crude", digits: 2, scale: 0.01 }, // IGはセント表示→ドルに
];
async function sunday(m) {
  const r = new Request(fresh(m.url));
  r.headers = { "User-Agent": UA, "Accept": "text/html", "Accept-Language": "en", "Cache-Control": "no-cache", "Pragma": "no-cache" };
  r.timeoutInterval = 15;
  const html = await r.loadString();
  const text = html.replace(/<script[\s\S]*?<\/script>/gi, " ").replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/\s+/g, " ");
  const mt = text.match(/SELL\s*([\d,.]+)\s*BUY\s*([\d,.]+)\s*([+\-]?[\d,.]+)\s*\(\s*([+\-]?[\d.]+)\s*%\s*\)/i);
  if (!mt) throw new Error("価格が見つからない");
  const num = (x) => parseFloat(x.replace(/,/g, ""));
  const k = m.scale || 1;
  const last = (num(mt[1]) + num(mt[2])) / 2 * k;
  return { last, chg: num(mt[3]) * k, pct: num(mt[4]) };
}
// IGの週末取引時間（日本時間 土曜6:00〜月曜6:40）かどうか
function isWeekend() {
  const jst = new Date(Date.now() + 9 * 3600000);
  const d = jst.getUTCDay(), hm = jst.getUTCHours() * 60 + jst.getUTCMinutes();
  return (d === 6 && hm >= 360) || d === 0 || (d === 1 && hm < 400);
}

async function safe(p) { try { return await p; } catch (e) { return null; } }

// ───────── 表示 ─────────
const RATING_JA = { "extreme fear": "極度の恐怖", "fear": "恐怖", "neutral": "中立", "greed": "強欲", "extreme greed": "極度の強欲" };
function fgColor(s) {
  return new Color(s < 25 ? "#e5484d" : s < 45 ? "#f08c3a" : s < 55 ? "#c9c9c9" : s < 75 ? "#7cc96b" : "#2fb36b");
}
function vixColor(v) {
  return new Color(v < 15 ? "#2fb36b" : v < 20 ? "#7cc96b" : v < 30 ? "#f08c3a" : "#e5484d");
}
const fmt = (n, d = 2) => n.toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d });

function tile(parent, name, q, opts = {}) {
  const s = parent.addStack();
  s.layoutVertically();
  s.backgroundColor = C.card;
  s.cornerRadius = 10;
  s.setPadding(6, 8, 6, 8);
  if (opts.w) s.size = new Size(opts.w, 0); // 幅をそろえる（高さは中身に合わせる）
  const t = s.addText(name);
  t.font = Font.semiboldSystemFont(opts.small ? 9 : 10); t.textColor = C.muted; t.lineLimit = 1; t.minimumScaleFactor = 0.7;
  s.addSpacer(2);
  if (!q) { const e = s.addText("—"); e.font = Font.boldSystemFont(15); e.textColor = C.muted; return s; }
  const v = s.addText(opts.valueText || fmt(q.last, opts.digits ?? 2));
  v.font = Font.boldRoundedSystemFont(opts.big ? 18 : opts.small ? 13 : 15);
  v.textColor = opts.valueColor || C.ink; v.minimumScaleFactor = 0.6; v.lineLimit = 1;
  if (opts.sub) {
    const x = s.addText(opts.sub); x.font = Font.mediumSystemFont(10); x.textColor = opts.subColor || C.muted; x.lineLimit = 1;
  } else {
    const up = q.chg >= 0, good = opts.inverse ? !up : up;
    const x = s.addText(`${up ? "▲" : "▼"} ${q.pct >= 0 ? "+" : ""}${q.pct.toFixed(2)}%`);
    x.font = Font.semiboldSystemFont(10); x.textColor = good ? C.up : C.down; x.lineLimit = 1;
  }
  return s;
}

function row(w) { const r = w.addStack(); r.spacing = 6; return r; }

// すべてのデータを取る（ライブ表示用）
async function fetchAll() {
  const [nq, es, ym, btc, vix, fg, pc, ...sun] = await Promise.all([
    safe(quote("NQ=F")), safe(quote("ES=F")), safe(quote("YM=F")), safe(quote("BTC-USD")),
    safe(quote("^VIX")), safe(fearGreed()), safe(putCall()), ...SUNDAY.map(m => safe(sunday(m))),
  ]);
  return { nq, es, ym, btc, vix, fg, pc, sun, weekend: isWeekend(), at: Date.now() };
}

async function build() {
  const fam = config.widgetFamily || "large";
  const weekend = isWeekend();
  const wantSunday = fam === "large" || (fam === "medium" && weekend);
  const [nq, es, ym, btc, vix, fg, pc, ...sun] = await Promise.all([
    safe(quote("NQ=F")), safe(quote("ES=F")), safe(quote("YM=F")), safe(quote("BTC-USD")),
    safe(quote("^VIX")), safe(fearGreed()), fam === "large" ? safe(putCall()) : Promise.resolve(null),
    ...SUNDAY.map(m => wantSunday ? safe(sunday(m)) : Promise.resolve(null)),
  ]);

  const w = new ListWidget();
  w.backgroundColor = C.bg;
  w.setPadding(10, 10, 10, 10);
  // タップしたらこのスクリプトをアプリ内で実行 → ライブ表示
  w.url = "scriptable:///run/" + encodeURIComponent(Script.name());
  w.refreshAfterDate = new Date(Date.now() + 5 * 60 * 1000); // 5分後以降に更新を依頼（実際の間隔はiOSが決める）

  const fgQ = fg ? { last: fg.score, chg: 0, pct: 0 } : null;
  const fgOpts = fg ? { valueText: String(fg.score), valueColor: fgColor(fg.score),
    sub: RATING_JA[fg.rating] || fg.rating, subColor: fgColor(fg.score) } : {};
  const vixOpts = vix ? { inverse: true, valueColor: vixColor(vix.last) } : {};

  // ウィジェットの幅（iPhone 13 mini：小155・中/大329pt）から、タイル1枚の幅を決める
  const W = fam === "small" ? 155 : 329, inner = W - 20;
  const w3 = Math.floor((inner - 12) / 3), w2 = Math.floor((inner - 6) / 2), w4 = Math.floor((inner - 18) / 4);
  const sundayRow = () => {
    const r = row(w);
    SUNDAY.forEach((m, i) => tile(r, m.name, sun[i], { w: w4, digits: m.digits, small: true,
      valueColor: weekend ? C.ink : C.muted }));
  };
  const m = (o, width) => Object.assign({}, o, { w: width });

  if (fam === "small") {
    const r1 = row(w); tile(r1, "ナスダック100先物", nq, { w: inner, digits: 0 });
    w.addSpacer(6);
    const r2 = row(w); tile(r2, "VIX", vix, m(vixOpts, w2)); tile(r2, "F&G", fgQ, m(fgOpts, w2));
  } else {
    if (fam === "medium" && weekend) {
      sundayRow(); // 週末は先物が止まっているので、サンデー4銘柄を表示
    } else {
      const r1 = row(w);
      tile(r1, "ナスダック100", nq, { w: w3 }); tile(r1, "S&P500", es, { w: w3 }); tile(r1, "ダウ", ym, { w: w3, digits: 0 });
    }
    w.addSpacer(6);
    const r2 = row(w);
    tile(r2, "ビットコイン", btc, { w: w3, digits: 0 }); tile(r2, "VIX", vix, m(vixOpts, w3)); tile(r2, "Fear & Greed", fgQ, m(fgOpts, w3));
    if (fam === "large") {
      w.addSpacer(6);
      sundayRow(); // 平日は前の週末の最終値（グレー表示）
      w.addSpacer(6);
      const r3 = row(w);
      const pcE = pc ? { last: pc.equity } : null, pcT = pc ? { last: pc.total } : null;
      tile(r3, "プットコール 株式", pcE, { w: w2, big: true, sub: pc ? pc.day.slice(5).replace("-", "/") + " 分（米国）" : "" });
      tile(r3, "プットコール トータル", pcT, { w: w2, big: true, sub: "CBOE 日次" });
    }
  }

  w.addSpacer();
  const f = w.addStack();
  f.addSpacer();
  const df = new DateFormatter(); df.dateFormat = "M/d HH:mm";
  const t = f.addText(`${df.string(new Date())} 更新・先物は遅延あり`);
  t.font = Font.systemFont(9); t.textColor = C.muted;
  return w;
}

// ───────── ライブ表示（アプリ内） ─────────
const LIVE_HTML = `<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<style>
:root{color-scheme:dark}
*{box-sizing:border-box;margin:0}
body{background:#0e1117;color:#eef1f6;font:15px -apple-system,system-ui,sans-serif;
  padding:calc(14px + env(safe-area-inset-top)) 12px calc(20px + env(safe-area-inset-bottom))}
h1{font-size:20px;font-weight:700;display:flex;justify-content:space-between;align-items:baseline}
#st{font-size:12px;color:#8a93a6;font-weight:500}
h2{font-size:13px;color:#8a93a6;font-weight:600;margin:16px 2px 6px}
.g{display:grid;gap:8px}.g3{grid-template-columns:repeat(3,minmax(0,1fr))}.g2{grid-template-columns:repeat(2,minmax(0,1fr))}
.c{background:#161b26;border:1px solid #262d3d;border-radius:12px;padding:9px 10px;min-width:0}
.n{font-size:11px;color:#8a93a6;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.v{font-size:19px;font-weight:700;font-variant-numeric:tabular-nums;margin-top:2px;white-space:nowrap}
.d{font-size:12px;font-weight:600;font-variant-numeric:tabular-nums;white-space:nowrap}
.up{color:#2fb36b}.dn{color:#e5484d}.mu{color:#8a93a6}
.flash{animation:f .8s}@keyframes f{from{background:#24304a}to{background:#161b26}}
</style></head><body>
<h1>マーケット <span id="st">読み込み中…</span></h1>
<div id="root"></div>
<script>
function render(D){
  const fmt=(n,d)=>n.toLocaleString("en-US",{minimumFractionDigits:d,maximumFractionDigits:d});
  const card=(name,q,o={})=>{
    if(!q) return '<div class="c"><div class="n">'+name+'</div><div class="v mu">—</div><div class="d">&nbsp;</div></div>';
    let v=o.text||fmt(q.last,o.digits??2), sub, cls;
    if(o.sub!==undefined){sub=o.sub;cls=o.subCls||"mu";}
    else{const up=q.chg>=0, good=o.inv?!up:up; cls=good?"up":"dn";
      sub=(up?"▲ ":"▼ ")+(q.chg>=0?"+":"")+fmt(q.chg,o.digits??2)+"（"+(q.pct>=0?"+":"")+q.pct.toFixed(2)+"%）";}
    return '<div class="c flash"><div class="n">'+name+'</div><div class="v" style="'+(o.color?"color:"+o.color:"")+'">'+v+'</div><div class="d '+cls+'">'+sub+'</div></div>';
  };
  const fgc=s=>s<25?"#e5484d":s<45?"#f08c3a":s<55?"#c9c9c9":s<75?"#7cc96b":"#2fb36b";
  const vxc=v=>v<15?"#2fb36b":v<20?"#7cc96b":v<30?"#f08c3a":"#e5484d";
  const RJ={"extreme fear":"極度の恐怖","fear":"恐怖","neutral":"中立","greed":"強欲","extreme greed":"極度の強欲"};
  const S=${JSON.stringify(SUNDAY.map(m => ({ name: m.name, digits: m.digits })))};
  const sunday='<h2>サンデー（IG証券 週末CFD）'+(D.weekend?'':'・前の週末の値')+'</h2><div class="g g2">'
    +S.map((m,i)=>card(m.name,D.sun[i],{digits:m.digits})).join("")+'</div>';
  const fut='<h2>指数先物</h2><div class="g g3">'+card("ナスダック100",D.nq)+card("S&P500",D.es)+card("ダウ",D.ym,{digits:0})+'</div>';
  const sent='<h2>センチメント・暗号資産</h2><div class="g g3">'
    +card("ビットコイン",D.btc,{digits:0})
    +card("VIX",D.vix,{inv:true,color:D.vix?vxc(D.vix.last):""})
    +card("Fear & Greed",D.fg?{last:D.fg.score}:null,{text:D.fg?String(D.fg.score):"",color:D.fg?fgc(D.fg.score):"",
      sub:D.fg?(RJ[D.fg.rating]||D.fg.rating)+"（前日 "+D.fg.prev+"）":"",subCls:"mu"})+'</div>';
  const pc='<h2>プットコールレシオ（CBOE 日次）</h2><div class="g g2">'
    +card("株式",D.pc?{last:D.pc.equity}:null,{sub:D.pc?D.pc.day.slice(5).replace("-","/")+" 分（米国）":""})
    +card("トータル",D.pc?{last:D.pc.total}:null,{sub:"全オプション"})+'</div>';
  document.getElementById("root").innerHTML = D.weekend ? sunday+sent+fut+pc : fut+sent+sunday+pc;
  const t=new Date(D.at);
  document.getElementById("st").textContent=t.getHours()+":"+String(t.getMinutes()).padStart(2,"0")+":"+String(t.getSeconds()).padStart(2,"0")+" 更新・${LIVE_SEC}秒ごと";
}
</script></body></html>`;

async function live() {
  const wv = new WebView();
  await wv.loadHTML(LIVE_HTML);
  const update = async () => {
    try {
      const D = await fetchAll();
      await wv.evaluateJavaScript(`render(${JSON.stringify(D)})`);
    } catch (e) { /* 次の回で取り直す */ }
  };
  await update();
  const timer = Timer.schedule(LIVE_SEC * 1000, true, update);
  await wv.present(true); // 全画面。閉じるまで自動更新が続く
  timer.invalidate();
}

if (config.runsInWidget) {
  Script.setWidget(await build());
} else {
  await live(); // アプリ内で実行（ウィジェットをタップ）したときはライブ表示
}
Script.complete();
