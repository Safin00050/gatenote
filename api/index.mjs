import { loadProof, verify } from '../lib/proof.mjs';
import { writeNote, getNotes } from '../lib/notes.mjs';

const sessions = new Map();

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

  if (req.method === 'OPTIONS') return res.status(200).end();

  const url = new URL(req.url || '/', `http://${req.headers.host}`).pathname;

  if (url === '/api/login' && req.method === 'POST') {
    const name = (req.body?.name || '').trim();
    if (!name || name.length < 2) {
      return res.status(400).json({ ok: false, error: 'Please enter a name' });
    }
    const sid = Math.random().toString(36).slice(2) + Date.now().toString(36);
    sessions.set(sid, { name, created: Date.now() });
    res.setHeader('Set-Cookie', `sid=${sid}; Path=/; HttpOnly; SameSite=Lax; Max-Age=86400`);
    return res.status(200).json({ ok: true, name });
  }

  if (url === '/api/logout' && req.method === 'POST') {
    const cookie = req.headers.cookie || '';
    const sid = cookie.split('sid=')[1]?.split(';')[0];
    if (sid) sessions.delete(sid);
    res.setHeader('Set-Cookie', 'sid=; Path=/; HttpOnly; Max-Age=0');
    return res.status(200).json({ ok: true });
  }

  if (url === '/api/me' && req.method === 'GET') {
    const cookie = req.headers.cookie || '';
    const sid = cookie.split('sid=')[1]?.split(';')[0];
    const session = sid ? sessions.get(sid) : null;
    return res.status(200).json(session ? { loggedIn: true, name: session.name } : { loggedIn: false });
  }

  if (url === '/api/notes' && req.method === 'GET') {
    return res.status(200).json(getNotes());
  }

  if (url === '/api/write' && req.method === 'POST') {
    try {
      const proof = await loadProof();
      const check = verify(proof);
      if (!check.ok) {
        return res.status(200).json({ ok: false, reason: check.reason || 'verification failed' });
      }
      const text = req.body?.text || 'Verified observation recorded';
      const note = writeNote(text, check, 'user');
      return res.status(200).json({ ok: true, note, source: proof.source || 'verified' });
    } catch (e) {
      return res.status(200).json({ ok: false, reason: e.message || 'error' });
    }
  }

  return res.status(404).json({ error: 'not found' });
}
