/**
 * Аутентификация и роли.
 *
 * Пароли — scrypt с индивидуальной солью (node:crypto). Сессии — opaque-токен
 * в HttpOnly-cookie, срок жизни ограничен. Роли: admin > manager > viewer.
 */

import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';

export const ROLES = ['admin', 'manager', 'viewer'];

const ROLE_RANK = { admin: 3, manager: 2, viewer: 1 };

export const SESSION_TTL_MS = 12 * 60 * 60 * 1000; // 12 часов
export const COOKIE_NAME = 'okna_sid';

/** Проверка пароля: не короче 8 символов */
export function validatePassword(password) {
  if (typeof password !== 'string' || password.length < 8) {
    return 'пароль должен быть не короче 8 символов';
  }
  return null;
}

export function hashPassword(password) {
  const salt = randomBytes(16).toString('hex');
  const hash = scryptSync(password, salt, 64).toString('hex');
  return { hash, salt };
}

export function verifyPassword(password, hash, salt) {
  if (typeof password !== 'string' || !hash || !salt) return false;
  const candidate = scryptSync(password, salt, 64);
  const expected = Buffer.from(hash, 'hex');
  if (candidate.length !== expected.length) return false;
  return timingSafeEqual(candidate, expected);
}

export function roleAtLeast(role, required) {
  return (ROLE_RANK[role] ?? 0) >= (ROLE_RANK[required] ?? 99);
}

// ─── Пользователи ────────────────────────────────────────────────────

export function createUser(db, { login, name, role = 'viewer', password }) {
  const err = validatePassword(password);
  if (err) throw Object.assign(new Error(err), { status: 400, code: 'weak_password' });
  if (!ROLES.includes(role)) throw Object.assign(new Error(`неизвестная роль "${role}"`), { status: 400, code: 'bad_role' });
  if (!/^[a-zA-Z0-9._-]{2,32}$/.test(login ?? '')) {
    throw Object.assign(new Error('логин: 2–32 символа, буквы/цифры/._-'), { status: 400, code: 'bad_login' });
  }
  const { hash, salt } = hashPassword(password);
  try {
    db.prepare('INSERT INTO users (login, name, role, pwd_hash, pwd_salt, created_at) VALUES (?,?,?,?,?,?)')
      .run(login, name ?? login, role, hash, salt, new Date().toISOString());
  } catch (e) {
    if (String(e.message).includes('UNIQUE')) {
      throw Object.assign(new Error(`пользователь "${login}" уже существует`), { status: 409, code: 'login_taken' });
    }
    throw e;
  }
  return getUserByLogin(db, login);
}

export function getUserByLogin(db, login) {
  const row = db.prepare('SELECT id, login, name, role, active, created_at FROM users WHERE login = ?').get(login);
  return row ? mapUser(row) : null;
}

export function getUserById(db, id) {
  const row = db.prepare('SELECT id, login, name, role, active, created_at FROM users WHERE id = ?').get(id);
  return row ? mapUser(row) : null;
}

export function listUsers(db) {
  return db.prepare('SELECT id, login, name, role, active, created_at FROM users ORDER BY id').all().map(mapUser);
}

const mapUser = (r) => ({ id: r.id, login: r.login, name: r.name, role: r.role, active: Boolean(r.active), createdAt: r.created_at });

export function countUsers(db) {
  return db.prepare('SELECT COUNT(*) AS n FROM users').get().n;
}

/**
 * Сколько активных администраторов.
 *
 * Нужно, чтобы не остаться без управления: деактивировать или разжаловать
 * последнего администратора — значит закрыть себе вход в раздел пользователей
 * и лишиться возможности завести нового.
 */
function countActiveAdmins(db, exceptId = null) {
  return db.prepare(
    "SELECT COUNT(*) AS n FROM users WHERE role = 'admin' AND active = 1 AND id <> ?",
  ).get(exceptId ?? -1).n;
}

/**
 * Изменить пользователя: имя, роль, активность, пароль.
 *
 * Пароль меняется только если передан: правка роли не должна требовать
 * вводить пароль заново, а пустая строка не должна его обнулять.
 *
 * @returns {object} обновлённый пользователь
 * @throws {Error} 400 — плохие данные, 404 — нет такого, 409 — последний админ
 */
