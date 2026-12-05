const jwt = require('jsonwebtoken');
const bcrypt = require('bcryptjs');
const config = require('./config');
const db = require('./db');
const { HttpError } = require('./errors');

const COOKIE = 'pnn_session';

async function login(username, password) {
  const { rows } = await db.query(
    `SELECT u.*, a.name AS agency_name, a.code AS agency_code
       FROM app_user u LEFT JOIN agency a ON a.id = u.agency_id
      WHERE u.username = $1 AND u.active`, [username]);
  const u = rows[0];
  if (!u || !(await bcrypt.compare(password, u.password_hash))) throw new HttpError(401, 'Wrong username or password');
  const user = { id: u.id, username: u.username, fullName: u.full_name, role: u.role,
    agencyId: u.agency_id, agencyName: u.agency_name, agencyCode: u.agency_code };
  const token = jwt.sign(user, config.jwtSecret, { expiresIn: '12h' });
  return { user, token };
}

function authenticate(req, _res, next) {
  const token = req.cookies?.[COOKIE] || (req.headers.authorization || '').replace(/^Bearer /, '');
  if (token) {
    try { req.user = jwt.verify(token, config.jwtSecret); } catch { /* treated as anonymous */ }
  }
  next();
}

// Role guard. ADMIN is the portal administrator (hub operator).
const requireRole = (...roles) => (req, _res, next) => {
  if (!req.user) return next(new HttpError(401, 'Please log in'));
  if (roles.length && !roles.includes(req.user.role)) return next(new HttpError(403, 'Your role cannot do this'));
  next();
};

// G2P-03: agency users only see their own agency. Admins see all.
function agencyScope(user, agencyId) {
  if (user.role === 'ADMIN') return true;
  return Number(user.agencyId) === Number(agencyId);
}
function assertAgency(user, agencyId) {
  if (!agencyScope(user, agencyId)) throw new HttpError(404, 'Not found');
}

const hashPassword = pw => bcrypt.hash(pw, 10);

// A signed-in user changes their own password. The current password must be given again.
async function changePassword(userId, currentPassword, newPassword) {
  if (!currentPassword || !newPassword) throw new HttpError(400, 'Enter your current password and a new password');
  if (typeof newPassword !== 'string' || newPassword.length < 10) throw new HttpError(400, 'The new password must be at least 10 characters');
  if (newPassword.length > 128) throw new HttpError(400, 'The new password must be 128 characters or fewer');
  if (newPassword === currentPassword) throw new HttpError(400, 'The new password must be different from the current one');
  const { rows: [u] } = await db.query('SELECT id, password_hash FROM app_user WHERE id = $1 AND active', [userId]);
  if (!u) throw new HttpError(401, 'Please log in');
  if (!(await bcrypt.compare(String(currentPassword), u.password_hash))) throw new HttpError(400, 'Your current password is not correct');
  await db.query('UPDATE app_user SET password_hash = $1 WHERE id = $2', [await hashPassword(newPassword), u.id]);
}

module.exports = { COOKIE, login, authenticate, requireRole, agencyScope, assertAgency, hashPassword, changePassword };
