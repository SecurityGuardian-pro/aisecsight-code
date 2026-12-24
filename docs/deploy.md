# 部署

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
