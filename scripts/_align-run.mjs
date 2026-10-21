// 临时运行器：从本地凭据文件取 CNB token 注入环境，再执行对齐审计（token 不落日志）
import fs from 'node:fs';
const tokFile = process.argv[2];
const raw = fs.readFileSync(tokFile, 'utf8');
const m = raw.match(/eyJ[A-Za-z0-9_.\-]{20,}|[A-Za-z0-9_\-]{32,}/);
if (m) process.env.CNB_TOKEN = m[0];
await import('file:///E:/CNBcool/scripts/align-audit.mjs');
