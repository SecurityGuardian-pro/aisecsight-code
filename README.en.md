# AISecSight

[中文](README.md) · Live site: [aisecsight.com](https://aisecsight.com)

AI security news, governance and regulation in one place. This repository contains the source code: the website, mobile pages, read-only API, and the programs that collect, filter, merge and publish news.

![Law library](docs/laws.png)

## Run it

Node.js 22 or later. There is nothing to install.

```bash
npm run preview   # website only, no collection
npm start         # website and collector
npm test
```

Open <http://localhost:8084>. No news data ships with the repository, so news pages stay empty until the first collection finishes, usually within a couple of minutes.

`npm start` listens on all network interfaces; set `HOST=127.0.0.1` to keep it local. Translation and AI summaries need a model key, see `.env.example`.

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
