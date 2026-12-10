import test from 'node:test';
import assert from 'node:assert/strict';
import { openDatabase } from '../src/store/db.js';
import {
  hashPassword, verifyPassword, createUser, authenticate, getSession, createSession,
  destroySession, roleAtLeast, validatePassword, parseCookies, sessionCookie, purgeExpiredSessions,
} from '../src/auth/auth.js';

test('пароль: соль разная, проверка работает', () => {
  const a = hashPassword('secret123');
  const b = hashPassword('secret123');
  assert.notEqual(a.hash, b.hash, 'соль должна давать разные хэши');
  assert.equal(verifyPassword('secret123', a.hash, a.salt), true);
  assert.equal(verifyPassword('secret124', a.hash, a.salt), false);
  assert.equal(verifyPassword('', a.hash, a.salt), false);
  assert.equal(verifyPassword('secret123', null, null), false);
});

test('валидация пароля: минимум 8 символов', () => {
  assert.equal(validatePassword('1234567'), 'пароль должен быть не короче 8 символов');
  assert.equal(validatePassword('12345678'), null);
  assert.equal(validatePassword(undefined), 'пароль должен быть не короче 8 символов');
});

test('роли: порядок admin > manager > viewer', () => {
  assert.equal(roleAtLeast('admin', 'admin'), true);
  assert.equal(roleAtLeast('admin', 'manager'), true);
  assert.equal(roleAtLeast('manager', 'admin'), false);
  assert.equal(roleAtLeast('viewer', 'viewer'), true);
  assert.equal(roleAtLeast('viewer', 'manager'), false);
  assert.equal(roleAtLeast(undefined, 'viewer'), false);
});

test('пользователь создаётся и аутентифицируется', () => {
  const db = openDatabase(':memory:');
  const u = createUser(db, { login: 'ivan', name: 'Иван', role: 'manager', password: 'password123' });
  assert.equal(u.login, 'ivan');
  assert.equal(u.role, 'manager');
  assert.equal(authenticate(db, 'ivan', 'password123')?.id, u.id);
  assert.equal(authenticate(db, 'ivan', 'nope-nope'), null);
  assert.equal(authenticate(db, 'nobody', 'password123'), null);
  db.close();
});

test('дубликат логина отклоняется', () => {
  const db = openDatabase(':memory:');
  createUser(db, { login: 'ivan', password: 'password123' });
  assert.throws(() => createUser(db, { login: 'ivan', password: 'password123' }), /уже существует/);
  db.close();
});

test('сессия: создание, чтение, уничтожение', () => {
  const db = openDatabase(':memory:');
  const u = createUser(db, { login: 'ivan', role: 'viewer', password: 'password123' });
  const { token } = createSession(db, u.id);
  const s = getSession(db, token);
  assert.equal(s.user.login, 'ivan');
  assert.ok(new Date(s.expiresAt).getTime() > Date.now());
  destroySession(db, token);
  assert.equal(getSession(db, token), null);
  db.close();
});

test('просроченная сессия недействительна и удаляется', () => {
  const db = openDatabase(':memory:');
  const u = createUser(db, { login: 'ivan', password: 'password123' });
  const { token } = createSession(db, u.id);
  db.prepare('UPDATE sessions SET expires_at = ? WHERE token = ?').run(new Date(Date.now() - 1000).toISOString(), token);
  assert.equal(getSession(db, token), null);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM sessions WHERE token = ?').get(token).n, 0);
  db.close();
});

test('purgeExpiredSessions чистит мусор', () => {
  const db = openDatabase(':memory:');
  const u = createUser(db, { login: 'ivan', password: 'password123' });
  const { token } = createSession(db, u.id);
  db.prepare('UPDATE sessions SET expires_at = ? WHERE token = ?').run(new Date(Date.now() - 1000).toISOString(), token);
  assert.equal(purgeExpiredSessions(db), 1);
  db.close();
});

test('неактивный пользователь не проходит', () => {
  const db = openDatabase(':memory:');
  const u = createUser(db, { login: 'ivan', password: 'password123' });
  db.prepare('UPDATE users SET active = 0 WHERE id = ?').run(u.id);
  assert.equal(authenticate(db, 'ivan', 'password123'), null);
  db.close();
});

test('cookie: разбор и формирование', () => {
  const c = parseCookies('okna_sid=abc123; other=1');
  assert.equal(c.okna_sid, 'abc123');
  assert.equal(c.other, '1');
  assert.equal(parseCookies(undefined).okna_sid, undefined);
  const header = sessionCookie('tok', 3600);
  assert.match(header, /okna_sid=tok/);
  assert.match(header, /HttpOnly/);
  assert.match(header, /Max-Age=3600/);
});