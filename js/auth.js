// ניהול משתמשים מנהלים.
// הסיסמה של כל מנהל משמשת לגזירת מפתח (PBKDF2) שמצפין את ה-GitHub token.
// בלי הסיסמה אי אפשר לפענח את ה-token ולכן אי אפשר לכתוב לריפו.
import { CONFIG } from './config.js?v=20261220144937';
import { readJson, commitFiles, verifyToken } from './github.js?v=20261220144937';

const SESSION_KEY = 'mm_session';
const enc = new TextEncoder();
const dec = new TextDecoder();

const b64 = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf)));
const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');

async function derive(password, saltB64, iterations) {
  const base = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', hash: 'SHA-256', salt: unb64(saltB64), iterations }, base, 512);
  const all = new Uint8Array(bits);
  const key = await crypto.subtle.importKey('raw', all.slice(0, 32), 'AES-GCM', false, ['encrypt', 'decrypt']);
  const verifier = hex(await crypto.subtle.digest('SHA-256', all.slice(32)));
  return { key, verifier };
}

async function makeRecord(email, password, token, mustChange) {
  const salt = b64(crypto.getRandomValues(new Uint8Array(16)));
  const iterations = CONFIG.kdfIterations;
  const { key, verifier } = await derive(password, salt, iterations);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, enc.encode(token));
  return {
    email: email.toLowerCase(), role: 'admin', salt, iterations, verifier,
    vault: { iv: b64(iv), ct: b64(ct) }, mustChange: !!mustChange,
    updated: new Date().toISOString(),
  };
}

export async function loadUsers(token) {
  const u = await readJson(CONFIG.usersPath, token);
  return u || { users: [] };
}

/**
 * login -> { email, token|null, mustChange, needsToken }
 */
export async function login(email, password) {
  const db = await loadUsers();
  const rec = db.users.find((u) => u.email === email.trim().toLowerCase());
  if (!rec) throw new Error('אימייל או סיסמה שגויים');
  const { key, verifier } = await derive(password, rec.salt, rec.iterations);
  if (verifier !== rec.verifier) throw new Error('אימייל או סיסמה שגויים');
  let token = null;
  if (rec.vault) {
    const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(rec.vault.iv) }, key, unb64(rec.vault.ct));
    token = dec.decode(pt);
  }
  const s = { email: rec.email, token, mustChange: !!rec.mustChange || !token, needsToken: !token };
  if (!s.mustChange) saveSession(s);
  return s;
}

/** set new password (and optionally a new token) for the given session */
export async function changePassword(session, oldPasswordCheck, newPassword, newToken) {
  if (newPassword.length < CONFIG.minPasswordLength) throw new Error(`הסיסמה חייבת להכיל לפחות ${CONFIG.minPasswordLength} תווים`);
  if (oldPasswordCheck && newPassword === oldPasswordCheck) throw new Error('הסיסמה החדשה חייבת להיות שונה מהקודמת');
  const token = (newToken || session.token || '').trim();
  if (!token) throw new Error('נדרש GitHub token');
  await verifyToken(token);
  const db = await loadUsers(token);
  const idx = db.users.findIndex((u) => u.email === session.email);
  if (idx < 0) throw new Error('המשתמש לא נמצא');
  db.users[idx] = await makeRecord(session.email, newPassword, token, false);
  await commitFiles(token, [{ path: CONFIG.usersPath, text: JSON.stringify(db, null, 2) + '\n' }],
    `Update credentials for ${session.email}`);
  const s = { email: session.email, token, mustChange: false, needsToken: false };
  saveSession(s);
  return s;
}

export async function addAdmin(session, email, tempPassword) {
  const e = email.trim().toLowerCase();
  if (tempPassword.length < 8) throw new Error('סיסמה זמנית קצרה מדי');
  const db = await loadUsers(session.token);
  if (db.users.some((u) => u.email === e)) throw new Error('המשתמש כבר קיים');
  db.users.push(await makeRecord(e, tempPassword, session.token, true));
  await commitFiles(session.token, [{ path: CONFIG.usersPath, text: JSON.stringify(db, null, 2) + '\n' }],
    `Add admin ${e}`);
  return db;
}

export async function removeAdmin(session, email) {
  const db = await loadUsers(session.token);
  if (email === session.email) throw new Error('אי אפשר למחוק את עצמך');
  db.users = db.users.filter((u) => u.email !== email);
  await commitFiles(session.token, [{ path: CONFIG.usersPath, text: JSON.stringify(db, null, 2) + '\n' }],
    `Remove admin ${email}`);
  return db;
}

export function saveSession(s) { sessionStorage.setItem(SESSION_KEY, JSON.stringify(s)); }
export function getSession() {
  try { return JSON.parse(sessionStorage.getItem(SESSION_KEY)); } catch (e) { return null; }
}
export function logout() { sessionStorage.removeItem(SESSION_KEY); }
