# AISecSight · AI 安全洞察

[English](README.en.md) · 线上网站 [aisecsight.com](https://aisecsight.com)

全球 AI 安全的动态、治理与法规规则，一处看全。这个仓库是它的源代码：网站、手机版、只读接口，以及采集、筛选、合并和发布的程序。

<p align="center"><a href="https://aisecsight.com"><img src="docs/graph.webp" width="100%" alt="安全洞察图谱"></a><br><sub>安全洞察图谱：法规、问答、事件和动态按真实关联连在一起</sub></p>

<p align="center"><a href="https://aisecsight.com/laws"><img src="docs/globe.webp" width="100%" alt="3D 地球：各国 AI 法规"></a><br><sub>法规与标准库的 3D 地球</sub></p>

## 有什么

| 部分 | 内容 |
|---|---|
| 法规与标准 | 100 多部 AI 相关法规与标准：生效状态、义务、处罚、官方原文，带地图、时间线、合规日历和关系图 |
| 合规问答、大事记 | 逐条附来源，正文数字以一手来源为准，核实不了的标「未核实」 |
| 攻击手法地图 | 把大事记里的事件归到 MITRE ATLAS 的手法上，按攻击步骤排开 |
| 安全动态 | 定时抓取信源，按规则筛选，把同一件事的多家报道合成一张卡片 |
| 和我有关 | 勾选在用的 AI 工具，只看相关的漏洞、事件和法规日期；选择只存在浏览器里 |
| 每周要点、白皮书、榜单 | 每周一自动出一期；白皮书只链接官方 PDF；榜单按公开评测重算 |
| 给 Agent 用 | `/llms.txt`、`/api/v1/`、RSS |

电脑版和手机版是分开排版的，手机版由服务器直接输出。网站没有第三方依赖，只用 Node.js 自带的模块。

## 跑起来

需要 Node.js 22 或更高，不用 `npm install`。

```bash
npm run preview   # 只看网站，不联网采集
npm start         # 网站 + 采集
npm test
```

打开 <http://localhost:8084>。`npm start` 后一两分钟开始有内容。仓库里没有新闻数据，所以刚启动时动态页是空的。

`npm start` 默认局域网内都能访问；只想本机访问，设环境变量 `HOST=127.0.0.1`。翻译和 AI 综述要填模型密钥，见 `.env.example`。上线见 [docs/deploy.md](docs/deploy.md)。

## 新闻是怎么选的

规则都在代码里，没有藏起来的部分：

| 文件（`_dev/collector/`） | 做什么 |
|---|---|
| `sources.js` | 信源表 |
| `collect.js`、`parse.js`、`enrich.js` | 抓取、解析、补摘要 |
| `publish.js` | 收不收、分到哪类、评分和排序 |
| `events.js`、`llm-merge.js` | 判断几篇报道是不是同一件事 |
| `lead-rule.js` | 哪些不算「漏洞与事件」、不放在动态页顶部（论文、收购、评论等） |
| `daily.js`、`digest.js` | 首页看点、每周要点 |

## 和线上网站的差别

- **信源**：这里是 20 个公开信源做示范，线上更多。
- **没有放进来**：新闻与译文数据、他人的帖子原文、人物头像、白皮书 PDF、人工逐条编辑的记录、访问统计和部署脚本。
- 这是线上在用的真实代码，不是打磨好的通用框架。网页和法规内容写在同一个大文件 `ai-law-explorer.html` 里，换成别的行业要花些功夫。

## 许可

- **代码**：[Apache-2.0](LICENSE)
- **法规、问答、大事记等内容**：[CC BY-NC 4.0](LICENSE-CONTENT.md)，注明来源，不得商用
- **AISecSight 的名字和 Logo 不在许可范围内**，做自己的站请换掉
- 第三方组件见 [NOTICE](NOTICE)

内容仅供研究参考，不构成法律意见。

## 参与

发现法规内容有误，请附上官方原文链接提 Issue。改代码请看 [CONTRIBUTING.md](CONTRIBUTING.md)，安全漏洞请看 [SECURITY.md](SECURITY.md)。
