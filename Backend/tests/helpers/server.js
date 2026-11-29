/**
 * Boots the real Express app on an ephemeral port for integration tests.
 *
 * `src/config/db.js` is already swapped for the in-memory stub by
 * `tests/helpers/env.js`, so no PostgreSQL is required. Everything else —
 * routing, middleware, validation, error handling, hashing — is the genuine
 * production code path.
 */

'use strict';

const http = require('http');

const { stubDb } = require('./env');

const app = require('../../src/app');

let server = null;
let baseUrl = null;

async function startServer() {
  if (server) return baseUrl;

  server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));

  const { port } = server.address();
  baseUrl = `http://127.0.0.1:${port}`;
  return baseUrl;
}

async function stopServer() {
  if (!server) return;
  await new Promise((resolve) => server.close(resolve));
  server = null;
  baseUrl = null;
}

/**
 * Perform a request against the running app.
 * @returns {Promise<{status:number, body:any, headers:object}>}
 */
async function api(path, { method = 'GET', body, token, raw, contentType } = {}) {
  const base = await startServer();

  const headers = {};
  let payload;

  if (raw !== undefined) {
    payload = raw;
    if (contentType) headers['Content-Type'] = contentType;
  } else if (body !== undefined) {
    payload = JSON.stringify(body);
    headers['Content-Type'] = 'application/json';
  }

  if (token) headers.Authorization = `Bearer ${token}`;

  const res = await fetch(base + path, { method, headers, body: payload });
  const text = await res.text();

  let parsed = null;
  try {
    parsed = text ? JSON.parse(text) : null;
  } catch (err) {
    parsed = text;
  }

  return { status: res.status, body: parsed, headers: Object.fromEntries(res.headers) };
}

module.exports = { startServer, stopServer, api, stubDb };
