import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import dotenv from 'dotenv';

dotenv.config({ override: true });

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

const SUPABASE_URL = (process.env.SUPABASE_URL || '').trim().replace(/\/+$/, '');
const SUPABASE_KEY = (process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim();
const OLLAMA_URL = (process.env.OLLAMA_BASE_URL || 'http://127.0.0.1:11434').trim().replace(/\/+$/, '');
const OLLAMA_MODEL = (process.env.OLLAMA_MODEL || 'qwen3:4b').trim();
const EMBED_MODEL = (process.env.OLLAMA_EMBED_MODEL || 'nomic-embed-text').trim();

const MAX_USER_MESSAGE_LEN = 450;
const MAX_HISTORY_ITEMS = 4;
const MAX_HISTORY_ITEM_LEN = 180;

const BUILDING_INFO = {
  institute: 'ННІФТКН ЧНУ (Навчально-науковий інститут фізико-технічних та комп’ютерних наук)',
  building: 'Корпус №9 (вул. Сторожинецька, 101)',
  deaneryLocation: 'Корпус №9 (вул. Сторожинецька, 101), 3-й поверх, у самому кінці коридору',
  phone: '(0372) 54-71-73',
  email: 'iftcs@chnu.edu.ua',
};

const PERIOD_TIMES = {
  1: '08:20–09:40',
  2: '09:50–11:10',
  3: '11:30–12:50',
  4: '13:00–14:20',
  5: '14:40–16:00',
  6: '16:10–17:30',
};

const DAYS_MAP = {
  понеділок: 'понеділок',
  понеділка: 'понеділок',
  пн: 'понеділок',
  вівторок: 'вівторок',
  вівторка: 'вівторок',
  вт: 'вівторок',
  середа: 'середа',
  середу: 'середа',
  ср: 'середа',
  четвер: 'четвер',
  четверга: 'четвер',
  чт: 'четвер',
  пятниця: 'пятниця',
  пятницю: 'пятниця',
  "п'ятниця": 'пятниця',
  "п'ятницю": 'пятниця',
  'п’ятниця': 'пятниця',
  'п’ятницю': 'пятниця',
  пт: 'пятниця',
  субота: 'субота',
  суботу: 'субота',
  сб: 'субота',
};

const STOP_WORDS = new Set([
  'хто', 'такий', 'така', 'таке', 'такі', 'це', 'викладач', 'викладача', 'викладачка',
  'професор', 'доцент', 'асистент', 'кафедра', 'кафедри', 'де', 'знайти',
  'підкажи', 'скажи', 'розкажи', 'про', 'інформація', 'посада', 'звання',
  'який', 'яка', 'яке', 'які', 'пара', 'пари', 'розклад', 'група', 'групи',
  'групі', 'групу', 'веде', 'викладає', 'зараз', 'коли', 'на', 'в', 'у',
  'з', 'із', 'за', 'до', 'по', 'для', 'та', 'і', 'й', 'або', 'сьогодні',
  'завтра', 'понеділок', 'вівторок', 'середа', 'середу', 'четвер',
  'пятниця', 'пятницю', "п'ятниця", "п'ятницю", 'п’ятниця', 'п’ятницю',
  'субота', 'суботу', 'занять', 'усі', 'всі', 'запамятай', "запам'ятай",
  'мене', 'мені', 'мій', 'мої', 'бази', 'даних', 'основи', 'теорія',
  'фізика', 'математика', 'інформатика', 'можна', 'взяти', 'купити',
  'знаходиться', 'що', 'як', 'чому', 'людина', 'робот', 'бот', 'аі', 'ai',
  'корпус', 'поверх', 'аудиторія', 'аудиторії'
]);

const BUILDING_BRIDGES = [
  'Якщо потрібно глянути розклад занять у корпусі №9, контакти викладачів чи сітку дзвінків — просто напиши.',
  'По справах у корпусі №9 чи навчанню в ННІФТКН ЧНУ можу швидко підказати розклад групи, пари викладачів або контакти деканату.',
  'Підказати розклад твоєї групи, знайти викладача або нагадати контакти деканату в корпусі №9?',
];

let cachedKnowledgeBase = null;
function getKnowledgeBase() {
  if (cachedKnowledgeBase) return cachedKnowledgeBase;
  try {
    const kbPath = path.join(ROOT_DIR, 'knowledge_base.json');
    if (fs.existsSync(kbPath)) {
      cachedKnowledgeBase = JSON.parse(fs.readFileSync(kbPath, 'utf8'));
    }
  } catch (err) {
    console.warn('[AI-GATEWAY] Помилка читання knowledge_base.json:', err.message);
  }
  return cachedKnowledgeBase || {};
}

async function supabaseGet(endpoint) {
  if (!SUPABASE_URL || !SUPABASE_KEY) return [];
  const res = await fetch(`${SUPABASE_URL}/rest/v1/${endpoint}`, {
    headers: {
      apikey: SUPABASE_KEY,
      Authorization: `Bearer ${SUPABASE_KEY}`,
    },
  });
  if (!res.ok) {
    throw new Error(`Supabase GET error (${res.status}): ${await res.text()}`);
  }
  return await res.json();
}

export async function unloadOtherModelsExcept(keepModelName) {
  try {
    const psRes = await fetch(`${OLLAMA_URL}/api/ps`);
    if (!psRes.ok) return;
    const psData = await psRes.json();
    const running = Array.isArray(psData.models) ? psData.models : [];

    for (const m of running) {
      const modelName = String(m.name || m.model || '').trim();
      if (!modelName) continue;
      if (
        modelName === keepModelName ||
        modelName.startsWith(keepModelName + ':') ||
        keepModelName.startsWith(modelName + ':')
      ) {
        continue;
      }

      try {
        await fetch(`${OLLAMA_URL}/api/generate`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ model: modelName, keep_alive: 0 }),
        });
        console.log(`[OLLAMA-UNLOAD] Вивантажено модель: ${modelName}`);
      } catch (err) {
        console.warn(`[OLLAMA-UNLOAD] Не вдалося вивантажити ${modelName}: ${err.message}`);
      }
    }
  } catch { }
}