export function updateUser(db, id, patch = {}) {
  const current = getUserById(db, id);
  if (!current) throw Object.assign(new Error('пользователь не найден'), { status: 404, code: 'not_found' });

  const next = {
    name: patch.name !== undefined ? String(patch.name).trim() || current.login : current.name,
    role: patch.role !== undefined ? patch.role : current.role,
    active: patch.active !== undefined ? Boolean(patch.active) : current.active,
  };
  if (!ROLES.includes(next.role)) {
    throw Object.assign(new Error(`неизвестная роль "${next.role}"`), { status: 400, code: 'bad_role' });
  }

  // Защита от потери управления: если это был активный админ и он перестаёт
  // быть активным админом, остальные должны остаться.
  const wasAdmin = current.role === 'admin' && current.active;
  const staysAdmin = next.role === 'admin' && next.active;
  if (wasAdmin && !staysAdmin && countActiveAdmins(db, current.id) === 0) {
    throw Object.assign(
      new Error('это последний администратор: сначала назначьте другого'),
      { status: 409, code: 'last_admin' },
    );
  }

  db.prepare('UPDATE users SET name = ?, role = ?, active = ? WHERE id = ?')
    .run(next.name, next.role, next.active ? 1 : 0, id);

  if (patch.password) {
    const err = validatePassword(patch.password);
    if (err) throw Object.assign(new Error(err), { status: 400, code: 'weak_password' });
    const { hash, salt } = hashPassword(patch.password);
    db.prepare('UPDATE users SET pwd_hash = ?, pwd_salt = ? WHERE id = ?').run(hash, salt, id);
    // Смена пароля закрывает все сессии этого пользователя: иначе на чужом
    // компьютере остался бы открытый вход со старым паролем.
    db.prepare('DELETE FROM sessions WHERE user_id = ?').run(id);
  }
  return getUserById(db, id);
}

/**
 * Сменить свой пароль.
 *
 * Отдельно от updateUser: свой пароль меняет любой пользователь, а чужой —
 * только администратор. Старый пароль обязателен: иначе забытый открытый
 * компьютер превращается в захват учётной записи.
 */
export function changeOwnPassword(db, id, { currentPassword, newPassword }) {
  const row = db.prepare('SELECT pwd_hash, pwd_salt FROM users WHERE id = ?').get(id);
  if (!row) throw Object.assign(new Error('пользователь не найден'), { status: 404, code: 'not_found' });
  if (!verifyPassword(currentPassword, row.pwd_hash, row.pwd_salt)) {
    throw Object.assign(new Error('текущий пароль неверен'), { status: 403, code: 'bad_password' });
  }
  const err = validatePassword(newPassword);
  if (err) throw Object.assign(new Error(err), { status: 400, code: 'weak_password' });
  const { hash, salt } = hashPassword(newPassword);
  db.prepare('UPDATE users SET pwd_hash = ?, pwd_salt = ? WHERE id = ?').run(hash, salt, id);
  return true;
}

/**
 * Пользователь по id сессии — для маршрутов «свой профиль».
 */
export function requireUser(db, user) {
  if (!user?.id) throw Object.assign(new Error('нужен вход'), { status: 401, code: 'unauthorized' });
  return getUserById(db, user.id);
}

// ─── Сессии ──────────────────────────────────────────────────────────

export function createSession(db, userId) {
  const token = randomBytes(32).toString('base64url');
  const now = Date.now();
  db.prepare('INSERT INTO sessions (token, user_id, created_at, expires_at) VALUES (?,?,?,?)')
    .run(token, userId, new Date(now).toISOString(), new Date(now + SESSION_TTL_MS).toISOString());
  return { token, expiresAt: new Date(now + SESSION_TTL_MS).toISOString() };
}

export function getSession(db, token) {
  if (!token) return null;
  const row = db.prepare(`SELECT s.token, s.expires_at, u.id, u.login, u.name, u.role, u.active
    FROM sessions s JOIN users u ON u.id = s.user_id
    WHERE s.token = ?`).get(token);
  if (!row) return null;
  if (new Date(row.expires_at).getTime() < Date.now()) {
    db.prepare('DELETE FROM sessions WHERE token = ?').run(token);
    return null;
  }
  if (!row.active) return null;
  return { token: row.token, expiresAt: row.expires_at, user: mapUser(row) };
}

export function destroySession(db, token) {
  if (token) db.prepare('DELETE FROM sessions WHERE token = ?').run(token);
}

export function purgeExpiredSessions(db) {
  const n = db.prepare('DELETE FROM sessions WHERE expires_at < ?').run(new Date().toISOString());
  return n.changes ?? 0;
}

// ─── Логин / пароль из запроса ───────────────────────────────────────

export function authenticate(db, login, password) {
  const row = db.prepare('SELECT id, login, name, role, active, pwd_hash, pwd_salt FROM users WHERE login = ?').get(login ?? '');
  if (!row || !row.active) return null;
  if (!verifyPassword(password, row.pwd_hash, row.pwd_salt)) return null;
  return mapUser(row);
}

/** Разбор cookie-заголовка */
export function parseCookies(header) {
  const out = {};
  if (!header) return out;
  for (const part of String(header).split(';')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    const k = part.slice(0, i).trim();
    const v = part.slice(i + 1).trim();
    if (k) out[k] = decodeURIComponent(v);
  }
  return out;
}

export function sessionCookie(token, maxAgeSeconds) {
  return `${COOKIE_NAME}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAgeSeconds}`;
}

export function clearCookie() {
  return `${COOKIE_NAME}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`;
}