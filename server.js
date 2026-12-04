import express from 'express';
import cors from 'cors';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import dotenv from 'dotenv';
import { streamAssistantResponse } from './services/aiGateway.js';

dotenv.config({ override: true });

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const PORT = 3000;

const SUPABASE_URL = (process.env.SUPABASE_URL || '').trim().replace(/\/+$/, '');
const SUPABASE_KEY = (process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim();
const OLLAMA_URL = (process.env.OLLAMA_BASE_URL || 'http://127.0.0.1:11434').trim().replace(/\/+$/, '');
const OLLAMA_MODEL = (process.env.OLLAMA_MODEL || 'qwen3:4b').trim();

app.use(cors());
app.use(express.json({ limit: '15mb' }));
app.use(express.urlencoded({ extended: true, limit: '15mb' }));

app.use(express.static(path.join(__dirname, 'public')));
app.use(express.static(__dirname));

app.get('/', (req, res) => {
  res.sendFile(path.join(__dirname, 'index.html'));
});

app.get(['/schedule', '/schedule.html'], (req, res) => {
  const pubPath = path.join(__dirname, 'public', 'schedule.html');
  res.sendFile(fs.existsSync(pubPath) ? pubPath : path.join(__dirname, 'schedule.html'));
});

app.get(['/deanery', '/deanery.html'], (req, res) => {
  const pubPath = path.join(__dirname, 'public', 'deanery.html');
  res.sendFile(fs.existsSync(pubPath) ? pubPath : path.join(__dirname, 'deanery.html'));
});

app.get('/api/health', (req, res) => {
  res.json({ ok: true, model: OLLAMA_MODEL, time: new Date().toISOString() });
});

app.post(['/api/assistant', '/api/chat', '/api/chat/stream'], async (req, res) => {
  const { message, query, image, history = [] } = req.body || {};
  const userText = String(message || query || '').trim();
  console.log(`[REQ] POST ${req.path} -> "${userText || '[Фото]'}"`);

  res.setHeader('Content-Type', 'text/plain; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('X-Accel-Buffering', 'no');

  const abortController = new AbortController();
  res.on('close', () => {
    if (!res.writableEnded && !res.writableFinished) {
      abortController.abort();
    }
  });

  if (image) {
    try {
      const ollamaRes = await fetch(`${OLLAMA_URL}/api/generate`, {
        method: 'POST',
        signal: AbortSignal.any([abortController.signal, AbortSignal.timeout(35000)]),
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model: process.env.OLLAMA_VISION_MODEL || OLLAMA_MODEL,
          prompt: userText || 'Розпізнай текст на цьому оголошенні українською мовою та коротко передай суть для студентів.',
          images: [String(image)],
          stream: false,
        }),
      });

      if (!ollamaRes.ok) {
        res.end('Не вдалося розпізнати фото локальною моделлю — перепишіть, будь ласка, текст оголошення у чат або зверніться в деканат ННІФТКН (корпус №9, 3-й поверх).');
        return;
      }

      const data = await ollamaRes.json();
      const reply = (data.response || '').replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
      res.end(reply || 'Текст на фото не вдалося розпізнати.');
      return;
    } catch {
      if (!res.writableEnded) {
        res.end('Час розпізнавання фото вичерпано. Спробуйте зробити чіткіший знімок або зверніться в деканат ННІФТКН.');
      }
      return;
    }
  }

  if (!userText) {
    res.end('Напишіть, будь ласка, запитання.');
    return;
  }

  try {
    await streamAssistantResponse({
      message: userText,
      history,
      signal: abortController.signal,
      onChunk: (chunk) => {
        if (!res.writableEnded && chunk) {
          res.write(chunk);
        }
      },
    });
    if (!res.writableEnded) res.end();
  } catch (err) {
    console.error('[ASSISTANT][ERROR]', err.message);
    if (!res.writableEnded) {
      res.end('Зверніться з цим питанням краще в деканат ННІФТКН ЧНУ (корпус №9, 3-й поверх, тел. (0372) 54-71-73).');
    }
  }
});

// Авторизація працівників деканату
app.post('/api/deanery/login', (req, res) => {
  const { password } = req.body || {};
  const validPass = (process.env.DEANERY_PASSWORD || 'chnu2026').trim();
  if (String(password || '').trim() === validPass) {
    return res.json({ ok: true });
  }
  return res.status(401).json({ ok: false, error: 'Невірний пароль' });
});

app.get('/api/deanery/updates', async (req, res) => {
  try {
    const r = await fetch(
      `${SUPABASE_URL}/rest/v1/deanery_updates?select=*&order=created_at.desc&limit=50`,
      {
        headers: {
          apikey: SUPABASE_KEY,
          Authorization: `Bearer ${SUPABASE_KEY}`,
        },
      }
    );
    const data = r.ok ? await r.json() : [];
    res.json(data);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/deanery/updates', async (req, res) => {
  try {
    const { title, category, content, expires_at } = req.body || {};
    if (!title || !content) {
      return res.status(400).json({ error: 'Вкажіть заголовок і текст оголошення' });
    }
    const r = await fetch(`${SUPABASE_URL}/rest/v1/deanery_updates`, {
      method: 'POST',
      headers: {
        apikey: SUPABASE_KEY,
        Authorization: `Bearer ${SUPABASE_KEY}`,
        'Content-Type': 'application/json',
        Prefer: 'return=representation',
      },
      body: JSON.stringify({
        title: String(title).trim(),
        category: String(category || 'Оголошення').trim(),
        content: String(content).trim(),
        expires_at: expires_at || null,
      }),
    });
    if (!r.ok) {
      const errTxt = await r.text();
      return res.status(r.status).json({ error: errTxt });
    }
    const created = await r.json();
    console.log(`[DEANERY-PANEL] Опубліковано оновлення: "${title}"`);
    res.json(created[0] || { ok: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.delete('/api/deanery/updates/:id', async (req, res) => {
  try {
    const { id } = req.params;
    const r = await fetch(`${SUPABASE_URL}/rest/v1/deanery_updates?id=eq.${encodeURIComponent(id)}`, {
      method: 'DELETE',
      headers: {
        apikey: SUPABASE_KEY,
        Authorization: `Bearer ${SUPABASE_KEY}`,
      },
    });
    res.json({ ok: r.ok });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.listen(PORT, () => {
  const baseUrl = `http://localhost:${PORT}`;
  console.log('==================================================');
  console.log(`CHNU Assistant listening on port ${PORT}; Ollama model=${OLLAMA_MODEL}`);
  console.log(`🌐 Головна сторінка (AI Навігатор): ${baseUrl}/`);
  console.log(`📅 Розклад занять:                 ${baseUrl}/schedule`);
  console.log(`🏛️ Панель деканату:                ${baseUrl}/deanery`);
  console.log('==================================================');
});