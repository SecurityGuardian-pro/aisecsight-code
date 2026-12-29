# AISecSight

[中文](README.md) · Live site: [aisecsight.com](https://aisecsight.com)

AI security news, governance and regulation in one place. This repository contains the source code: the website, mobile pages, read-only API, and the programs that collect, filter, merge and publish news.

<p align="center"><a href="https://aisecsight.com"><img src="docs/graph-en.webp" width="100%" alt="Security insight map"></a><br><sub>Security insight map: laws, Q&A, incidents and news linked by real relations</sub></p>

<p align="center"><a href="https://aisecsight.com/laws"><img src="docs/globe-en.webp" width="100%" alt="3D globe of AI laws"></a><br><sub>3D globe of the law library</sub></p>

## What's inside

| Part | Contents |
|---|---|
| Laws and standards | 100+ AI-related laws and standards: status, obligations, penalties and official texts, with a map, timeline, compliance calendar and relation graph |
| Compliance Q&A, incidents | Every entry cites its sources. Figures come from first-hand sources; anything we could not confirm is marked "unverified" |
| Attack technique map | Incidents mapped to MITRE ATLAS techniques and laid out by attack step |
| Security news | Sources are checked on a schedule and filtered by rules; reports of the same event are merged into one card |
| My Stack | Pick the AI tools you use to see only the vulnerabilities, incidents and law dates that concern you. Your choices stay in the browser |
| Weekly digest, white papers, leaderboards | A new digest every Monday; white papers link only to official PDFs; leaderboards are recalculated from public benchmarks |
| For agents | `/llms.txt`, `/api/v1/`, RSS |

Desktop and mobile pages are laid out separately, and mobile pages are rendered on the server. The website has no third-party dependencies; it uses only Node.js built-in modules.

## Run it

Node.js 22 or later. There is nothing to install.

```bash
npm run preview   # website only, no collection
npm start         # website and collector
npm test
```

Open <http://localhost:8084>. No news data ships with the repository, so news pages stay empty until the first collection finishes, usually within a couple of minutes.

`npm start` listens on all network interfaces; set `HOST=127.0.0.1` to keep it local. Translation and AI summaries need a model key, see `.env.example`. To put it online, see [docs/deploy.md](docs/deploy.md#english).

## How news is selected

All the rules are in the code; nothing is hidden:

| File (`_dev/collector/`) | What it does |
|---|---|
| `sources.js` | List of sources |
| `collect.js`, `parse.js`, `enrich.js` | Fetch, parse and fill in summaries |
| `publish.js` | Decides what is included, its category, score and order |
| `events.js`, `llm-merge.js` | Decide whether several reports cover the same event |
| `lead-rule.js` | Decides what does not count as a vulnerability or incident and stays off the top of the news page (papers, acquisitions, commentary and so on) |
| `daily.js`, `digest.js` | Home page highlights and the weekly digest |

## How it differs from the live site

- It ships with 20 public example sources. The live site uses more.
- News and translation data, other people's posts, portraits, white paper PDFs, item-by-item editorial records, visitor statistics and deployment scripts are not included.
- This is the code the live site runs, not a polished framework. Page code and legal content share one large file, `ai-law-explorer.html`. Code comments are in Chinese.

## License

- Code: [Apache-2.0](LICENSE)
- Curated legal content, Q&A and incidents: [CC BY-NC 4.0](LICENSE-CONTENT.md)
- The AISecSight name and logo are not licensed. Please replace them.
- Third-party components: [NOTICE](NOTICE)

For research only; not legal advice.

## Contributing

Found a mistake in the legal content? Open an issue with a link to the official text. For code changes, see [CONTRIBUTING.md](CONTRIBUTING.md#english). For security vulnerabilities, see [SECURITY.md](SECURITY.md#english).
