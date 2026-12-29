# 部署 / Deployment

[English](#english)

一台能运行 Node.js 22 的服务器即可，前面放一个反向代理（Caddy、Nginx）负责 HTTPS。

```bash
PUBLIC_MODE=1 PUBLIC_URL=https://example.com HOST=127.0.0.1 MOBILE=on node server.js
```

| 环境变量 | 作用 |
|---|---|
| `PORT`、`HOST` | 监听端口（默认 8084）和地址（默认 0.0.0.0） |
| `PUBLIC_MODE=1` | 只对外提供页面、数据和接口，关闭手动刷新 |
| `PUBLIC_URL` | 网站对外地址，用于 RSS、站点地图和分享图 |
| `MOBILE=on` | 手机访问时给手机版 |
| `HIDE_TABS` | 隐藏的栏目，逗号分隔。公网模式默认隐藏榜单 |
| `COLLECT=off` | 只提供网站，不采集 |
| `GITHUB_URL` | 仓库地址，填了才显示 GitHub 入口，并提供 `/.well-known/security.txt`（指向该仓库的私密漏洞报告） |
| `INDEXNOW=off` | 不主动通知搜索引擎 |
| `AIHOT_HOT=on` | 参考 AIHOT 的公开热点接口，默认不请求，开启前请看对方的使用条款 |

- 程序要能写 `data/` 和 `state/`。`state/` 是采集状态，请定期备份。
- 榜单数据来自第三方评测。公开展示前，请自己核对各家的使用条款。
- 上线前请换掉名字、Logo、「关于」页的介绍和二维码占位图。

## English

Any server that runs Node.js 22 will do. Put a reverse proxy (Caddy or Nginx) in front of it to handle HTTPS.

```bash
PUBLIC_MODE=1 PUBLIC_URL=https://example.com HOST=127.0.0.1 MOBILE=on node server.js
```

| Environment variable | Purpose |
|---|---|
| `PORT`, `HOST` | Port (default 8084) and address (default 0.0.0.0) to listen on |
| `PUBLIC_MODE=1` | Serve only pages, data and the API; turn off manual refresh |
| `PUBLIC_URL` | Public address of the site, used in RSS, the sitemap and share images |
| `MOBILE=on` | Serve the mobile pages to phones |
| `HIDE_TABS` | Sections to hide, separated by commas. Public mode hides the leaderboards by default |
| `COLLECT=off` | Run the website only, without collecting news |
| `GITHUB_URL` | Repository address. When set, the site shows a GitHub link and serves `/.well-known/security.txt`, which points to that repository's private vulnerability reporting |
| `INDEXNOW=off` | Do not notify search engines |
| `AIHOT_HOT=on` | Use AIHOT's public trending API as a reference. Off by default; read their terms of use before turning it on |

- The program must be able to write to `data/` and `state/`. `state/` holds the collection state; back it up regularly.
- Leaderboard data comes from third-party benchmarks. Check each benchmark's terms of use before showing it publicly.
- Before going live, replace the name, the logo, the text on the About page and the placeholder QR code.
