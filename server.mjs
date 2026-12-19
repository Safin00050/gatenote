import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { loadProof, verify } from './lib/proof.mjs';
import { writeNote, getNotes } from './lib/notes.mjs';

const sessions = new Map();

function parseCookies(req) {
  const header = req.headers.cookie || '';
  const cookies = {};
  header.split(';').forEach(c => {
    const [k, v] = c.trim().split('=');
    if (k) cookies[k] = v;
  });
  return cookies;
}

function getSession(req) {
  const cookies = parseCookies(req);
  const sid = cookies.sid;
  return sid ? sessions.get(sid) : null;
}

const server = http.createServer((req, res) => {
  const session = getSession(req);

  if (req.url === '/' && req.method === 'GET') {
    res.writeHead(200, { 'Content-Type': 'text/html' });
    res.end(fs.readFileSync(path.join(process.cwd(), 'public/index.html')));
    return;
  }

  if (req.url === '/api/login' && req.method === 'POST') {
    let body = '';
    req.on('data', c => body += c);
    req.on('end', () => {
      const { name } = JSON.parse(body || '{}');
      if (!name || name.trim().length < 2) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: false, error: 'Please enter a name' }));
        return;
      }
      const sid = crypto.randomBytes(16).toString('hex');
      sessions.set(sid, { name: name.trim(), created: Date.now() });
      res.writeHead(200, {
        'Content-Type': 'application/json',
        'Set-Cookie': `sid=${sid}; HttpOnly; Path=/; Max-Age=86400`
      });
      res.end(JSON.stringify({ ok: true, name: name.trim() }));
    });
    return;
  }

  if (req.url === '/api/me' && req.method === 'GET') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(session ? { loggedIn: true, name: session.name } : { loggedIn: false }));
    return;
  }

  if (req.url === '/api/logout' && req.method === 'POST') {
    const cookies = parseCookies(req);
    if (cookies.sid) sessions.delete(cookies.sid);
    res.writeHead(200, {
      'Content-Type': 'application/json',
      'Set-Cookie': 'sid=; HttpOnly; Path=/; Max-Age=0'
    });
    res.end(JSON.stringify({ ok: true }));
    return;
  }

  if (req.url === '/api/notes' && req.method === 'GET') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(getNotes()));
    return;
  }

  if (req.url === '/api/write' && req.method === 'POST') {
    if (!session) {
      res.writeHead(401, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, reason: 'not logged in' }));
      return;
    }

    let body = '';
    req.on('data', c => body += c);
    req.on('end', async () => {
      const { text = 'Conditions verified. Proceeding with note.' } = JSON.parse(body || '{}');
      const proof = await loadProof();
      const check = verify(proof);

      if (!check.ok) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: false, reason: check.reason }));
        return;
      }

      const note = writeNote(text, check, session.name);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, note }));
    });
    return;
  }

  res.writeHead(404);
  res.end();
});

server.listen(8789, () => console.log('GateNote → http://127.0.0.1:8789'));
