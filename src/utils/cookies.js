/**
 * Cookie Utilities
 * Handles parsing the raw HTTP "Cookie" header and configuring secure HttpOnly auth cookies.
 * Why HttpOnly cookies? JavaScript in the browser (document.cookie) cannot read an HttpOnly cookie,
 * which protects the user's JWT session token from XSS (Cross-Site Scripting) attacks.
 */
const env = require('../config/env');

const AUTH_COOKIE_NAME = 'nf_access_token';

/**
 * Convert a raw Cookie header string ("a=1; b=2") into a key/value object.
 * Avoids adding an extra cookie-parser dependency for a small, standard operation.
 */
const parseCookies = (cookieHeader = '') => {
  const cookies = {};
  if (!cookieHeader || typeof cookieHeader !== 'string') {
    return cookies;
  }

  for (const pair of cookieHeader.split(';')) {
    const separatorIndex = pair.indexOf('=');
    if (separatorIndex <= 0) continue;

    const key = pair.slice(0, separatorIndex).trim();
    const rawValue = pair.slice(separatorIndex + 1).trim();

    try {
      cookies[key] = decodeURIComponent(rawValue);
    } catch (_err) {
      cookies[key] = rawValue;
    }
  }

  return cookies;
};

/**
 * Convert duration strings like "7d" or "12h" into milliseconds for cookie maxAge.
 */
const parseDurationToMs = (durationStr = '7d') => {
  const match = String(durationStr).trim().match(/^(\d+)([smhd])$/i);
  if (!match) {
    return 7 * 24 * 60 * 60 * 1000;
  }
  const value = Number(match[1]);
  const unit = match[2].toLowerCase();
  const multipliers = {
    s: 1000,
    m: 60 * 1000,
    h: 60 * 60 * 1000,
    d: 24 * 60 * 60 * 1000,
  };
  return value * multipliers[unit];
};

/**
 * Build consistent cookie options for both setting and clearing the auth cookie.
 * Why these flags?
 * - httpOnly: blocks browser JS (document.cookie) from reading the JWT token.
 * - secure: requires HTTPS in production, while allowing http://localhost in development.
 * - sameSite: 'lax' in dev (localhost ports share the same site), 'none' in cross-site HTTPS prod.
 *
 * @returns {import('express').CookieOptions} Express cookie configuration object.
 */
const getAuthCookieOptions = () => {
  return {
    httpOnly: true,
    secure: env.isProduction,
    sameSite: env.isProduction ? 'none' : 'lax',
    path: '/',
    maxAge: parseDurationToMs(env.jwtExpiresIn),
  };
};

/**
 * Store the signed JWT inside an HttpOnly cookie on the HTTP response.
 *
 * @param {import('express').Response} res - Express response object.
 * @param {string} token - Signed JWT string.
 */
const setAuthCookie = (res, token) => {
  res.cookie(AUTH_COOKIE_NAME, token, getAuthCookieOptions());
};

/**
 * Clear the HttpOnly authentication cookie during sign-out.
 * Uses the same path/httpOnly/sameSite/secure flags so the browser removes the exact cookie.
 *
 * @param {import('express').Response} res - Express response object.
 */
const clearAuthCookie = (res) => {
  const { maxAge: _unused, ...clearOptions } = getAuthCookieOptions();
  res.clearCookie(AUTH_COOKIE_NAME, clearOptions);
};

module.exports = {
  AUTH_COOKIE_NAME,
  parseCookies,
  getAuthCookieOptions,
  setAuthCookie,
  clearAuthCookie,
};
