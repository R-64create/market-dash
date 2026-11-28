# マーケット一覧ダッシュボード

ナスダック100先物・S&P500先物・ダウ先物・VIX・Fear & Greed Index・プットコールレシオを1画面で表示します。60秒ごとに自動更新されます。

## ファイル構成

```
market-dash/
├── app.py                 ← アプリ本体
├── requirements.txt       ← 必要なライブラリ
└── .streamlit/config.toml ← ダークテーマ設定
```

## 公開してiPhoneで見る（無料・Streamlit Community Cloud）

1. **GitHubに新しいリポジトリを作る**（例：`market-dash`。Publicでも可）
2. 上の3ファイルを**同じフォルダ構成のまま**アップロード
   - `.streamlit` フォルダはドットで始まるので、GitHubの画面では「Add file → Create new file」でファイル名に `.streamlit/config.toml` と入力して中身を貼り付けると確実です
3. https://share.streamlit.io にGitHubアカウントでログイン
4. 「Create app」→「Deploy a public app from GitHub」→ リポジトリを選び、Main file path を `app.py` にして **Deploy**
5. 数分で `https://〇〇.streamlit.app` というURLができます
6. iPhoneのSafariでそのURLを開き、共有ボタン →「ホーム画面に追加」でアプリのように使えます

> 無料プランは、しばらく誰も開かないとスリープします。開いたときに「起動する」ボタンが出たら押せば1分ほどで復帰します。

## 自分のPCで動かす場合

```
pip install -r requirements.txt
streamlit run app.py
```

ブラウザで http://localhost:8501 が開きます。

## データの出どころ

| 項目 | 取得元 | 更新 |
|---|---|---|
| NQ / ES / YM 先物、VIX | Yahoo Finance（yfinance） | 60秒ごと（Yahoo側で10〜15分遅れのことあり） |
| Fear & Greed Index | CNN | 5分ごと（CNN側は日中に随時更新） |
| プットコールレシオ | CBOE 日次統計 | 10分ごと（値は1日1回確定） |

## よくある調整

- 更新間隔を変える：`app.py` の `REFRESH_SEC = 60` を変更
- 銘柄を追加する：`SYMBOLS` に `("RTY=F", "ラッセル2000先物", "E-mini RTY", False),` のように1行追加
- 「取得失敗」と出る：取得元が一時的に応答していないだけのことが多いです。右上の「更新」を押すか、少し待ってください。ずっと続く場合はエラー文をそのまま貼ってもらえれば直します
