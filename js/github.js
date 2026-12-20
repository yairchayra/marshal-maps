// שמירה וקריאה מהריפו דרך GitHub API
import { CONFIG } from './config.js?v=20261220144937';

const API = 'https://api.github.com';

function headers(token, extra = {}) {
  return {
    Accept: 'application/vnd.github+json',
    Authorization: `Bearer ${token}`,
    'X-GitHub-Api-Version': '2022-11-28',
    ...extra,
  };
}

async function gh(token, path, opts = {}) {
  const res = await fetch(`${API}${path}`, { ...opts, headers: headers(token, opts.headers) });
  if (!res.ok) {
    let msg = res.statusText;
    try { msg = (await res.json()).message || msg; } catch (e) { /* ignore */ }
    const err = new Error(`GitHub ${res.status}: ${msg}`);
    err.status = res.status;
    throw err;
  }
  return res.status === 204 ? null : res.json();
}

const repoPath = () => `/repos/${CONFIG.owner}/${CONFIG.repo}`;

/** checks the token can push to the repo */
export async function verifyToken(token) {
  const r = await gh(token, repoPath());
  if (!r.permissions || !r.permissions.push) throw new Error('ל-token אין הרשאת כתיבה לריפו');
  return true;
}

/** read a text file. with token -> fresh from API, otherwise from the site itself */
export async function readText(path, token) {
  if (token) {
    const res = await fetch(`${API}${repoPath()}/contents/${encodePath(path)}?ref=${CONFIG.branch}&t=${Date.now()}`, {
      headers: headers(token, { Accept: 'application/vnd.github.raw+json' }),
      cache: 'no-store',
    });
    if (res.status === 404) return null;
    if (!res.ok) throw new Error(`GitHub ${res.status}`);
    return res.text();
  }
  const res = await fetch(`${path}?v=${Date.now()}`, { cache: 'no-store' });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`HTTP ${res.status} ${path}`);
  return res.text();
}

export async function readBytes(path, token) {
  const res = await fetch(`${API}${repoPath()}/contents/${encodePath(path)}?ref=${CONFIG.branch}&t=${Date.now()}`, {
    headers: headers(token, { Accept: 'application/vnd.github.raw+json' }), cache: 'no-store',
  });
  if (!res.ok) throw new Error(`GitHub ${res.status}: ${path}`);
  return res.arrayBuffer();
}

export async function readJson(path, token) {
  const t = await readText(path, token);
  return t == null ? null : JSON.parse(t);
}

function encodePath(p) { return p.split('/').map(encodeURIComponent).join('/'); }

export function bytesToBase64(bytes) {
  let bin = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    bin += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
  }
  return btoa(bin);
}

/**
 * commit several files in one commit.
 * files: [{path, text}] | [{path, bytes:Uint8Array}] | [{path, delete:true}]
 * כש-CONFIG.keepHistory=false: הקומיט נוצר בלי הורים ומחליף את כל ההיסטוריה (force),
 * כך שגרסאות ישנות של קבצים לא נשמרות בריפו.
 */
export async function commitFiles(token, files, message) {
  const squash = !CONFIG.keepHistory;
  for (let attempt = 0; attempt < 4; attempt++) {
    const ref = await gh(token, `${repoPath()}/git/ref/heads/${CONFIG.branch}`);
    const headSha = ref.object.sha;
    const head = await gh(token, `${repoPath()}/git/commits/${headSha}`);
    const tree = [];
    for (const f of files) {
      if (f.delete) { tree.push({ path: f.path, mode: '100644', type: 'blob', sha: null }); continue; }
      const bytes = f.bytes || new TextEncoder().encode(f.text);
      const blob = await gh(token, `${repoPath()}/git/blobs`, {
        method: 'POST',
        body: JSON.stringify({ content: bytesToBase64(bytes), encoding: 'base64' }),
      });
      tree.push({ path: f.path, mode: '100644', type: 'blob', sha: blob.sha });
    }
    const newTree = await gh(token, `${repoPath()}/git/trees`, {
      method: 'POST', body: JSON.stringify({ base_tree: head.tree.sha, tree }),
    });
    const commit = await gh(token, `${repoPath()}/git/commits`, {
      method: 'POST', body: JSON.stringify({ message, tree: newTree.sha, parents: squash ? [] : [headSha] }),
    });
    if (squash) {
      // מוודאים שאף מנהל אחר לא שמר בינתיים, ורק אז מחליפים את ההיסטוריה
      const now = await gh(token, `${repoPath()}/git/ref/heads/${CONFIG.branch}`);
      if (now.object.sha !== headSha) continue;
    }
    try {
      await gh(token, `${repoPath()}/git/refs/heads/${CONFIG.branch}`, {
        method: 'PATCH', body: JSON.stringify({ sha: commit.sha, force: squash }),
      });
      return commit.sha;
    } catch (e) {
      // 422 = ה-branch התקדם בינתיים (מנהל אחר שמר) -> ננסה שוב
      if (e.status === 422 && attempt < 3) continue;
      throw e;
    }
  }
  throw new Error('השמירה נכשלה – מנהל אחר שומר במקביל. נסה שוב.');
}
