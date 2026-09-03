// dsh-permission-guard 骨架（v0.0.1）：白名单守卫核心逻辑
// 策略源：docs/权限/policy.json（与云端同读同守）
// 使用：由注入器加载；本骨架提供纯逻辑 + 预留钩子

export interface PolicyRole { writable: string[]; token_ref: string }
export interface Policy { version: number; roles: Record<string, PolicyRole> }

export function loadPolicy(raw?: string): Policy | null {
  if (!raw) return null;
  try { return JSON.parse(raw) as Policy; } catch { return null; }
}

// glob 简化匹配：** 与 * 两级通配
function globMatch(pattern: string, path: string): boolean {
  if (pattern.endsWith('/**')) {
    const pre = pattern.slice(0, -3);
    return path.startsWith(pre) || path === pre.replace(/\/$/, '');
  }
  if (pattern.includes('*')) {
    const esc = pattern.replace(/[.+^${}()|[\]\\]/g, '\\$&');
    const re = new RegExp('^' + esc.replace(/\*\*/g, '.*').replace(/\*/g, '[^/]*') + '$');
    return re.test(path);
  }
  return path.startsWith(pattern);
}

export function checkWritable(policy: Policy, role: string, path: string):
  { allow: boolean; level: 'readwrite' | 'readonly'; matched?: string } {
  const r = policy.roles[role];
  if (!r) return { allow: false, level: 'readonly' };
  for (const p of r.writable) {
    if (globMatch(p, path)) return { allow: true, level: 'readwrite', matched: p };
  }
  return { allow: false, level: 'readonly' };
}

// 注入器挂载钩子（预留）：tool-guard 包一层 write/edit 判定
// export function guard() { return { name: 'permission-guard', apply(ctx) { ... } } }
export default { checkWritable, loadPolicy };