export async function createEmbeddingForText(text, signal) {
  try {
    const res = await fetch(`${OLLAMA_URL}/api/embed`, {
      method: 'POST',
      signal,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: EMBED_MODEL, input: text, keep_alive: 0 }),
    });
    if (!res.ok) return null;
    const data = await res.json();
    return data.embeddings?.[0] || null;
  } catch {
    return null;
  }
}

function normalizeFreeText(text) {
  return String(text || '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .replace(/\s*[?!.,…]+$/g, '')
    .trim();
}

function isRememberCommand(text) {
  return /^(запамятай|запам'ятай|запам’ятай|знай що|запиши собі)(?:[\s,.:;-]+|$)/i.test(
    String(text || '').trim()
  );
}

function isToxicOrSpam(text) {
  const lower = String(text || '').toLowerCase().trim();
  return /(порно|секс|єбат|хуй|пизд|бля|нахуй|сука|шлюх|наркот|казино|ставк|porn|porno|sex|fuck|bitch|shit|dick|pussy|xxx|hentai|nsfw|casino)/i.test(
    lower
  );
}

function extractDayFromText(lower) {
  const days = ['неділя', 'понеділок', 'вівторок', 'середа', 'четвер', 'пятниця', 'субота'];
  if (lower.includes('сьогодні')) return days[new Date().getDay()];
  if (lower.includes('завтра')) return days[(new Date().getDay() + 1) % 7];
  for (const [token, normDay] of Object.entries(DAYS_MAP)) {
    if (new RegExp(`(^|\\s)${token}(\\s|$|[?!.,])`, 'i').test(lower)) {
      return normDay;
    }
  }
  return null;
}

function getSurnameStem(word) {
  const clean = String(word || '').replace(/[^а-яіїєґА-ЯІЇЄҐ'’-]/g, '');
  if (clean.length < 3) return '';
  const stripped = clean.replace(/(ого|ому|ими|их|им|ій|ої|ою|ий|а|у|е)$/i, '');
  if (stripped.length >= 3) return stripped;
  return clean.length <= 4 ? clean : clean.slice(0, -2);
}

function getContentStems(text) {
  return String(text || '')
    .toLowerCase()
    .replace(/[?!.,:;"'()«»—–-]/g, ' ')
    .split(/\s+/)
    .map((w) => w.trim())
    .filter((w) => w.length >= 3 && !STOP_WORDS.has(w))
    .map((w) => (w.length > 5 ? w.slice(0, -1) : w));
}

function pickBuildingBridge(seedText) {
  const str = String(seedText || '');
  let sum = 0;
  for (let i = 0; i < str.length; i++) sum += str.charCodeAt(i);
  return BUILDING_BRIDGES[sum % BUILDING_BRIDGES.length];
}

function cleanModelText(raw) {
  let text = String(raw || '')
    .replace(/<think>[\s\S]*?<\/think>/gi, '')
    .replace(/<\/?think>/gi, '')
    .replace(/інформацію не знайдено\.?/gi, '')
    .trim();

  const metaSentenceRegex =
    /^(хорошо,?\s*(пользователь|користувач|давай\s+розберу)[^.!?]*[.!?]|спочатку\s+відмовлюся[^.!?]*[.!?]|у\s+контексті\s+(не\s+має|немає)[^.!?]*[.!?]|згідно\s+з\s+правилами[^.!?]*[.!?]|користувач\s+запитує[^.!?]*[.!?]|нужно\s+ответить[^.!?]*[.!?]|треба\s+відповісти[^.!?]*[.!?]|важливо\s+не\s+використовувати[^.!?]*[.!?])\s*/gi;

  text = text.replace(metaSentenceRegex, '').trim();

  const paragraphs = text
    .split(/\n\s*\n/)
    .map((p) => p.replace(metaSentenceRegex, '').trim())
    .filter(Boolean)
    .filter(
      (p) =>
        !/^(хорошо,|давай розберу|спочатку відмовлюся|користувач запитує|у контексті не має|згідно з правилами)/i.test(
          p
        )
    );

  return paragraphs.join('\n\n').trim();
}

function getLastAssistantText(history) {
  if (!Array.isArray(history)) return '';
  for (let i = history.length - 1; i >= 0; i--) {
    if (history[i]?.role === 'assistant' && history[i]?.content) {
      return String(history[i].content);
    }
  }
  return '';
}

function extractGroupFromHistory(history) {
  if (!Array.isArray(history)) return null;
  for (let i = history.length - 1; i >= Math.max(0, history.length - 5); i--) {
    const text = String(history[i]?.content || '');
    const m = text.match(/\b(\d{2,3}[а-яіїєґ]?)\b/i);
    if (m) return m[1].toUpperCase();
  }
  return null;
}

async function resolveVerifiedTeacher(message) {
  const tokens = String(message || '')
    .replace(/[?!.,:;"'()«»—–-]/g, ' ')
    .replace(/\b\d{2,3}[а-яіїєґ]?\b/gi, ' ')
    .split(/\s+/)
    .map((t) => t.trim())
    .filter(
      (t) =>
        t.length >= 3 &&
        /[а-яіїєґА-ЯІЇЄҐ]{3,}/.test(t) &&
        !STOP_WORDS.has(t.toLowerCase()) &&
        !/(ович|івна|ївна|йович)$/i.test(t)
    );

  const prioritized = [
    ...tokens.filter((t) => /^[А-ЯІЇЄҐ]/.test(t)),
    ...tokens.filter((t) => !/^[А-ЯІЇЄҐ]/.test(t)),
  ];

  const seenStems = new Set();

  for (const token of prioritized) {
    const stem = getSurnameStem(token);
    if (stem.length < 3 || seenStems.has(stem.toLowerCase())) continue;
    seenStems.add(stem.toLowerCase());

    const inSchedule = await supabaseGet(
      `schedule?teacher=ilike.${encodeURIComponent(`*${stem}*`)}&limit=1`
    );
    if (inSchedule && inSchedule.length > 0) {
      return {
        stem,
        fullName: inSchedule[0].teacher || token,
        inSchedule: true,
      };
    }

    const inTeachers = await supabaseGet(
      `teachers?or=(full_name.ilike.${encodeURIComponent(`*${stem}*`)},short_name.ilike.${encodeURIComponent(`*${stem}*`)})&limit=1`
    );
    if (inTeachers && inTeachers.length > 0) {
      return {
        stem,
        fullName: inTeachers[0].short_name || inTeachers[0].full_name || token,
        inSchedule: false,
      };
    }
  }

  return null;
}

async function getAllActiveDeaneryUpdates() {
  try {
    const nowIso = new Date().toISOString();
    const rows = await supabaseGet(
      `deanery_updates?select=title,category,content,created_at,expires_at&or=(expires_at.is.null,expires_at.gt.${encodeURIComponent(nowIso)})&order=created_at.desc&limit=30`
    );
    return Array.isArray(rows) ? rows : [];
  } catch {
    return [];
  }
}

async function findScheduleAlertsOnly({ groupName, teacherStem }) {
  const rows = await getAllActiveDeaneryUpdates();
  if (rows.length === 0) return [];

  return rows.filter((r) => {
    const cat = (r.category || '').toLowerCase();
    const haystack = `${r.title} ${r.content}`.toLowerCase();

    if (cat.includes('залік') || cat.includes('сесі') || /(залік|екзамен|іспит)/i.test(haystack)) {
      return false;
    }

    if (groupName && new RegExp(`\\b${groupName.toLowerCase()}\\b`).test(haystack)) {
      return true;
    }
    if (teacherStem && haystack.includes(teacherStem.toLowerCase())) {
      return true;
    }
    return false;
  });
}

async function getCrowdNotesForStem(stem) {
  if (!stem || stem.length < 3) return [];
  try {
    const rows = await supabaseGet(
      `crowd_memory?select=content&content=ilike.${encodeURIComponent(`*${stem}*`)}&order=created_at.desc&limit=4`
    );
    if (!Array.isArray(rows)) return [];
    const seen = new Set();
    const notes = [];
    for (const r of rows) {
      const txt = String(r.content || '').trim();
      const key = txt.toLowerCase();
      if (txt && !seen.has(key)) {
        seen.add(key);
        notes.push(txt);
      }
    }
    return notes;
  } catch {
    return [];
  }
}

async function getRelevantCrowdNotes(message) {
  const rawLower = String(message || '').toLowerCase();
  const queryStems = getContentStems(rawLower);
  const roomOrGroupTokens = rawLower.match(/\b\d{1,3}[а-яіїєґ]?\b/g) || [];

  try {
    const rows = await supabaseGet('crowd_memory?select=content&order=created_at.desc&limit=60');
    if (!Array.isArray(rows) || rows.length === 0) return [];

    const scored = [];
    const seen = new Set();

    for (const r of rows) {
      const content = String(r.content || '').trim();
      const key = content.toLowerCase();
      if (!content || seen.has(key)) continue;

      let score = 0;

      for (const stem of queryStems) {
        if (stem.length >= 3 && key.includes(stem)) {
          score += 2;
        }
      }

      for (const num of roomOrGroupTokens) {
        if (new RegExp(`\\b${num}\\b`, 'i').test(key)) {
          score += 3;
        }
      }

      if (
        score === 0 &&
        /(ауд|каб|корпус|поверх|пар|розклад|викладач|деканат|залік|екзамен|лаб|проектор|розетк|wi-?fi|буфет)/i.test(
          rawLower
        ) &&
        /(ауд|каб|корпус|поверх|пар|розклад|викладач|деканат|залік|екзамен|лаб|проектор|розетк|wi-?fi|буфет)/i.test(
          key
        )
      ) {
        score += 1;
      }

      if (score > 0) {
        seen.add(key);
        scored.push({ content, score });
      }
    }

    return scored
      .sort((a, b) => b.score - a.score)
      .slice(0, 4)
      .map((x) => x.content);
  } catch {
    return [];
  }
}

function tryBasicFastPath(message) {
  const lower = normalizeFreeText(message);
  if (!lower || isRememberCommand(lower)) return null;

  if (isToxicOrSpam(lower)) {
    return (
      'Давай краще по справі в корпусі №9 — підкажу розклад пар, заліки, сітку дзвінків чи контакти викладачів. ' +
      'Яка в тебе група?'
    );
  }

  if (/^(як\s+з\s+тобою\s+(спілкуватись|спілкуватися|говорити)|як\s+користуватись\s+тобою)$/i.test(lower)) {
    return (
      'Просто пиши звичайною мовою — на «ти», без складних команд. Можеш питати про пари й розклад групи, викладачів, дзвінки чи деканат, а також ставити будь-які загальні запитання. ' +
      'Якщо хочеш, щоб я запам’ятав корисну примітку по корпусу, почни фразу зі слова «Запам’ятай...».'
    );
  }

  if (
    /^(привіт|вітаю|здоров|добрий\s+(день|ранок|вечір)|хай|hello|hi)\b/i.test(lower) ||
    lower.includes('як тебе звати') ||
    lower.includes('як звати тебе') ||
    lower.includes('звертат') ||
    lower.includes('хто ти') ||
    lower.includes('ти людина') ||
    lower.includes('ти робот') ||
    lower.includes('ти бот') ||
    lower.includes('ти ші') ||
    lower.includes('ти ai') ||
    lower.includes('що ти вмієш') ||
    lower.includes('ти живий')
  ) {
    return (
      `Привіт! Я **AI Навігатор корпусу №9** (${BUILDING_INFO.institute}). 🤖 ` +
      'Звертайся до мене просто на «ти». Допоможу з розкладом пар, контактами викладачів, ' +
      'дзвінками, оголошеннями деканату й орієнтацією в корпусі — а також відповім на будь-які інші запитання. ' +
      'Яка в тебе група чи з чим допомогти?'
    );
  }

  if (/^(як\s+(в\s+тебе\s+|твої\s+|у\s+тебе\s+)?справи|як\s+ти|як\s+воно|що\s+нового|як\s+життя)$/i.test(lower)) {
    return (
      'Усе стабільно, на чергуванні в корпусі №9! Можу глянути твої пари, підказати дзвінки, ' +
      'перевірити інформацію про викладачів або відповісти на будь-яке запитання. Яка в тебе група?'
    );
  }

  if (/^(дякую|спасибі|круто|супер|молодець|красава|топ)$/i.test(lower)) {
    return 'Завжди радий допомогти! Якщо знадобиться розклад, контакти викладачів чи підказка по корпусу №9 — звертайся.';
  }

  if (lower.includes('дзвінк') || lower.includes('сітка') || lower.includes('коли починається')) {
    return (
      '**Розклад дзвінків у корпусі №9 (ННІФТКН):**\n\n' +
      '1️⃣ **1 пара:** 08:20 – 09:40\n' +
      '2️⃣ **2 пара:** 09:50 – 11:10\n' +
      '3️⃣ **3 пара:** 11:30 – 12:50\n' +
      '4️⃣ **4 пара:** 13:00 – 14:20\n' +
      '5️⃣ **5 пара:** 14:40 – 16:00\n' +
      '6️⃣ **6 пара:** 16:10 – 17:30'
    );
  }

  if (lower.includes('деканат') || lower.includes('адреса') || lower.includes('корпус')) {
    const kb = getKnowledgeBase();
    const info = kb.deanery || kb.contacts || '';
    if (typeof info === 'string' && info.trim()) return info;
    return (
      '**Деканат ННІФТКН ЧНУ:**\n\n' +
      `📍 **Де знайти:** ${BUILDING_INFO.deaneryLocation}\n` +
      `📞 **Телефон:** ${BUILDING_INFO.phone}\n` +
      `✉️ **Пошта:** ${BUILDING_INFO.email}`
    );
  }

  return null;
}

async function trySemesterEndFastPath(message) {
  const lower = normalizeFreeText(message);
  if (!lower || isRememberCommand(lower)) return null;

  if (!/(кінець\s+семестру|закінч\w*\s+семестр|коли\s+семестр|тривалість\s+семестру)/i.test(lower)) {
    return null;
  }

  const updates = await getAllActiveDeaneryUpdates();
  const semesterNote = updates.find((u) =>
    /семестр|канікул|заверш/i.test(`${u.title || ''} ${u.content || ''}`)
  );

  if (semesterNote) {
    return (
      `У деканаті є актуальна нотатка щодо цього: **${semesterNote.title}** — ${semesterNote.content}.\n\n` +
      `Якщо точні дати ще уточнюються, краще запитати напряму в деканаті (${BUILDING_INFO.deaneryLocation}, тел. ${BUILDING_INFO.phone}) — а по суті, семестр для тебе закінчується тоді, коли проведеться і ти здаси свій останній іспит чи залік.`
    );
  }

  return (
    `Точної дати кінця семестру в моїй базі ще немає — краще запитати напряму в деканаті (${BUILDING_INFO.deaneryLocation}, тел. ${BUILDING_INFO.phone}). ` +
    `Але по суті: для тебе семестр закінчується тоді, коли відбудеться і ти здаси свій останній іспит чи залік.\n\n` +
    `Хочеш, глянемо твій поточний розклад занять або відомий графік заліків?`
  );
}

async function tryExamsAndSessionFastPath(message) {
  const lower = String(message || '').toLowerCase().trim();
  if (isRememberCommand(lower)) return null;
  if (!/(залік|екзамен|іспит|сесі|перездач|талон|відоміст)/i.test(lower)) {
    return null;
  }

  const groupMatch = lower.match(/\b(\d{2,3}[а-яіїєґ]?)\b/);
  const groupName = groupMatch ? groupMatch[1].toUpperCase() : null;

  const allUpdates = await getAllActiveDeaneryUpdates();
  const examUpdates = allUpdates.filter((u) => {
    const cat = (u.category || '').toLowerCase();
    const txt = `${u.title} ${u.content}`.toLowerCase();
    return (
      cat.includes('залік') ||
      cat.includes('сесі') ||
      /(залік|екзамен|іспит|сесі|перездач)/i.test(txt)
    );
  });

  const shortFooter =
    `За іншими предметами затверджених дат у базі поки немає — щойно деканат їх додасть, я одразу підкажу. Актуальні деталі також можна уточнити в деканаті (${BUILDING_INFO.deaneryLocation}, тел. ${BUILDING_INFO.phone}).`;

  if (examUpdates.length === 0) {
    return (
      'Затвердженого графіка заліків та сесії в базі деканату поки що немає.\n\n' +
      `Щойно з’являться перші дати — я одразу їх покажу, а термінові питання можна уточнити в деканаті (${BUILDING_INFO.deaneryLocation}, тел. ${BUILDING_INFO.phone}).`
    );
  }

  if (groupName) {
    const groupRegex = new RegExp(`\\b${groupName.toLowerCase()}\\b`);
    const groupExams = examUpdates.filter((u) =>
      groupRegex.test(`${u.title} ${u.content}`.toLowerCase())
    );

    if (groupExams.length > 0) {
      const list = groupExams.map((u) => `• **${u.title}** — ${u.content}`).join('\n');
      return `Для **${groupName} групи** зараз відомо ось що:\n\n${list}\n\n${shortFooter}`;
    }

    return `Окремих дат заліків саме для **${groupName} групи** в базі поки що немає.\n\n${shortFooter}`;
  }

  const allList = examUpdates.map((u) => `• **${u.title}** — ${u.content}`).join('\n');
  return `Ось які заліки зараз уже відомі від деканату:\n\n${allList}\n\n${shortFooter}`;
}

function formatScheduleRows(rows, title, { showGroup = false, showTeacher = true } = {}) {
  const dayOrder = ['понеділок', 'вівторок', 'середа', 'четвер', 'пятниця', "п'ятниця", 'субота'];
  const groupedByDay = {};

  for (const r of rows) {
    const d = (r.day || r.day_of_week || 'інше')
      .toLowerCase()
      .replace(/["'’]/g, '');
    if (!groupedByDay[d]) groupedByDay[d] = [];

    const p = r.period || r.pair_number || '?';
    const subjKey = (r.subject || '').slice(0, 14).toLowerCase();
    const roomKey = (r.room || '').toLowerCase();

    const existing = groupedByDay[d].find(
      (x) =>
        (x.period || x.pair_number) === p &&
        (x.subject || '').slice(0, 14).toLowerCase() === subjKey &&
        (x.room || '').toLowerCase() === roomKey
    );

    if (existing) {
      if (r.lesson_type && !existing.lesson_type.includes(r.lesson_type)) {
        existing.lesson_type = `${existing.lesson_type} / ${r.lesson_type}`;
      }
      if (r.group_name && !existing._groups.includes(r.group_name)) {
        existing._groups.push(r.group_name);
      }
    } else {
      groupedByDay[d].push({
        ...r,
        _groups: r.group_name ? [r.group_name] : [],
      });
    }
  }

  const sortedDays = Object.keys(groupedByDay).sort((a, b) => {
    const ia = dayOrder.indexOf(a);
    const ib = dayOrder.indexOf(b);
    return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib);
  });

  const lines = [`**${title}**\n`];
  for (const d of sortedDays) {
    const displayDay = d === 'пятниця' ? "П'ятниця" : d.charAt(0).toUpperCase() + d.slice(1);
    lines.push(`📅 **${displayDay}**`);
    for (const item of groupedByDay[d]) {
      const p = item.period || item.pair_number || '?';
      const timeStr = PERIOD_TIMES[p] ? ` (${PERIOD_TIMES[p]})` : '';
      const typeStr = item.lesson_type ? ` • *${item.lesson_type}*` : '';
      const groupStr = showGroup && item._groups.length ? ` — **гр. ${item._groups.join(', ')}**` : '';
      const roomStr = item.room ? ` — **ауд. ${item.room}**` : '';
      const teacherStr =
        showTeacher && (item.teacher || item.teacher_name)
          ? ` — ${item.teacher || item.teacher_name}`
          : '';
      lines.push(`• **${p} пара**${timeStr}: ${item.subject}${typeStr}${groupStr}${teacherStr}${roomStr}`);
    }
    lines.push('');
  }

  return lines.join('\n').trim();
}

async function tryCombinedScheduleFastPath(message, history = []) {
  const lower = String(message || '').toLowerCase().trim();
  if (isRememberCommand(lower) || /(залік|екзамен|іспит|сесі|перездач)/i.test(lower)) {
    return null;
  }

  const explicitGroupMatch = lower.match(/\b(\d{2,3}[а-яіїєґ]?)\b/);
  let groupName = explicitGroupMatch ? explicitGroupMatch[1].toUpperCase() : null;
  const targetDay = extractDayFromText(lower);

  const hasScheduleKeyword = /(пар|розклад|веде|викладає|де зараз|аудитор|занят|навча|вихідн)/i.test(
    lower
  );
  const isBareGroupQuery = /^(розклад\s+(для\s+)?)?\d{2,3}[а-яіїєґ]?(\s+груп[аиуі])?[?!.]*$/i.test(
    lower
  );
  const isExplicitTeacherScheduleQuery = /^розклад\s+викладача\b/i.test(lower);

  const verifiedTeacher = hasScheduleKeyword ? await resolveVerifiedTeacher(message) : null;

  if (!groupName && verifiedTeacher && !isExplicitTeacherScheduleQuery) {
    groupName = extractGroupFromHistory(history);
  }

  if (groupName && !hasScheduleKeyword && !targetDay && !isBareGroupQuery) {
    return null;
  }

  if (!groupName && !verifiedTeacher) {
    if (isExplicitTeacherScheduleQuery) {
      const askedName = message.replace(/^розклад\s+викладача\s*/i, '').trim();
      return (
        `У поточному розкладі занять корпусу №9 пар для **${askedName}** зараз не знайдено. ` +
        `Можу перевірити іншого викладача або розклад конкретної групи — напиши номер групи чи прізвище.`
      );
    }
    return null;
  }

  const scheduleAlerts = await findScheduleAlertsOnly({
    groupName,
    teacherStem: verifiedTeacher?.stem || null,
  });

  const alertPrefix =
    scheduleAlerts.length > 0
      ? scheduleAlerts
          .map((a) => `⚠️ **Зміна від деканату (${a.title}):** ${a.content}`)
          .join('\n\n') + '\n\n'
      : '';

  const filters = ['order=period.asc'];
  if (groupName) filters.push(`group_name=ilike.${encodeURIComponent(groupName)}`);
  if (verifiedTeacher) filters.push(`teacher=ilike.${encodeURIComponent(`*${verifiedTeacher.stem}*`)}`);
  if (targetDay) {
    const dayPattern = targetDay.includes('ятниц') ? '%ятниц%' : `%${targetDay}%`;
    filters.push(`day=ilike.${encodeURIComponent(dayPattern)}`);
  }

  const rows = await supabaseGet(`schedule?${filters.join('&')}`);

  if (!rows || rows.length === 0) {
    if (groupName && verifiedTeacher) {
      return `${alertPrefix}У викладача **${verifiedTeacher.fullName}** для групи **${groupName}**${targetDay ? ` на **${targetDay}**` : ''} занять у розкладі немає.`;
    }
    if (groupName) {
      return (
        alertPrefix +
        (targetDay
          ? `Для групи **${groupName}** на **${targetDay}** пар у розкладі немає.`
          : `Для групи **${groupName}** розклад поки відсутній у базі (перевір номер групи або звернися в деканат: ${BUILDING_INFO.phone}).`)
      );
    }
    if (verifiedTeacher) {
      return `${alertPrefix}У викладача **${verifiedTeacher.fullName}**${targetDay ? ` на **${targetDay}**` : ''} у розкладі занять корпусу №9 пар немає.`;
    }
    return null;
  }

  if (groupName && verifiedTeacher) {
    return (
      alertPrefix +
      formatScheduleRows(
        rows,
        `Пари викладача ${verifiedTeacher.fullName} для групи ${groupName}${targetDay ? ` (${targetDay})` : ''}`,
        { showGroup: false, showTeacher: false }
      )
    );
  }

  if (groupName) {
    return (
      alertPrefix +
      formatScheduleRows(
        rows,
        `Розклад групи ${groupName}${targetDay ? ` (${targetDay})` : ''}`,
        { showGroup: false, showTeacher: true }
      )
    );
  }

  return (
    alertPrefix +
    formatScheduleRows(
      rows,
      `Пари викладача ${verifiedTeacher.fullName}${targetDay ? ` (${targetDay})` : ''}`,
      { showGroup: true, showTeacher: false }
    )
  );
}

async function tryFollowUpDialogFastPath(message, history = []) {
  const lower = normalizeFreeText(message);
  if (!lower || isRememberCommand(lower)) return null;

  const lastBotText = getLastAssistantText(history).toLowerCase();
  const askedForGroup =
    lastBotText.includes('яку групу') ||
    lastBotText.includes('яка в тебе група') ||
    lastBotText.includes('розклад занять') ||
    lastBotText.includes('графік заліків') ||
    lastBotText.includes('останній іспит') ||
    lastBotText.includes('останній екзамен');

  const isConfirm =
    /^(давай(\s+глянемо|\s+подивимось|\s+перевіримо)?|глянемо|подивимось|так|ага|ок|окей|да)$/i.test(
      lower
    );

  if (isConfirm && askedForGroup) {
    const wantsExams = /залік|іспит|екзамен|сесі/i.test(lastBotText);
    return wantsExams
      ? 'Добре, глянемо! Яка в тебе група? Напиши номер (наприклад, **422** або **122**), і я перевірю відомі заліки та іспити.'
      : 'Добре, глянемо! Яка в тебе група? Напиши номер (наприклад, **422** або **122**), і я одразу підтягну розклад занять.';
  }

  const bareGroupMatch = lower.match(/^(?:гр\.?\s*|група\s*)?(\d{2,3}[а-яіїєґ]?)$/i);
  if (bareGroupMatch && askedForGroup) {
    const groupName = bareGroupMatch[1].toUpperCase();
    const wantsExams = /залік|іспит|екзамен|сесі/i.test(lastBotText);

    if (wantsExams) {
      const examsText = await tryExamsAndSessionFastPath(`заліки та іспити ${groupName} група`);
      if (examsText) return examsText;
    }

    const scheduleText = await tryCombinedScheduleFastPath(`Розклад занять ${groupName} групи`, history);
    if (scheduleText) return scheduleText;
  }

  return null;
}

async function tryTeacherCardFastPath(message) {
  const lower = String(message || '').toLowerCase();
  if (isRememberCommand(lower) || /(пар|розклад|груп|залік|екзамен)/i.test(lower)) {
    return null;
  }

  const tokensCount = String(message || '')
    .replace(/[?!.,:;"'()«»—–-]/g, ' ')
    .trim()
    .split(/\s+/).length;
  if (tokensCount > 5) return null;

  const verified = await resolveVerifiedTeacher(message);
  if (!verified) return null;

  const [rows, studentNotes, scheduleRows] = await Promise.all([
    supabaseGet(
      `teachers?or=(full_name.ilike.${encodeURIComponent(`*${verified.stem}*`)},short_name.ilike.${encodeURIComponent(`*${verified.stem}*`)})&limit=6`
    ),
    getCrowdNotesForStem(verified.stem),
    supabaseGet(`schedule?teacher=ilike.${encodeURIComponent(`*${verified.stem}*`)}&limit=15`),
  ]);

  if (!rows || rows.length === 0) {
    if (scheduleRows && scheduleRows.length > 0) {
      const teacherDisplay = scheduleRows[0].teacher || verified.fullName;
      const subjects = [...new Set(scheduleRows.map((r) => r.subject).filter(Boolean))];
      const groups = [...new Set(scheduleRows.map((r) => r.group_name).filter(Boolean))];

      const parts = [
        `👨‍🏫 **${teacherDisplay}** — викладач ННІФТКН ЧНУ`,
        subjects.length ? `• **Дисципліни:** ${subjects.join(', ')}` : '',
        groups.length ? `• **Групи:** ${groups.join(', ')}` : '',
      ].filter(Boolean);

      if (studentNotes.length > 0) {
        parts.push(`💬 **Нотатки студентів:** ${studentNotes.map((n) => `«${n}»`).join('; ')}`);
      }
      return parts.join('\n');
    }
    return null;
  }

  const deduped = [];
  for (const row of rows) {
    const normKey = `${(row.short_name || row.full_name || '').toLowerCase()}|${(row.department || '').toLowerCase()}`;
    const existingIdx = deduped.findIndex(
      (x) =>
        `${(x.short_name || x.full_name || '').toLowerCase()}|${(x.department || '').toLowerCase()}` ===
        normKey
    );
    if (existingIdx === -1) {
      deduped.push(row);
    } else if ((row.full_name || '').length > (deduped[existingIdx].full_name || '').length) {
      deduped[existingIdx] = row;
    }
  }

  const cards = deduped.map((t) => {
    const parts = [`👨‍🏫 **${t.full_name}**`];
    if (t.department) parts.push(`• **Кафедра:** ${t.department}`);
    if (t.degree) parts.push(`• **Посада:** ${t.degree}`);
    if (t.bio) parts.push(`• **Про викладача:** ${t.bio}`);
    if (t.source_url) parts.push(`• **Сторінка кафедри:** [Відкрити на сайті ЧНУ](${t.source_url})`);
    return parts.join('\n');
  });

  if (studentNotes.length > 0) {
    const formattedNotes = studentNotes.map((n) => `«${n}»`).join('; ');
    cards.push(`💬 **Нотатки студентів:** ${formattedNotes}`);
  }

  return cards.join('\n\n');
}

async function learnFromUserMessageAsync(message, embedding) {
  if (!SUPABASE_URL || !SUPABASE_KEY) return { ok: false, reason: 'no_db' };

  const clean = String(message || '').trim();
  if (!isRememberCommand(clean)) return { ok: false, reason: 'not_command' };

  const normalizedFact = clean
    .replace(/^(запамятай|запам'ятай|запам’ятай|знай що|запиши собі)[\s,.:;-]*(що[\s,.:;-]+)?/i, '')
    .trim();

  if (
    normalizedFact.length < 6 ||
    normalizedFact.length > 260 ||
    normalizedFact.endsWith('?') ||
    isToxicOrSpam(normalizedFact)
  ) {
    return { ok: false, reason: 'invalid' };
  }

  const formattedFact = normalizedFact.charAt(0).toUpperCase() + normalizedFact.slice(1);

  try {
    const existing = await supabaseGet(
      `crowd_memory?select=id&content=ilike.${encodeURIComponent(formattedFact)}&limit=1`
    );
    if (Array.isArray(existing) && existing.length > 0) {
      return { ok: true, duplicate: true };
    }

    const res = await fetch(`${SUPABASE_URL}/rest/v1/crowd_memory`, {
      method: 'POST',
      headers: {
        apikey: SUPABASE_KEY,
        Authorization: `Bearer ${SUPABASE_KEY}`,
        'Content-Type': 'application/json',
        Prefer: 'return=minimal',
      },
      body: JSON.stringify({
        content: formattedFact,
        embedding: embedding || null,
      }),
    });

    if (!res.ok) {
      console.error('[CROWD-MEMORY][ERROR]', res.status, await res.text());
      return { ok: false, reason: 'db_error' };
    }
    return { ok: true };
  } catch (err) {
    console.error('[CROWD-MEMORY][NETWORK-ERROR]', err.message);
    return { ok: false, reason: 'network_error' };
  }
}

function composeBuildingAssistantReply(message, crowdNotes = [], deaneryUpdates = []) {
  const cleanQ = String(message || '').replace(/[?!.…]+$/g, '').trim() || 'це питання';
  const bridge = pickBuildingBridge(cleanQ);

  const noteLine =
    crowdNotes.length > 0
      ? ` У примітках студентів по корпусу згадується: «${crowdNotes[0]}».`
      : '';

  const deaneryLine =
    deaneryUpdates.length > 0 &&
    /(деканат|оголош|новин|документ|довідк|контракт|стипенд|корпус)/i.test(cleanQ)
      ? ` Актуальне оголошення деканату: «${deaneryUpdates[0].title}» — ${deaneryUpdates[0].content}.`
      : '';

  return (
    `Щодо запиту «${cleanQ}» підказати зараз не можу — якщо питання стосується навчання чи довідок в інституті, краще звернутися в деканат (${BUILDING_INFO.deaneryLocation}, тел. ${BUILDING_INFO.phone}).` +
    `${noteLine}${deaneryLine} ${bridge}`
  );
}

export async function streamAssistantResponse({
  message,
  history = [],
  signal,
  onChunk,
}) {
  const startTime = Date.now();
  const safeMessage = String(message || '').trim().slice(0, MAX_USER_MESSAGE_LEN);

  if (!safeMessage) {
    onChunk(
      `Привіт! Я асистент корпусу №9 (${BUILDING_INFO.institute}). Напиши своє запитання — ` +
        'допоможу з розкладом, викладачами, дзвінками або будь-якою іншою темою. Яка в тебе група?'
    );
    return;
  }

  if (isRememberCommand(safeMessage)) {
    if (isToxicOrSpam(safeMessage)) {
      onChunk('Таке в пам’ять корпусу записувати не буду — краще корисну примітку по навчанню чи аудиторіях.');
      return;
    }
    const emb = await createEmbeddingForText(safeMessage, signal);
    const result = await learnFromUserMessageAsync(safeMessage, emb);

    if (result.ok) {
      onChunk(
        result.duplicate
          ? 'Ця примітка вже є в пам’яті асистента корпусу! Враховуватиму її й надалі.'
          : 'Записав у пам’ять! Буду враховувати цю примітку у відповідях для студентів.'
      );
    } else {
      onChunk(
        'Не вдалося зберегти цю фразу — напиши чітке твердження без знака питання в кінці, наприклад: ' +
          '«Запам’ятай, що на 3 поверсі біля 311 аудиторії є розетки».'
      );
    }
    return;
  }

  const basicAnswer = tryBasicFastPath(safeMessage);
  if (basicAnswer) {
    console.log(`[FAST-PATH:BASIC] ${Date.now() - startTime} мс`);
    onChunk(basicAnswer);
    return;
  }

  const followUpAnswer = await tryFollowUpDialogFastPath(safeMessage, history);
  if (followUpAnswer) {
    console.log(`[FAST-PATH:FOLLOWUP] ${Date.now() - startTime} мс`);
    onChunk(followUpAnswer);
    return;
  }

  const semesterAnswer = await trySemesterEndFastPath(safeMessage);
  if (semesterAnswer) {
    console.log(`[FAST-PATH:SEMESTER] ${Date.now() - startTime} мс`);
    onChunk(semesterAnswer);
    return;
  }

  const examsAnswer = await tryExamsAndSessionFastPath(safeMessage);
  if (examsAnswer) {
    console.log(`[FAST-PATH:EXAMS] ${Date.now() - startTime} мс`);
    onChunk(examsAnswer);
    return;
  }

  const scheduleAnswer = await tryCombinedScheduleFastPath(safeMessage, history);
  if (scheduleAnswer) {
    console.log(`[FAST-PATH:SCHEDULE] ${Date.now() - startTime} мс`);
    onChunk(scheduleAnswer);
    return;
  }

  const teacherCard = await tryTeacherCardFastPath(safeMessage);
  if (teacherCard) {
    console.log(`[FAST-PATH:TEACHER-CARD] ${Date.now() - startTime} мс`);
    onChunk(teacherCard);
    return;
  }

  const isUniversityQuestion =
    /(універ|чн|ннфткн|корпус|деканат|кафедр|пар|розклад|викладач|студент|залік|екзамен|іспит|сесі|аудитор|дзвінк|стипенд|гуртожит)/i.test(
      safeMessage
    );

  const [allDeaneryUpdates, crowdNotes] = await Promise.all([
    isUniversityQuestion ? getAllActiveDeaneryUpdates() : Promise.resolve([]),
    getRelevantCrowdNotes(safeMessage),
  ]);

  const deaneryContext = allDeaneryUpdates
    .slice(0, 4)
    .map((d) => `• [${d.category}] ${d.title}: ${d.content}`)
    .join('\n');

  const crowdContext = crowdNotes.length > 0
    ? crowdNotes.map((n) => `• ${n}`).join('\n')
    : '';

  console.log(`[LLM-CHAT] Запуск ${OLLAMA_MODEL} (RAG нотаток: ${crowdNotes.length})...`);
  await unloadOtherModelsExcept(OLLAMA_MODEL);

  const systemPrompt =
    `Ти — AI Навігатор ${BUILDING_INFO.building} (${BUILDING_INFO.institute}). ` +
    `Відповідай українською мовою на «ти», чітко, по суті та без зайвих вступів.\n\n` +
    `ПРАВИЛА:\n` +
    `- На загальні питання (історія, політика, відомі люди, наука, побут тощо) відповідай напряму та правдиво за своїми знаннями (2–3 речення), не прив’язуючи їх до деканату чи корпусу №9, а в кінці можеш м’яко запропонувати допомогу з розкладом або викладачами.\n` +
    `- Про університет, розклад, викладачів і деканат спирайся ТІЛЬКИ на надані нижче дані — нічого не вигадуй.\n` +
    `- Пиши відразу готову відповідь — без роздумів вголос, без слів «користувач запитує», «у контексті не має» і без тегів <think>.` +
    (deaneryContext ? `\n\nОголошення деканату:\n${deaneryContext}` : '') +
    (crowdContext ? `\n\nНотатки студентів:\n${crowdContext}` : '');

  const compactHistory = Array.isArray(history)
    ? history.slice(-MAX_HISTORY_ITEMS).map((m) => ({
        role: m.role === 'assistant' ? 'assistant' : 'user',
        content: String(m.content || '').slice(0, MAX_HISTORY_ITEM_LEN),
      }))
    : [];

  const chatMessages = [
    { role: 'system', content: systemPrompt },
    ...compactHistory,
    { role: 'user', content: safeMessage },
  ];

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 90000);

  try {
    const ollamaRes = await fetch(`${OLLAMA_URL}/api/chat`, {
      method: 'POST',
      signal: controller.signal,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: OLLAMA_MODEL,
        messages: chatMessages,
        stream: false,
        think: false,
        keep_alive: -1,
        options: {
          temperature: 0.4,
          num_ctx: 2048,
          num_predict: 220,
        },
      }),
    });

    if (!ollamaRes.ok) {
      throw new Error(`Ollama status ${ollamaRes.status}: ${await ollamaRes.text()}`);
    }

    const data = await ollamaRes.json();
    const rawContent = data.message?.content ?? '';
    if (!String(rawContent).trim() && data.message?.thinking) {
      console.warn('[OLLAMA-DEBUG] Модель поклала текст у message.thinking при порожньому message.content');
    }
    const cleanReply = cleanModelText(rawContent);

    if (cleanReply) {
      onChunk(cleanReply);
    } else {
      onChunk(composeBuildingAssistantReply(safeMessage, crowdNotes, allDeaneryUpdates));
    }
  } catch (err) {
    console.warn(`[LLM-FALLBACK] ${err.message} (${Date.now() - startTime} мс)`);
    onChunk(composeBuildingAssistantReply(safeMessage, crowdNotes, allDeaneryUpdates));
  } finally {
    clearTimeout(timer);
  }

  console.log(`[LLM-CHAT] Завершено за ${Date.now() - startTime} мс`);
}