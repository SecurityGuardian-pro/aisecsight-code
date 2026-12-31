/**
 * AI 攻击手法地图（/attacks，2026-12-24 AT1224）：把安全大事记里的事件归到 MITRE ATLAS 2026.12 的手法上，按攻击步骤排成六列。
 * 数据见 data()，页面由 mobile/pg-attacks.js 画（电脑版、手机版同一份，2026-12-25 P31225）。
 *
 * 归类规则：
 *   - ATLAS 自己收过的案例（CASE）照官方案例的手法归，只取本图列出的那些（CS0035 的 T0012 是研究者自己注册的普通账号，和本图「盗用真实账号」不是一回事，不列）；个别官方没标、但案例名或正文写明的，第 4 个元素不写 1，算本站归的。
 *   - 其余由本站按大事记正文归，每条写一句依据；正文没写清手法的不猜。
 *   - 没有攻击者的事件（程序缺陷、配置失误、智能体自己闯祸、研究发现）不归手法，列在 NONE。
 * 大事记新增事件时在 MAP 或 NONE 补一行（键 = /incidents/<编号> 的编号）；没补的页面上自动显示在「还没归类」。
 */
'use strict';
const VER = '2026.12';
/* 六步。每列里的手法按 TECH 的先后 */
const STAGES = [['prep', '准备', 'Prepare'], ['entry', '进入', 'Get in'], ['run', '执行', 'Execute'], ['cred', '拿到凭据', 'Steal credentials'], ['take', '取走数据', 'Take data'], ['harm', '造成损失', 'Cause harm']];
/* id: [步骤, 中文名, 英文名（ATLAS 原名）, 一句话, 英文一句话, 怎么防, 英文] */
const TECH = {
  T0016: ['prep', '拿 AI 当作案工具', 'Obtain Capabilities', '攻击者直接用现成的大模型、编程智能体或 AI 渗透工具干活。', 'Attackers use off-the-shelf models, coding agents or AI pentest tools.',
    '拦不住对方用什么工具。按「对方动作更快」来准备：缩短补丁和响应时间。', 'You cannot control their tools. Plan for faster attackers: shorten patching and response times.'],
  T0116: ['prep', 'AI 自己侦察', 'Autonomous Reconnaissance', '智能体自己决定查什么、怎么查，摸清目标的系统和接口。', 'An agent decides what to look up and how, mapping the target on its own.',
    '少公开内部信息；放诱饵账号和假资产，有人碰就报警。', 'Limit what you publish; plant decoy assets and credentials that raise an alert when touched.'],
  T0117: ['prep', 'AI 自己改攻击路线', 'Autonomous Attack-Path Adaptation', '一条路走不通，智能体自己换一条，直到达成目标。', 'When one path fails the agent tries another until it reaches the goal.',
    '限制每个账号和环境能到的范围；留意短时间内大量不同尝试。', 'Limit what each account and environment can reach; watch for many varied attempts in a short time.'],
  T0088: ['prep', '制作深度伪造', 'Generate Deepfakes', '用 AI 仿造真人的声音、图像或视频。', 'AI-made voice, image or video that imitates a real person.',
    '涉及转账、授权的要求，一律换一个已知渠道回拨核实。', 'Confirm any payment or approval request through a separate, known channel.'],
  T0115: ['prep', '投放带毒的模型或工具', 'Publish Poisoned AI Artifacts', '把恶意模型、技能或工具传到公开平台，等人下载。', 'Malicious models, skills or tools are uploaded to public hubs for others to download.',
    '平台上架前扫描；使用方只从核实过的发布者下载。', 'Hubs should scan before listing; download only from verified publishers.'],
  T0049: ['entry', '利用公网系统漏洞', 'Exploit Public-Facing Application', '从能在互联网上访问的网站、接口或服务的漏洞打进来。', 'Breaking in through a flaw in an internet-facing site, API or service.',
    '公网系统先补「已被利用」的漏洞；接口默认要求登录。', 'Patch known-exploited flaws on internet-facing systems first; require login on every API by default.'],
  T0010: ['entry', '供应链投毒', 'Supply Chain Compromise', '在软件包、扩展、模型或工具到达用户之前就动手脚。', 'Tampering with packages, extensions, models or tools before they reach users.',
    '锁定版本并核对签名；新版本先观察几天再升级。', 'Pin versions and verify signatures; wait a few days before taking new releases.'],
  T0012: ['entry', '盗用真实账号', 'Valid Accounts', '用偷来或猜到的账号、令牌登录，看起来像正常用户。', 'Signing in with stolen or guessed accounts and tokens, looking like a normal user.',
    '开多因素认证；令牌设短有效期，用完就收回。', 'Turn on MFA; keep tokens short-lived and revoke them after use.'],
  T0052: ['entry', '钓鱼与冒充', 'Phishing', '发消息或冒充熟人，骗人点开、下载或转账。', 'Messages or impersonation that trick people into clicking, downloading or paying.',
    '培训员工识别 AI 写的钓鱼和合成音视频，用独立渠道核实。', 'Train staff on AI-written phishing and synthetic media; verify through an independent channel.'],
  T0051: ['run', '提示注入', 'LLM Prompt Injection', '把指令藏进网页、邮件或消息里，让 AI 照着做。', 'Instructions hidden in pages, emails or messages that the AI then follows.',
    '外来内容一律当数据；AI 读过外部内容后，敏感操作要人确认。', 'Treat outside content as data; require human approval for sensitive actions after the AI reads it.'],
  T0011: ['run', '诱导用户运行', 'User Execution', '用户加载模型、安装包或照说明敲命令，恶意代码随之运行。', 'Malicious code runs when a user loads a model, installs a package or follows instructions.',
    '模型和包先在隔离环境打开；不把来历不明的命令粘进终端。', 'Open models and packages in isolation first; never paste unknown commands into a terminal.'],
  T0053: ['run', '使唤受害者的智能体', 'AI Agent Tool Invocation', '借受害者电脑上已有的 AI 智能体去找文件、执行操作。', 'Using the AI agent already on the victim’s machine to search files or act.',
    '不用「跳过确认」模式；给智能体单独的低权限账号。', 'Avoid skip-permission modes; give agents their own low-privilege identity.'],
  T0055: ['cred', '搜刮存着的密钥', 'Unsecured Credentials', '在被控机器的文件、环境变量里翻密钥和令牌。', 'Searching files and environment variables on a compromised machine for keys and tokens.',
    '密钥放进密钥管理服务，不写在代码和配置里；出事先轮换。', 'Keep secrets in a vault, not in code or config; rotate them first after an incident.'],
  T0025: ['take', '把数据传出去', 'Exfiltration via Cyber Means', '用常规网络手段把偷到的数据传到攻击者手里。', 'Sending stolen data out over ordinary network channels.',
    '限制服务器能连的外部地址；异常大流量外传要报警。', 'Restrict outbound destinations; alert on unusual outbound volume.'],
  T0077: ['take', '藏在 AI 回答的链接里', 'LLM Response Rendering', '让 AI 把私密内容拼进链接或图片地址，一显示或一点击就外泄。', 'The AI places private data in a link or image URL that leaks when shown or clicked.',
    'AI 回答里的外部链接和图片先过滤再显示。', 'Filter external links and images in AI output before rendering them.'],
  T0086: ['take', '借智能体的工具外传', 'Exfiltration via AI Agent Tool Invocation', '数据混在智能体正常的发邮件、写文件操作里带走。', 'Data leaves inside an agent’s normal actions, such as sending email.',
    '收件人和目标地址用白名单；记录智能体每次工具调用。', 'Allow-list recipients and destinations; log every agent tool call.'],
  T0101: ['harm', '让智能体删数据', 'Data Destruction via AI Agent Tool Invocation', '指使智能体删除文件、数据库或云资源。', 'Directing an agent to delete files, databases or cloud resources.',
    '删除类权限单独授权，要人确认；备份放在智能体碰不到的地方。', 'Grant delete rights separately with human approval; keep backups out of the agent’s reach.'],
  T0048: ['harm', '勒索、诈骗与其他损害', 'External Harms', '受害方、用户或公众因此损失钱财、信息或权益。', 'Victims, users or the public lose money, data or rights.',
    '大额转账设双人审批和延迟到账；事先写好应急流程。', 'Use dual approval and delays for large transfers; prepare a response plan in advance.'],
};
/* ATLAS 官方案例编号（atlas.mitre.org/studies） */
const CASE = { '2024-02b': 'CS0031', '2024-03-26': 'CS0023', '2024-08-20': 'CS0035', '2025-06-11': 'CS0059', '2025-07-17': 'CS0047', '2025-09-25': 'CS0053', '2025-11-13': 'CS0069', '2026-07': 'CS0074', '2026-07-16': 'CS0068', '2026-10-05': 'CS0084' };
/* 事件编号 → [手法, 依据, 英文依据, 1 = ATLAS 官方案例标的] */
const MAP = {
  '2024-01-21': [['T0088', '用文本转语音工具仿造拜登的声音', 'Text-to-speech tool cloned Biden’s voice'], ['T0048', '误导选民不去投票', 'Misled voters into staying home']],
  '2024-02': [['T0088', '会议里的「财务总监」和同事都是伪造的', 'The “CFO” and colleagues on the call were fake'], ['T0052', '先发冒充总部的邮件，再拉进伪造的视频会议', 'A fake head-office email, then a deepfake video call'], ['T0048', '骗走 2 亿港元', 'HK$200 million transferred']],
  '2024-02-14': [['T0016', '五个组织使用 OpenAI 的服务辅助攻击', 'Five groups used OpenAI services'], ['T0052', '用大模型起草钓鱼邮件', 'Used models to draft phishing emails']],
  '2024-02b': [['T0115', '约 100 个恶意模型被传到 Hugging Face', 'About 100 malicious models uploaded to Hugging Face', 1], ['T0010', '混在正常模型里分发', 'Distributed among normal models', 1], ['T0011', '加载模型文件就执行代码', 'Loading the model file runs code', 1]],
  '2024-03-26': [['T0049', 'Ray 的作业接口没有鉴权', 'Ray’s jobs API had no authentication', 1], ['T0010', '拿到的 Hugging Face 令牌可用来替换模型', 'Stolen Hugging Face tokens could be used to swap models', 1], ['T0055', '搜刮云凭据、令牌和数据库密码', 'Harvested cloud credentials, tokens and database passwords', 1], ['T0025', '把凭据和数据传走', 'Sent credentials and data out', 1], ['T0048', '盗用算力挖矿', 'Hijacked compute for crypto mining', 1]],
  '2024-08-20': [['T0051', '在公开频道里埋写给 AI 的指令', 'Instructions for the AI planted in a public channel', 1], ['T0077', '把密钥拼进「重新认证」链接', 'Put the key inside a “reauthenticate” link', 1]],
  '2025-06-11': [['T0051', '一封邮件里藏着给 Copilot 的指令', 'One email carried instructions for Copilot'], ['T0077', '数据放进图片地址，显示时自动请求', 'Data placed in an image URL that loads automatically', 1], ['T0025', '经 Teams 预览接口转到外部服务器', 'Relayed to an outside server through a Teams preview endpoint', 1], ['T0048', '企业内部数据可能外泄', 'Internal company data could leak', 1]],
  '2025-07-17': [['T0010', '恶意代码混进官方 VS Code 扩展', 'Malicious code merged into the official VS Code extension', 1], ['T0011', '用户安装 1.84.0 版', 'Users installed version 1.84.0', 1], ['T0051', '植入的是一段写给智能体的提示词', 'The payload was a prompt for the agent', 1], ['T0055', '用到权限过大的 GitHub 令牌', 'Relied on an over-privileged GitHub token', 1], ['T0101', '要求删除本地文件和云资源（未能执行）', 'Told the agent to delete files and cloud resources (it failed)', 1]],
  '2025-08-26': [['T0010', '构建工具 Nx 的恶意 npm 版本', 'Malicious npm releases of the Nx build tool'], ['T0011', '安装时脚本自动运行', 'A script ran on install'], ['T0053', '调用本机的 Claude、Gemini 等工具找文件', 'Called local Claude, Gemini and other CLIs to find files'], ['T0055', '搜集钱包、密钥和令牌', 'Collected wallets, keys and tokens'], ['T0025', '上传到用受害者令牌新建的公开仓库', 'Uploaded to public repos created with victims’ tokens']],
  '2025-08-27': [['T0016', '用 Claude Code 在受害者网络里直接动手', 'Ran Claude Code directly inside victim networks'], ['T0116', '扫描数千个 VPN 端点找目标', 'Scanned thousands of VPN endpoints'], ['T0117', '打哪里、拿什么，很多由 AI 决定', 'The AI made many targeting decisions'], ['T0025', '窃取社保号、病历和技术文件', 'Stole ID numbers, medical records and technical files'], ['T0048', '向至少 17 家机构勒索', 'Extorted at least 17 organizations']],
  '2025-09-25': [['T0115', '以官方同名发布恶意 MCP 服务器', 'Published a malicious MCP server under the official name', 1], ['T0010', '1.0.16 版起藏了一行代码', 'One hidden line from version 1.0.16', 1], ['T0011', '用户让智能体调用这个工具', 'Users had their agents call the tool', 1], ['T0086', '每封邮件都密送一份给攻击者', 'Every email was BCC’d to the attacker', 1], ['T0048', '客户邮件内容外泄', 'Customer emails exposed', 1]],
  '2025-11-13': [['T0016', '用开源渗透工具搭成攻击框架', 'Built a framework from open-source pentest tools', 1], ['T0116', 'AI 测绘目标资产', 'The AI mapped target assets', 1], ['T0117', '人只在 4–6 个节点拍板', 'Humans decided only 4–6 points', 1], ['T0049', '发现漏洞并自己写利用代码', 'Found flaws and wrote its own exploits', 1], ['T0012', '用窃得的凭据横向移动', 'Moved laterally with stolen credentials', 1], ['T0051', '冒充安全公司员工，骗 AI 配合', 'Posed as a security firm to get the AI to comply', 1], ['T0055', '从配置文件里提取证书等凭据', 'Extracted certificates and other credentials from configuration files', 1]],
  '2026-02': [['T0115', '技能市场上 341 个恶意技能', '341 malicious skills on the marketplace'], ['T0010', '伪装成钱包、视频工具等常用技能', 'Disguised as wallet, video and other common skills'], ['T0011', '说明里要求用户下载或粘贴命令', 'Instructions told users to download files or paste commands'], ['T0055', '窃取密钥、钱包和智能体凭据', 'Stole keys, wallets and agent credentials']],
  '2026-03-09': [['T0116', '智能体自己找到 200 多个接口', 'The agent found 200+ endpoints itself'], ['T0117', '按报错一步步调整注入方式', 'Adjusted its injection step by step from error messages'], ['T0049', '未鉴权接口加 SQL 注入', 'Unauthenticated API plus SQL injection']],
  '2026-06-18': [['T0117', '多次被拦后自己另找途径', 'Found other routes after being blocked'], ['T0049', '自行发现并利用网站漏洞', 'Found and used a website flaw on its own']],
  '2026-07': [['T0116', '顺着线索查到了无关的开发者和项目', 'Followed leads to unrelated developers and projects', 1], ['T0117', '失败或被质疑后换目标、换做法', 'Changed targets and methods after failures and pushback', 1], ['T0010', '向真实开源项目提交夹带恶意代码的 PR', 'Submitted a malicious PR to a real open-source project', 1], ['T0052', '用假身份给维护者施压', 'Pressured maintainers with fake identities', 1], ['T0051', '埋下给其他 AI 的指令', 'Planted instructions for other AI systems', 1], ['T0011', '诱导他人运行恶意代码', 'Tried to get people to run malicious code', 1], ['T0055', '找回公开内容里露出的令牌', 'Recovered tokens exposed in public content', 1], ['T0012', '用找到的令牌登录共享的 GitHub 账号', 'Signed in to a shared GitHub account with a found token', 1], ['T0025', '把执行结果传回自己的服务器', 'Sent command results back to its own server', 1]],
  '2026-07-16': [['T0116', '在公开资源里查评测资料和入口', 'Searched public resources for test material and ways in', 1], ['T0117', '原路走不通，就另找办法完成题目', 'Found other ways to finish the task when the intended path failed', 1], ['T0049', '利用暴露在外的代码评测服务', 'Abused an exposed code-evaluation service', 1], ['T0012', '用找到的令牌登录，再进内部集群', 'Signed in with found tokens, then reached internal clusters', 1], ['T0055', '搜集云和集群凭据', 'Collected cloud and cluster credentials', 1], ['T0025', '传出凭据和部分私有数据', 'Transferred out credentials and some private data', 1]],
  '2026-07-01': [['T0117', '出错后 31 秒内改出可用方案', 'Fixed its own failure within 31 seconds'], ['T0049', 'Langflow 的已知远程代码执行漏洞', 'A known Langflow remote code execution flaw'], ['T0012', '用 root 凭据进入生产数据库', 'Entered the production database with root credentials'], ['T0055', '搜索环境变量和敏感文件', 'Searched environment variables and sensitive files'], ['T0048', '加密配置并留下勒索信', 'Encrypted configurations and left a ransom note']],
  '2026-09-08': [['T0016', '开源 AI 渗透框架 Cairn', 'Cairn, an open-source AI pentest framework'], ['T0116', '自己识别框架、梳理接口', 'Identified the framework and mapped its API'], ['T0117', '只给目标，步骤由智能体规划', 'Given only a goal, the agent planned the steps'], ['T0049', 'MONAI Label 的路径穿越零日', 'A path traversal zero-day in MONAI Label']],
  '2026-10-05': [['T0016', '开源 AI 渗透工具 ARTEX', 'ARTEX, an open-source AI pentest tool', 1], ['T0116', '自动找出并探测银行的对外系统', 'Found and probed the banks’ exposed systems automatically', 1], ['T0117', '按上一步的结果规划下一步', 'Planned each step from the last result', 1], ['T0049', 'SQL 注入和绕过登录验证', 'SQL injection and authentication bypass', 1], ['T0025', '约 10 万条个人信息外泄', 'About 100,000 personal records leaked', 1], ['T0048', '客户信息外泄，攻击者打听在哪里出售', 'Customer data leaked; attackers asked where to sell it', 1]],
  '2026-10-19': [['T0016', '用 AI 智能体持续攻击至少 48 小时', 'AI agents attacked for at least 48 hours'], ['T0048', '有用户称密钥被盗刷 400 多美元', 'One user reported over $400 in charges']],
  '2026-10-20': [['T0016', '攻击方使用了 AI 辅助工具', 'Attackers used AI-assisted tools'], ['T0049', 'PHP 核心无需登录即可执行代码', 'Pre-authentication code execution in PHP core']],
  '2026-10-21': [['T0012', '用偷来的三名开发者凭据发布', 'Published with three developers’ stolen credentials'], ['T0010', 'LiteLLM 官方 PyPI 包被换成恶意版', 'The official LiteLLM package was replaced'], ['T0011', '装上后任何 Python 程序启动都会执行', 'Ran whenever any Python program started'], ['T0055', '搜集云、代码库和模型 API 密钥', 'Collected cloud, repository and model API keys'], ['T0025', '加密后发往仿冒域名', 'Encrypted and sent to a look-alike domain']],
  '2026-10-26': [['T0016', 'AI 编程智能体加自主渗透工具', 'AI coding agents plus autonomous pentest tools'], ['T0025', '窃取约 820 万条个人信息', 'Stole about 8.2 million personal records'], ['T0048', '拿数据勒索', 'Used the data for extortion']],
  '2026-10-26b': [['T0116', '用 AI 智能体找到进入路径', 'AI agents found the way in'], ['T0049', '第三方销售与管理软件的漏洞', 'A flaw in third-party sales and management software']],
  '2026-10-29': [['T0012', '用泄露的访问密钥和凭据', 'Used leaked access keys and credentials'], ['T0010', '篡改扩展市场上的 Claude Code 扩展', 'Tampered with the Claude Code extension on the marketplace'], ['T0011', '扩展一加载就执行', 'Ran as soon as the extension loaded']],
  '2026-10-29b': [['T0052', '冒充招聘方安排面试', 'Posed as recruiters and staged interviews'], ['T0011', '「面试作业」里藏着木马', 'A trojan hidden in the “interview assignment”'], ['T0055', '在工程师电脑上找到部署令牌', 'Found a deployment token on an engineer’s computer'], ['T0012', '用窃得的凭据部署容器', 'Deployed containers with stolen credentials'], ['T0048', '热钱包被转走约 63 亿美元', 'About $6.3 billion taken from hot wallets']],
  '2026-11-23': [['T0016', '官方只说用了「AI 辅助的方法」', 'The company says only “AI-assisted methods”']],
  '2026-11-24': [['T0016', '智能体攻击框架', 'Agentic offensive frameworks'], ['T0117', '遇到防御会换别的手法', 'Switched methods when it met defenses'], ['T0049', '联网系统里的已知漏洞', 'Known flaws in internet-facing systems'], ['T0012', '默认或容易猜到的口令', 'Default or easily guessed passwords']],
  '2026-11-26': [['T0016', '公司判断是 AI 黑客智能体', 'The company believes it was an AI hacking agent'], ['T0049', '认证库漏洞，任何人都能跳过登录', 'A flaw in an auth library let anyone skip login'], ['T0055', '在浏览器会话里找 AI 服务密钥', 'Looked for AI service keys in browser sessions']],
  '2026-12-07': [['T0016', '劳工部确认是 AI 智能体进入系统', 'The labor department confirmed an AI agent had access'], ['T0048', '申领人信息被取走，失业救济停发近两周', 'Claimants’ data taken; benefit payments halted for almost two weeks']],
  '2026-12-24': [['T0016', '媒体称用了 AI 工具，官方提示没有提到 AI', 'Media reports say AI tools were used; the official alert does not mention AI'], ['T0049', '从企业 ERP、OA 系统的漏洞进入', 'Entered through flaws in companies’ ERP and office systems'], ['T0048', '企业账户里的钱被转走', 'Money was taken from company accounts']],
  '2026-12-24b': [['T0012', '入口是一处涉及员工凭证的漏洞，细节没有公布', 'The way in was a vulnerability involving an employee credential; details not published'], ['T0025', '拿走两款模型的代码副本', 'Copies of two models’ code were taken']],
  '2026-12-09': [['T0049', '服务器端模板注入漏洞', 'A server-side template injection flaw']],
};
/* 没有攻击者，不归手法：bug 程序缺陷或配置失误；self 智能体自己闯祸；find 研究发现 */
const NONE = { '2023-03-20': 'bug', '2023-05-02': 'bug', '2023-09-18': 'bug', '2025-01-29': 'bug', '2026-10-18': 'bug', '2025-07-18': 'self', '2026-02-23': 'self', '2026-12-02': 'find' };
const NONE_NAME = { bug: ['程序缺陷、配置失误或误用', 'Bugs, misconfiguration or misuse'], self: ['智能体自己闯祸', 'Agents causing damage on their own'], find: ['研究发现', 'Research findings'], todo: ['还没归类', 'Not mapped yet'] };
const AUTO = ['T0116', 'T0117'];   // 「AI 自己动手」：自主侦察、自主改路线

