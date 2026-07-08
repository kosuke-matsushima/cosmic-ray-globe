# Cosmic Ray Globe

宇宙線(銀河宇宙線)の観測データを3D地球儀上にリアルタイム可視化するThree.js作品。NMDB(Neutron Monitor Database)の12観測局からのカウント数をパーティクルとして地表へ降らせ、GLE(地上増強現象)を検知すると演出を強める。

A real-time 3D visualization of galactic cosmic rays. Count-rate data from 12 NMDB neutron monitor stations rains onto the globe as particles; a Ground-Level Enhancement (GLE) event intensifies the visuals.

## データソース / Data source

| 項目 | 内容 |
|---|---|
| 提供元 Provider | [NMDB](https://www.nmdb.eu/) — Real-time Database for high-resolution Neutron Monitor measurements |
| 運用 Operated by | Sodankylä Geophysical Observatory, University of Oulu (real-time `nest` service) |
| ライセンス License | 非営利利用のみ無償。研究・応用で利用する場合は出典明記が必須（下記の謝辞文）。station-level attributionも各局のページ参照。 Free for **non-commercial use only**; NMDB requires acknowledgement (see below) plus per-station credit from nmdb.eu station pages. |
| 謝辞文 Required acknowledgement | "We acknowledge the NMDB database www.nmdb.eu, founded under the European Union's FP7 programme (contract no. 213007) for providing data." |
| 解像度 Resolution | 1分値・気圧補正済みカウント数 / 1-min, pressure-corrected counts |

## LIVE / SIMULATION の扱い

NMDB (`nmdb.eu`) は `Access-Control-Allow-Origin` を返さないため、ブラウザから直接fetchするとCORSでブロックされる(2026-07-08 `curl -H "Origin: ..."` で実測確認済み)。そのため:

- **開発時**: `vite.config.js` の devサーバープロキシ (`/api/nmdb` → `https://www.nmdb.eu/nest`) 経由で取得
- **本番**: `functions/api/nmdb/[[path]].js` (Cloudflare Pages Functions) が同じ役割を果たす。**Cloudflare Pages 以外の静的ホスト(GitHub Pages, S3, 単純なnginx等)にデプロイした場合、このプロキシは機能しない**
- どちらの経路でも取得に失敗した場合(タイムアウト12秒 or HTTPエラー or 空データ)、UIは正直に **SIMULATION / シミュレーション** 表示に切り替わる。実データ取得成功時のみ `● LIVE` と表示する(捏造データをLIVEと偽装しない)
- シミュレーション中に発生する疑似GLEイベントは、バナーに `(simulated demo event / 疑似イベント)` と明記し、実イベントと区別する

## 開発 / Development

```bash
npm install
npm run dev       # http://localhost:5173, NMDBプロキシ有効
npm run build     # dist/ に静的ビルド
npm run preview   # ビルド結果をローカルプレビュー(プロキシなし → SIMULATIONになる)
```

## デプロイ / Deploy

**要件: NMDBのライブデータを表示するには Cloudflare Pages (Pages Functions対応) が必要。**

```bash
npx wrangler pages deploy dist --project-name=cosmic-ray-globe
```

`functions/` ディレクトリはリポジトリルートに置くこと(Cloudflare Pagesがビルド出力とは別に自動検出する)。Vercel等の他プラットフォームに移す場合は `functions/api/nmdb/[[path]].js` を Vercel Edge Function (`api/nmdb/[...path].js`) 相当に書き換える必要がある。

デプロイしない/プロキシ非対応環境で公開した場合、アプリは壊れず SIMULATION モードとして動作する(上記参照)。
