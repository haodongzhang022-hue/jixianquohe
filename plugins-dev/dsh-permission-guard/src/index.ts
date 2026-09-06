// dsh-permission-guard v0.2.0：白名单文件夹守卫（权限管理 agent P3 落地）
// 策略源：docs/权限/policy.json（与云端同读同守，令牌值不入 git）
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

export interface PolicyRole { writable: string[]; token_ref: string }
export interface Policy { version: number; updated?: string; note?: string; roles: Record<string, PolicyRole> }
export interface GuardResult { allow: boolean; level: 'readwrite' | 'readonly'; matched?: string; role?: string; reason?: string }

export function loadPolicy(raw?: string): Policy | null {
  if (!raw) return null;
  try { return JSON.parse(raw) as Policy; } catch { return null; }
}

/** 从仓库根加载策略文件 */
export function loadPolicyFromRepo(file: string = 'docs/权限/policy.json', repoRoot: string = process.cwd()): Policy | null {
  try { const abs = join(repoRoot, file); return loadPolicy(readFileSync(abs, 'utf8')); } catch { return null; }
}

// glob 匹配：/** 目录通配；** 任意层；* 单层段
export function globMatch(pattern: string, path: string): boolean {
  const p = path.split('\\').join('/');
  let pat = pattern.split('\\').join('/');
  if (pat.endsWith('/**')) {
    const pre = pat.slice(0, -3);
    return p.startsWith(pre) || p === pre.replace(/\/$/, '');
  }
  if (pat.includes('*')) {
    const parts = pat.split('**');
    const reSrc = '^' + parts.map(seg => seg.replace(/\./g, '\.').replace(/\*/g, '[^/]*')).join('.*') + '$';
    return new RegExp(reSrc).test(p);
  }
  return p.startsWith(pat);
}

export function checkWritable(policy: Policy, role: string, path: string): GuardResult {
  const r = policy.roles[role];
  if (!r) return { allow: false, level: 'readonly', role, reason: '角色未在策略中定义' };
  for (const p of r.writable) {
    if (globMatch(p, path)) return { allow: true, level: 'readwrite', matched: p, role };
  }
  return { allow: false, level: 'readonly', role, reason: '路径不在角色白名单' };
}

export interface AuditEvent { ts: string; role: string; path: string; action: 'write' | 'edit' | 'blocked'; result: GuardResult }
const audit: AuditEvent[] = [];
export function recordAudit(e: AuditEvent): void { audit.push(e); if (audit.length > 200) audit.shift(); }
export function readAudit(): AuditEvent[] { return [...audit]; }

export function makeGuard(policy: Policy | null, _opts: { auditDir?: string } = {}) {
  return {
    name: 'permission-guard',
    check(role: string, p: string, action: 'write' | 'edit'): GuardResult {
      if (!policy) return { allow: false, level: 'readonly', role, reason: '策略未加载，拒绝写入' };
      const res = checkWritable(policy, role, p);
      recordAudit({ ts: new Date().toISOString(), role, path: p, action: res.allow ? action : 'blocked', result: res });
      return res;
    },
    listPolicy(): Policy | null { return policy; }
  };
}

export default { checkWritable, globMatch, loadPolicy, loadPolicyFromRepo, makeGuard, recordAudit, readAudit };
