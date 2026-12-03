import fs from 'fs/promises';
import path from 'path';
import crypto from 'crypto';
import { fileURLToPath } from 'url';
import * as cheerio from 'cheerio';
import dotenv from 'dotenv';

dotenv.config({ override: true });
process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

const SUPABASE_URL = (process.env.SUPABASE_URL || '').trim().replace(/\/+$/, '');
const SUPABASE_KEY = (process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim();
const OLLAMA_URL = (process.env.OLLAMA_BASE_URL || 'http://127.0.0.1:11434').trim().replace(/\/+$/, '');
const EMBED_MODEL = (process.env.OLLAMA_EMBED_MODEL || 'nomic-embed-text').trim();

const DEPARTMENT_SOURCES = [
  {
    department: 'Кафедра радіотехніки та інформаційної безпеки',
    url: 'https://radiotech.chnu.edu.ua/staff/',
  },
  {
    department: 'Кафедра кореляційної оптики',
    url: 'https://corropt.chnu.edu.ua/pro-kafedru/pratsivnyky/',
  },
  {
    department: 'Кафедра поліграфічних, мультимедійних та оптичних технологій',
    url: 'https://cpmot.chnu.edu.ua/pratsivnyky/',
  },
  {
    department: 'Кафедра електроніки і енергетики',
    url: 'https://energy.chnu.edu.ua/pro-kafedru/spivrobitnyky/',
  },
  {
    department: 'Кафедра комп’ютерних наук',
    url: 'https://kkn.chnu.edu.ua/',
  },
  {
    department: 'Кафедра комп’ютерних систем та мереж',
    url: 'https://csn.chnu.edu.ua/employees/',
  },
  {
    department: 'Кафедра математичних проблем управління і кібернетики',
    url: 'https://mpuik.chnu.edu.ua/pro-nas/spivrobitnyky/',
  },
  {
    department: 'Кафедра програмного забезпечення комп’ютерних систем',
    url: 'https://pzks.chnu.edu.ua/pro-nas/spivrobitnyky-kafedry/',
  },
  {
    department: 'Кафедра інформаційних технологій та комп’ютерної фізики',
    url: 'https://itcp.chnu.edu.ua/pro-kafedru/spivrobitnyky/',
  },
  {
    department: 'Кафедра професійної та технологічної освіти і загальної фізики',
    url: 'https://generalp.chnu.edu.ua/pro-kafedru/spivrobitnyky/',
  },
  {
    department: 'Кафедра термоелектрики та медичної фізики',
    url: 'https://termo.chnu.edu.ua/pro-nashu-kafedru/spivrobitnyky/',
  },
];

function makeId(prefix, raw) {
  const hash = crypto.createHash('md5').update(raw, 'utf8').digest('hex').slice(0, 16);
  return `${prefix}_${hash}`;
}

function makeContentHash(text) {
  return crypto.createHash('sha256').update(text, 'utf8').digest('hex').slice(0, 24);
}

function buildShortName(fullName) {
  const parts = fullName.trim().split(/\s+/);
  if (parts.length >= 3) {
    return `${parts[0]} ${parts[1][0]}.${parts[2][0]}.`;
  }
  return fullName.trim();
}

function normalizeUrl(href, baseUrl) {
  try {
    return new URL(href, baseUrl).toString();
  } catch {
    return '';
  }
}

async function fetchHtml(url) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 20000);
  try {
    const res = await fetch(url, {
      signal: controller.signal,
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) CHNU-Assistant-SyncBot/1.0',
        'Accept-Language': 'uk-UA,uk;q=0.9',
      },
    });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status} для ${url}`);
    }
    return await res.text();
  } finally {
    clearTimeout(timeout);
  }
}

async function getEmbedding(text) {
  const cleanText = text.replace(/\s+/g, ' ').trim().slice(0, 4000);
  const res = await fetch(`${OLLAMA_URL}/api/embed`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: EMBED_MODEL,
      input: cleanText,
      keep_alive: -1,
    }),
  });

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`Ollama embed error (${res.status}): ${errText}`);
  }

  const data = await res.json();
  const embeddings = data.embeddings || [];
  if (!embeddings.length) {
    throw new Error('Ollama повернула порожній масив embeddings');
  }
  return embeddings[0];
}

async function fetchExistingTeachers() {
  const res = await fetch(
    `${SUPABASE_URL}/rest/v1/teachers?select=id,full_name,department,degree,bio,source_url`,
    {
      headers: {
        apikey: SUPABASE_KEY,
        Authorization: `Bearer ${SUPABASE_KEY}`,
      },
    }
  );
  if (!res.ok) {
    throw new Error(`Помилка читання teachers із Supabase: ${res.status} ${await res.text()}`);
  }
  const rows = await res.json();
  const map = new Map();
  for (const row of rows) {
    if (row.full_name) {
      map.set(row.full_name.trim(), row);
    }
  }
  return map;
}

async function upsertTeachersBatch(rows) {
  if (!rows.length) return;
  const chunkSize = 40;
  for (let i = 0; i < rows.length; i += chunkSize) {
    const batch = rows.slice(i, i + chunkSize);
    const res = await fetch(`${SUPABASE_URL}/rest/v1/teachers`, {
      method: 'POST',
      headers: {
        apikey: SUPABASE_KEY,
        Authorization: `Bearer ${SUPABASE_KEY}`,
        'Content-Type': 'application/json',
        Prefer: 'resolution=merge-duplicates,return=minimal',
      },
      body: JSON.stringify(batch),
    });
    if (!res.ok) {
      throw new Error(`Помилка upsert у Supabase teachers: ${res.status} ${await res.text()}`);
    }
  }
}

function extractTeachersFromHtml(html, department, baseUrl) {
  const $ = cheerio.load(html);
  const extracted = [];
  const seenNames = new Set();

  const pibRegex = /([А-ЯІЇЄҐ][а-яіїєґ'’\-]+\s+[А-ЯІЇЄҐ][а-яіїєґ'’\-]+\s+[А-ЯІЇЄҐ][а-яіїєґ'’\-]+)/;

  $('a, h2, h3, h4, .teacher, .staff-item, .entry-content li, .entry-content p').each((_, el) => {
    const rawText = $(el).text().replace(/\s+/g, ' ').trim();
    if (rawText.length < 10 || rawText.length > 350) return;

    const match = rawText.match(pibRegex);
    if (!match) return;

    const fullName = match[1].trim();
    if (seenNames.has(fullName)) return;

    const lower = fullName.toLowerCase();
    if (
      lower.includes('чернівецький') ||
      lower.includes('національний') ||
      lower.includes('університет') ||
      lower.includes('інститут') ||
      lower.includes('кафедра')
    ) {
      return;
    }

    seenNames.add(fullName);

    let sourceUrl = '';
    const linkEl = $(el).is('a') ? $(el) : $(el).find('a').first();
    if (linkEl.length) {
      sourceUrl = normalizeUrl(linkEl.attr('href') || '', baseUrl);
    }

    const remainder = rawText.replace(fullName, '').replace(/^[\s,–—-]+/, '').trim();
    const degree = remainder.slice(0, 180);

    extracted.push({
      full_name: fullName,
      short_name: buildShortName(fullName),
      department,
      institute: 'ННІФТКН ЧНУ ім. Ю. Федьковича',
      degree,
      source_url: sourceUrl || baseUrl,
    });
  });

  return extracted;
}

export async function syncPortalHomeData() {
  const PORTAL_URL = 'https://ptcsi.chnu.edu.ua/';
  const publicDir = path.join(ROOT_DIR, 'public');
  await fs.mkdir(publicDir, { recursive: true });

  console.log('[SYNC-PORTAL] Завантаження головної сторінки ННІФТКН...');
  try {
    const html = await fetchHtml(PORTAL_URL);
    const $ = cheerio.load(html);

    let directorPhotoRemote = '';
    $('img').each((_, el) => {
      const alt = ($(el).attr('alt') || '').toLowerCase();
      const src = $(el).attr('src') || '';
      if (alt.includes('шпатар') || src.toLowerCase().includes('shpatar')) {
        const fullImgUrl = normalizeUrl(src, PORTAL_URL);
        if (fullImgUrl) {
          directorPhotoRemote = fullImgUrl;
        }
      }
    });

    if (directorPhotoRemote) {
      try {
        const imgRes = await fetch(directorPhotoRemote, {
          headers: { 'User-Agent': 'Mozilla/5.0' },
        });
        if (imgRes.ok) {
          const buffer = Buffer.from(await imgRes.arrayBuffer());
          await fs.writeFile(path.join(publicDir, 'shpatar.jpg'), buffer);
          console.log('[SYNC-PORTAL] Фото директора збережено в public/shpatar.jpg');
        }
      } catch (imgErr) {
        console.warn('[SYNC-PORTAL][WARN] Не вдалося завантажити фото директора:', imgErr.message);
      }
    }

    const news = [];
    const seenUrls = new Set();

    $('a[href*="/novyny/"], a[href*="/podii/"], article a, .news-item a, a').each((_, el) => {
      const href = normalizeUrl($(el).attr('href') || '', PORTAL_URL);
      const title = $(el).text().replace(/\s+/g, ' ').trim();
      if (!href || !href.includes('iftcs.chnu.edu.ua') || seenUrls.has(href)) return;
      if (title.length < 22 || title.length > 220) return;
      if (
        href.endsWith('/novyny/') ||
        href.endsWith('/podii/') ||
        href.includes('/pro-instytut') ||
        href.includes('/kafedry')
      ) {
        return;
      }

      seenUrls.add(href);

      const parentText = $(el).closest('article, .news-item, li, div').text() || '';
      const dateMatch = parentText.match(/(\d{1,2}\s+[а-яіїєґ]+\s+20\d{2}|\d{2}\.\d{2}\.20\d{2})/i);

      news.push({
        title,
        url: href,
        date: dateMatch ? dateMatch[1].trim() : '',
      });
    });

    const portalPayload = {
      sourceUrl: PORTAL_URL,
      director: {
        name: 'Шпатар Петро Михайлович',
        role: 'Директор Навчально-наукового інституту фізико-технічних та комп’ютерних наук ЧНУ',
        photo: '/shpatar.jpg',
      },
      news: news.slice(0, 6),
      updatedAt: new Date().toISOString(),
    };

    await fs.writeFile(
      path.join(publicDir, 'portal_data.json'),
      JSON.stringify(portalPayload, null, 2),
      'utf8'
    );
    console.log(`[SYNC-PORTAL] Оновлено portal_data.json (новин: ${portalPayload.news.length}).`);
  } catch (err) {
    console.warn('[SYNC-PORTAL][WARN] Помилка синхронізації головної сторінки:', err.message);
  }
}

export async function runLiveContentSync() {
  if (!SUPABASE_URL || !SUPABASE_KEY) {
    throw new Error('SUPABASE_URL або SUPABASE_SERVICE_ROLE_KEY не налаштовані у .env');
  }

  console.log(`[SYNC] Старт перевірки сайтів кафедр ЧНУ (${new Date().toLocaleString('uk-UA')})...`);

  const existingMap = await fetchExistingTeachers();
  const scrapedMap = new Map();

  for (const src of DEPARTMENT_SOURCES) {
    try {
      const html = await fetchHtml(src.url);
      const list = extractTeachersFromHtml(html, src.department, src.url);
      console.log(`[SYNC] ${src.department}: знайдено ${list.length} карток`);

      for (const item of list) {
        if (!scrapedMap.has(item.full_name)) {
          scrapedMap.set(item.full_name, item);
        }
      }
    } catch (err) {
      console.warn(`[SYNC][WARN] Не вдалося завантажити ${src.url}: ${err.message}`);
    }
  }

  const rowsToUpsert = [];
  let unchangedCount = 0;

  for (const [fullName, fresh] of scrapedMap.entries()) {
    const old = existingMap.get(fullName);

    const mergedDegree = fresh.degree || (old?.degree || '');
    const mergedBio = old?.bio || '';
    const mergedUrl =
      fresh.source_url && fresh.source_url !== DEPARTMENT_SOURCES.find((s) => s.department === fresh.department)?.url
        ? fresh.source_url
        : old?.source_url || fresh.source_url;

    const oldFingerprint = old
      ? makeContentHash(`${old.full_name}|${old.department}|${old.degree || ''}|${old.source_url || ''}`)
      : '';
    const newFingerprint = makeContentHash(
      `${fresh.full_name}|${fresh.department}|${mergedDegree}|${mergedUrl}`
    );

    if (old && oldFingerprint === newFingerprint) {
      unchangedCount++;
      continue;
    }

    const profileText =
      `Викладач: ${fresh.full_name} (${fresh.short_name}). ` +
      `Інститут: ${fresh.institute}. Кафедра: ${fresh.department}. ` +
      `Посада/ступінь: ${mergedDegree}. ${mergedBio}`.trim();

    const embedding = await getEmbedding(profileText);

    rowsToUpsert.push({
      id: old?.id || makeId('tch', fresh.full_name),
      full_name: fresh.full_name,
      short_name: fresh.short_name,
      department: fresh.department,
      institute: fresh.institute,
      degree: mergedDegree,
      bio: mergedBio,
      source_url: mergedUrl,
      embedding,
    });
  }

  if (rowsToUpsert.length > 0) {
    await upsertTeachersBatch(rowsToUpsert);
  }

  try {
    const mergedAll = new Map(existingMap);
    for (const row of rowsToUpsert) {
      const { embedding, ...withoutVector } = row;
      mergedAll.set(row.full_name, withoutVector);
    }
    const localCachePath = path.join(ROOT_DIR, 'teachers_directory.json');
    await fs.writeFile(localCachePath, JSON.stringify(Array.from(mergedAll.values()), null, 2), 'utf8');
  } catch (cacheErr) {
    console.warn(`[SYNC][WARN] Не вдалося оновити локальний teachers_directory.json: ${cacheErr.message}`);
  }

  await syncPortalHomeData();

  console.log(
    `[SYNC] Завершено. Перевірено: ${scrapedMap.size}, без змін: ${unchangedCount}, оновлено/додано в Supabase: ${rowsToUpsert.length}.`
  );

  return {
    checked: scrapedMap.size,
    unchanged: unchangedCount,
    updated: rowsToUpsert.length,
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  runLiveContentSync()
    .then(() => process.exit(0))
    .catch((err) => {
      console.error('[SYNC][ERROR]', err);
      process.exit(1);
    });
}