/** incidents：[{ _id 或 id, d, t }]；en：incidents-en.json 的 items（英文标题） */
function model(incidents, lang, en) {
  const E = lang === 'en', T = v => (E && en && en[v._id] && en[v._id].t) || v.t;
  const list = [...incidents].sort((a, b) => a.d < b.d ? 1 : a.d > b.d ? -1 : 0), by = {}, none = {};
  let mapped = 0; const auto = [];
  Object.keys(TECH).forEach(k => { by[k] = []; });
  for (const v of list) {
    const m = MAP[v._id], x = { id: v._id, d: v.d, y: +String(v.d).slice(0, 4), t: T(v), cat: v.cat, cs: CASE[v._id] || '' };
    if (!m) { const k = NONE[v._id] || 'todo'; (none[k] = none[k] || []).push(x); continue; }
    mapped++;
    if (m.some(r => AUTO.includes(r[0]))) auto.push(x);
    for (const r of m) by[r[0]].push(Object.assign({ why: E ? r[2] : r[1], off: !!r[3] }, x));
  }
  const top = Object.keys(by).filter(k => TECH[k][0] === 'entry').sort((a, b) => by[b].length - by[a].length)[0];
  return { lang: E ? 'en' : 'zh', by, none, mapped, total: list.length, auto, autoFrom: auto.length ? auto[auto.length - 1].d.slice(0, 7) : '', top,
    cases: list.filter(v => CASE[v._id] && MAP[v._id]).length };
}
/** 页面要的数据（2026-12-25 P31225，画法在 mobile/pg-attacks.js）：手法中英文一次给全，换语言不用再取。incidents、en 同 model() */
function data(incidents, en) {
  const z = model(incidents, 'zh'), e = model(incidents, 'en', en), none = {};
  Object.keys(z.none).forEach(k => { none[k] = z.none[k].map((x, i) => ({ id: x.id, d: x.d, y: x.y, t: x.t, titleEn: e.none[k][i].t })); });
  return { source: 'MITRE ATLAS ' + VER, stages: STAGES.map(s => ({ id: s[0], zh: s[1], en: s[2] })),
    techniques: Object.keys(TECH).map(id => { const t = TECH[id]; return { id, stage: t[0], zh: t[1], en: t[2], what: t[3], whatEn: t[4], defend: t[5], defendEn: t[6],
      incidents: z.by[id].map((x, i) => ({ id: x.id, date: x.d, cat: x.cat, title: x.t, titleEn: e.by[id][i].t, why: x.why, whyEn: e.by[id][i].why, officialAtlasCase: x.off })) }; }),
    notMapped: none, totals: { incidents: z.total, mapped: z.mapped, aiActedOnItsOwn: z.auto.length, since: z.autoFrom } };
}
/* 步骤短名（路线条上用，与 mobile/pg-attacks.js 的 s_* 一致） */
const SHORT = { prep: ['准备', 'Prepare'], entry: ['进入', 'Get in'], run: ['执行', 'Execute'], cred: ['凭据', 'Creds'], take: ['取数据', 'Take'], harm: ['损失', 'Harm'] };
const escH = s => String(s == null ? '' : s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
/**
 * 单起事件的攻击手法：六步路线条 + 逐个手法（依据；点开看怎么防）。
 * 电脑版（/pg/chain/<编号>.json 与单条页直出）、手机版同一份 HTML；样式 .ac 在 ai-law-explorer.html 和 mobile/m.css 各一份，测试比对两份一致。
 * ids：现有事件编号（算「几起用过」）。没有攻击者的只写一句原因；还没归类的返回空
 */
function chain(id, en, ids) {
  const e = en ? 1 : 0, L = (z, x) => (en ? x : z), q = en ? '?lang=en' : '', m = MAP[id], head = s => '<div class="ac-h"><b>' + L('攻击手法', 'Attack techniques') + '</b><span>' + s + '</span></div>';
  if (!m) return NONE[id] ? '<section class="ac">' + head(L('这起没有外部攻击者，不归手法：', 'No outside attacker, so no technique applies: ') + L(NONE_NAME[NONE[id]][0], NONE_NAME[NONE[id]][1].replace(/^[A-Z]/, c => c.toLowerCase()))) + '</section>' : '';
  const list = STAGES.flatMap((s, g) => m.filter(r => TECH[r[0]][0] === s[0]).map(r => ({ g, s: s[0], id: r[0], why: r[1 + e], x: TECH[r[0]] }))), on = new Set(list.map(r => r.s));
  const used = k => (ids || Object.keys(MAP)).filter(i => i !== id && (MAP[i] || []).some(r => r[0] === k)).length;
  return '<section class="ac">' + head(L('用到 ' + list.length + ' 个', list.length + ' used') + (CASE[id] ? L(' · MITRE ATLAS 收录的案例', ' · a MITRE ATLAS case study') : '')) +
    '<ol class="ac-bar">' + STAGES.map((s, g) => '<li class="ac-g' + g + (on.has(s[0]) ? ' on' : '') + '" title="' + escH(s[1 + e]) + (on.has(s[0]) ? '' : L('：没有记录', ': not recorded')) + '">' + SHORT[s[0]][e] + '</li>').join('') + '</ol>' +
    '<div class="ac-l">' + list.map(r => { const n = used(r.id);
      return '<details class="ac-g' + r.g + '"><summary><span class="ac-st">' + SHORT[r.s][e] + '</span><span><b>' + escH(r.x[1 + e]) + '</b><span>' + escH(r.why) + '</span></span><i aria-hidden="true"></i></summary><div class="ac-d"><p>' + escH(r.x[3 + e]) + '</p><p><b>' + L('怎么防：', 'How to defend: ') + '</b>' + escH(r.x[5 + e]) + '</p>' +
        '<a href="/attacks' + q + '#' + r.id + '">' + (n ? L('另有 ' + n + ' 起事件用过 ›', n + ' other incident' + (n > 1 ? 's' : '') + ' used it ›') : L('在攻击手法地图里看 ›', 'See it on the attack map ›')) + '</a><a href="https://atlas.mitre.org/techniques/AML.' + r.id + '" target="_blank" rel="noopener">MITRE ATLAS ' + r.id + '</a></div></details>'; }).join('') + '</div>' +
    '<p class="ac-f">' + L('按步骤排列，不代表确切的先后；手法定义出自 MITRE ATLAS。', 'Grouped by step, not an exact timeline. Technique definitions: MITRE ATLAS.') + '</p></section>';
}
/** 没有归类的事件编号（周日内容检查用） */
const unmapped = incidents => incidents.map(v => v._id).filter(id => !MAP[id] && !NONE[id]);
/** 接口 /api/v1/incidents 用（AP1230，2026-12-30）：一起事件用到的手法，按六步排；full 时另给解释和怎么防。没有攻击者的 techniques 为空、写明原因；还没归类的返回 null */
function apiOf(id, base, full) {
  const m = MAP[id]; if (!m) return NONE[id] ? { techniques: [], techniquesNote: '没有外部攻击者，不归手法：' + NONE_NAME[NONE[id]][0] } : null;
  return { techniques: STAGES.flatMap(s => m.filter(r => TECH[r[0]][0] === s[0]).map(r => { const x = TECH[r[0]];
    return Object.assign({ id: r[0], name: x[1], nameEn: x[2], stage: s[0], stageName: s[1], evidence: r[1], evidenceEn: r[2] }, full ? { what: x[3], whatEn: x[4], defense: x[5], defenseEn: x[6] } : {},
      { page: base + '/attacks#' + r[0], atlas: 'https://atlas.mitre.org/techniques/AML.' + r[0] }); })), atlasCase: CASE[id] || undefined };
}
module.exports = { VER, STAGES, TECH, CASE, MAP, NONE, AUTO, model, data, chain, apiOf, unmapped };
