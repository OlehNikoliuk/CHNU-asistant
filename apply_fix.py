import os
import subprocess

BASE_DIR = os.path.dirname(os.path.abspath(__file__))

AI_GATEWAY_CODE = r"""import fs from 'fs';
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

const STOP_WORDS = new Set([
  'хто', 'такий', 'така', 'таке', 'такі', 'це', 'викладач', 'викладачка',
  'професор', 'доцент', 'асистент', 'кафедра', 'кафедри', 'де', 'знайти',
  'підкажи', 'скажи', 'розкажи', 'про', 'інформація', 'посада', 'звання',
  'який', 'яка', 'яке', 'які', 'пара', 'пари', 'розклад', 'група', 'групи',
  'групі', 'групу', 'веде', 'викладає', 'зараз', 'коли', 'на', 'в', 'у',
  'з', 'із', 'за', 'до', 'по', 'для', 'та', 'і', 'й', 'або', 'сьогодні',
  'завтра', 'понеділок', 'вівторок', 'середа', 'середу', 'четвер',
  'пятниця', 'пятницю', "п'ятниця", "п'ятницю", 'субота', 'суботу',
  'занять', 'усі', 'всі', 'запамятай', "запам'ятай", 'мене', 'мені', 'мій', 'мої',
  'бази', 'даних', 'основи', 'теорія', 'фізика', 'математика', 'інформатика',
  'можна', 'взяти', 'купити', 'знаходиться', 'таке', 'що', 'як', 'чому'
]);

const DAYS_MAP = {
  понеділок: 'понеділок', понеділка: 'понеділок', пн: 'понеділок',
  вівторок: 'вівторок', вівторка: 'вівторок', вт: 'вівторок',
  середа: 'середа', середу: 'середа', ср: 'середа',
  четвер: 'четвер', четверга: 'четвер', чт: 'четвер',
  пятниця: 'пятниця', пятницю: 'пятниця', "п'ятниця": 'пятниця', "п'ятницю": 'пятниця', пт: 'пятниця',
  субота: 'субота', суботу: 'субота', сб: 'субота',
};

const PERIOD_TIMES = {
  1: '08:20–09:40',
  2: '09:50–11:10',
  3: '11:30–12:50',
  4: '13:00–14:20',
  5: '14:40–16:00',
  6: '16:10–17:30',
};

async function supabaseGet(endpoint) {
  const res = await fetch(`${SUPABASE_URL}/rest/v1/${endpoint}`, {
    headers: {
      apikey: SUPABASE_KEY,
      Authorization: `Bearer ${SUPABASE_KEY}`,
    },
  });
  if (!res.ok) throw new Error(`Supabase GET error (${res.status}): ${await res.text()}`);
  return await res.json();
}

async function supabaseRpc(fnName, payload) {
  try {
    const res = await fetch(`${SUPABASE_URL}/rest/v1/rpc/${fnName}`, {
      method: 'POST',
      headers: {
        apikey: SUPABASE_KEY,
        Authorization: `Bearer ${SUPABASE_KEY}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(payload),
    });
    return res.ok ? await res.json() : [];
  } catch {
    return [];
  }
}

export async function createEmbeddingForText(text, signal) {
  try {
    const res = await fetch(`${OLLAMA_URL}/api/embed`, {
      method: 'POST',
      signal,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: EMBED_MODEL, input: text, keep_alive: -1 }),
    });
    if (!res.ok) return null;
    const data = await res.json();
    return data.embeddings?.[0] || null;
  } catch {
    return null;
  }
}

function isRememberCommand(text) {
  return /^(запамятай|запам'ятай|знай що|запиши собі)(?:[\s,.:;-]+|$)/i.test(text.trim());
}

function extractDayFromText(lower) {
  const days = ['неділя', 'понеділок', 'вівторок', 'середа', 'четвер', 'пятниця', 'субота'];
  if (lower.includes('сьогодні')) return days[new Date().getDay()];
  if (lower.includes('завтра')) return days[(new Date().getDay() + 1) % 7];
  for (const [token, normDay] of Object.entries(DAYS_MAP)) {
    if (new RegExp(`(^|\\s)${token}(\\s|$|[?!.,])`, 'i').test(lower)) return normDay;
  }
  return null;
}

function getSurnameStem(word) {
  const clean = word.replace(/[^а-яіїєґА-ЯІЇЄҐ'’-]/g, '');
  if (clean.length < 3) return '';
  const stripped = clean.replace(/(ого|ому|ими|их|им|ій|ої|ою|ий|а|у|е)$/i, '');
  if (stripped.length >= 3) return stripped;
  return clean.length <= 4 ? clean : clean.slice(0, -2);
}

function getContentStems(text) {
  return text
    .toLowerCase()
    .replace(/[?!.,:;"'()«»—–-]/g, ' ')
    .split(/\s+/)
    .map((w) => w.trim())
    .filter((w) => w.length >= 4 && !STOP_WORDS.has(w))
    .map((w) => (w.length > 5 ? w.slice(0, -1) : w));
}

async function resolveVerifiedTeacher(message) {
  const tokens = message
    .replace(/[?!.,:;"'()«»—–-]/g, ' ')
    .replace(/\b\d{2,3}[а-яіїєґ]?\b/gi, ' ')
    .split(/\s+/)
    .map((t) => t.trim())
    .filter(
      (t) =>
        t.length >= 3 &&
        /[а-яіїєґА-ЯІЇЄҐ]{3,}/.test(t) &&
        !STOP_WORDS.has(t.toLowerCase())
    );

  const sorted = tokens.sort((a, b) => b.length - a.length);

  for (const token of sorted) {
    const stem = getSurnameStem(token);
    if (stem.length < 3) continue;

    const found = await supabaseGet(
      `schedule?teacher=ilike.${encodeURIComponent(`${stem}*`)}&limit=1`
    );
    if (found && found.length > 0) {
      return {
        stem,
        fullName: found[0].teacher || token,
      };
    }
  }

  return null;
}

function extractGroupFromHistory(history) {
  if (!Array.isArray(history)) return null;
  for (let i = history.length - 1; i >= Math.max(0, history.length - 4); i--) {
    const text = String(history[i]?.content || '');
    const m = text.match(/\b(\d{2,3}[а-яіїєґ]?)\b/i);
    if (m) return m[1].toUpperCase();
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

async function tryExamsAndSessionFastPath(message) {
  const lower = message.toLowerCase().trim();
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
    'По інших предметах дат ще немає — щойно деканат їх затвердить, я одразу підкажу. Якщо горить прямо зараз, заглянь у деканат (корпус №9, 3-й поверх, кінець коридору або тел. (0372) 54-71-73).';

  if (examUpdates.length === 0) {
    return (
      'Поки що деканат ще не виклав графік заліків та сесії.\n\n' +
      'Щойно з’являться перші дати — я одразу їх знатиму, або можеш уточнити напряму в деканаті (корпус №9, 3-й поверх, кінець коридору, тел. (0372) 54-71-73).'
    );
  }

  if (groupName) {
    const groupRegex = new RegExp(`\\b${groupName.toLowerCase()}\\b`);
    const groupExams = examUpdates.filter((u) =>
      groupRegex.test(`${u.title} ${u.content}`.toLowerCase())
    );

    if (groupExams.length > 0) {
      const list = groupExams
        .map((u) => `• **${u.title}** — ${u.content}`)
        .join('\n');

      return (
        `Для **${groupName} групи** зараз відомо ось що:\n\n` +
        `${list}\n\n` +
        shortFooter
      );
    }

    return (
      `Саме для **${groupName} групи** дат заліків поки що немає в базі.\n\n` +
      shortFooter
    );
  }

  const allList = examUpdates
    .map((u) => `• **${u.title}** — ${u.content}`)
    .join('\n');

  return (
    `Ось які заліки зараз уже відомі від деканату:\n\n` +
    `${allList}\n\n` +
    shortFooter
  );
}

function isToxicOrSpam(text) {
  const lower = text.toLowerCase().trim();
  return /(порно|секс|єбат|хуй|пизд|бля|нахуй|сука|шлюх|наркот|казино|ставк|porn|porno|sex|fuck|bitch|shit|dick|pussy|xxx|hentai|nsfw|casino)/i.test(
    lower
  );
}

function tryBasicFastPath(message) {
  const lower = message.toLowerCase().trim();
  if (isRememberCommand(lower)) return null;

  if (isToxicOrSpam(lower)) {
    return 'Давай краще по справі — підкажу розклад пар, заліки чи контакти викладачів. Яка в тебе група?';
  }

  if (
    /^(привіт|вітаю|здоров|добрий\s+(день|ранок|вечір)|хай|hello|hi)\b/i.test(lower) ||
    lower.includes('як тебе звати') ||
    lower.includes('як до тебе звертатись') ||
    lower.includes('хто ти') ||
    lower.includes('що ти вмієш') ||
    lower.includes('ти живий')
  ) {
    return 'Привіт! Я **AI Навігатор ННІФТКН** — спілкуйся зі мною просто на «ти». Підкажу твій розклад, пари викладачів, дзвінки або свіжі новини з деканату. Що цікавить?';
  }

  if (/^(як\s+(в\s+тебе\s+|твої\s+)?справи|як\s+ти|що\s+нового|як\s+життя)\??$/i.test(lower)) {
    return 'Усе супер, на зв’язку 24/7! Тобі глянути пари чи підказати щось по навчанню?';
  }

  if (/^(дякую|спасибі|круто|супер|молодець|красава|топ)[!.]*$/i.test(lower)) {
    return 'Нема за що! Звертайся, якщо ще щось знадобиться.';
  }

  if (lower.includes('дзвінк') || lower.includes('сітка') || lower.includes('коли починається')) {
    return (
      '**Розклад дзвінків ННІФТКН:**\n\n' +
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
      '📍 **Де знайти:** Корпус №9 (вул. Сторожинецька, 101), 3-й поверх, у самому кінці коридору\n' +
      '📞 **Телефон:** (0372) 54-71-73\n' +
      '✉️ **Пошта:** iftcs@chnu.edu.ua'
    );
  }

  return null;
}

function formatScheduleRows(rows, title, { showGroup = false, showTeacher = true } = {}) {
  const dayOrder = ['понеділок', 'вівторок', 'середа', 'четвер', 'пятниця', "п'ятниця", 'субота'];
  const groupedByDay = {};

  for (const r of rows) {
    const d = (r.day || r.day_of_week || 'інше').toLowerCase().replace("п'ятниця", 'пятниця');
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
  const lower = message.toLowerCase().trim();
  if (isRememberCommand(lower) || /(залік|екзамен|іспит|сесі|перездач)/i.test(lower)) return null;

  const explicitGroupMatch = lower.match(/\b(\d{2,3}[а-яіїєґ]?)\b/);
  let groupName = explicitGroupMatch ? explicitGroupMatch[1].toUpperCase() : null;
  const targetDay = extractDayFromText(lower);

  const hasScheduleKeyword = /(пар|розклад|веде|викладає|де зараз|аудитор|занят|навча|вихідн)/i.test(lower);
  const isBareGroupQuery = /^(розклад\s+(для\s+)?)?\d{2,3}[а-яіїєґ]?(\s+груп[аиуі])?[?!.]*$/i.test(lower);

  const verifiedTeacher = hasScheduleKeyword ? await resolveVerifiedTeacher(message) : null;

  if (!groupName && verifiedTeacher) {
    groupName = extractGroupFromHistory(history);
  }

  if (groupName && !hasScheduleKeyword && !targetDay && !isBareGroupQuery) {
    return null;
  }

  if (!groupName && !verifiedTeacher) return null;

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
  if (verifiedTeacher) filters.push(`teacher=ilike.${encodeURIComponent(`${verifiedTeacher.stem}*`)}`);
  if (targetDay) filters.push(`day=ilike.${encodeURIComponent(`%${targetDay.replace("'", '')}%`)}`);

  const rows = await supabaseGet(`schedule?${filters.join('&')}`);

  if (!rows || rows.length === 0) {
    if (groupName && verifiedTeacher) {
      return `${alertPrefix}У викладача **${verifiedTeacher.fullName}** для групи **${groupName}**${targetDay ? ` на **${targetDay}**` : ''} пар немає.`;
    }
    if (groupName) {
      return (
        alertPrefix +
        (targetDay
          ? `Для групи **${groupName}** на **${targetDay}** пар у розкладі немає.`
          : `Для групи **${groupName}** розклад поки відсутній (перевір номер групи, наприклад **422** або **121**).`)
      );
    }
    if (verifiedTeacher && targetDay) {
      return `${alertPrefix}У викладача **${verifiedTeacher.fullName}** на **${targetDay}** пар у розкладі немає.`;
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

async function tryTeacherCardFastPath(message) {
  const lower = message.toLowerCase();
  if (isRememberCommand(lower) || /(пар|розклад|груп|залік|екзамен)/i.test(lower)) return null;

  const tokensCount = message.replace(/[?!.,:;"'()«»—–-]/g, ' ').trim().split(/\s+/).length;
  if (tokensCount > 4) return null;

  const verified = await resolveVerifiedTeacher(message);
  if (!verified) return null;

  const rows = await supabaseGet(
    `teachers?or=(full_name.ilike.${encodeURIComponent(verified.stem)}*,short_name.ilike.${encodeURIComponent(verified.stem)}*)&limit=6`
  );

  if (!rows || rows.length === 0) return null;

  const deduped = [];
  for (const row of rows) {
    const normKey = `${(row.short_name || row.full_name || '').toLowerCase()}|${(row.department || '').toLowerCase()}`;
    const existingIdx = deduped.findIndex(
      (x) => `${(x.short_name || x.full_name || '').toLowerCase()}|${(x.department || '').toLowerCase()}` === normKey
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

  return cards.join('\n\n');
}

async function tryCrowdMemoryFastPath(message) {
  const queryStems = getContentStems(message);
  if (queryStems.length === 0) return null;

  try {
    const rows = await supabaseGet('crowd_memory?select=content&order=created_at.desc&limit=30');
    if (!Array.isArray(rows) || rows.length === 0) return null;

    let bestMatch = null;
    let bestScore = 0;

    for (const r of rows) {
      const content = String(r.content || '').trim();
      if (!content) continue;
      const lowerContent = content.toLowerCase();
      let score = 0;
      for (const stem of queryStems) {
        if (lowerContent.includes(stem)) score += 1;
      }
      if (score > bestScore) {
        bestScore = score;
        bestMatch = content;
      }
    }

    if (bestMatch && bestScore >= 1) {
      return `За підказками студентів у базі знань: **${bestMatch}**.`;
    }
  } catch {
    return null;
  }
  return null;
}

async function learnFromUserMessageAsync(message, embedding) {
  if (!SUPABASE_URL || !SUPABASE_KEY) return false;
  const clean = message.trim();
  if (clean.length < 8 || clean.length > 500 || isToxicOrSpam(clean)) return false;

  const isExplicitTeach = isRememberCommand(clean);
  const words = clean.split(/\s+/).filter((w) => w.length >= 2);
  const isStatement = !clean.endsWith('?') && !/^хто\b/i.test(clean) && words.length >= 3;
  if (!isExplicitTeach && !isStatement) return false;

  const normalizedFact = clean
    .replace(/^(запамятай|запам'ятай|знай що|запиши собі)[\s,.:;-]*/i, '')
    .trim();
  if (normalizedFact.length < 5 || isToxicOrSpam(normalizedFact)) return false;

  try {
    const res = await fetch(`${SUPABASE_URL}/rest/v1/crowd_memory`, {
      method: 'POST',
      headers: {
        apikey: SUPABASE_KEY,
        Authorization: `Bearer ${SUPABASE_KEY}`,
        'Content-Type': 'application/json',
        Prefer: 'return=minimal',
      },
      body: JSON.stringify({
        content: normalizedFact,
        embedding: embedding || null,
      }),
    });
    if (!res.ok) {
      console.error('[CROWD-MEMORY][ERROR]', res.status, await res.text());
      return false;
    }
    return true;
  } catch (err) {
    console.error('[CROWD-MEMORY][NETWORK-ERROR]', err.message);
    return false;
  }
}

async function retrieveAllKnowledgeContext(queryText, signal) {
  const embedding = await createEmbeddingForText(queryText, signal);
  const allDeaneryUpdates = await getAllActiveDeaneryUpdates();

  const deaneryList = allDeaneryUpdates.map(
    (d) => `[${d.category}] ${d.title}: ${d.content}`
  );

  let recentCrowd = [];
  try {
    const rows = await supabaseGet('crowd_memory?select=content&order=created_at.desc&limit=10');
    if (Array.isArray(rows)) recentCrowd = rows.map((r) => r.content).filter(Boolean);
  } catch {}

  if (!embedding) {
    return { deanery: deaneryList, official: [], crowd: recentCrowd };
  }

  await learnFromUserMessageAsync(queryText, embedding);

  const [officialChunks, crowdChunks] = await Promise.all([
    supabaseRpc('match_knowledge_chunks', {
      query_embedding: embedding,
      match_threshold: 0.35,
      match_count: 3,
    }),
    supabaseRpc('match_crowd_memory', {
      query_embedding: embedding,
      match_threshold: 0.32,
      match_count: 4,
    }),
  ]);

  const vecCrowd = Array.isArray(crowdChunks) ? crowdChunks.map((c) => c.content).filter(Boolean) : [];
  const mergedCrowd = Array.from(new Set([...vecCrowd, ...recentCrowd])).slice(0, 8);

  return {
    deanery: deaneryList,
    official: Array.isArray(officialChunks) ? officialChunks.map((c) => c.content).filter(Boolean) : [],
    crowd: mergedCrowd,
  };
}

function stripThinkingMonologue(raw) {
  if (!raw) return '';
  const closeIdx = raw.indexOf('</think>');
  if (closeIdx !== -1) {
    return raw.slice(closeIdx + 8).trim();
  }
  return raw.replace(/<think>[\s\S]*?(<\/think>|$)/gi, '').trim();
}

export async function streamAssistantResponse({
  message,
  history = [],
  signal,
  onChunk,
}) {
  const startTime = Date.now();

  if (isRememberCommand(message)) {
    if (isToxicOrSpam(message)) {
      onChunk('Таке запам’ятовувати не буду — напиши щось адекватне.');
      return;
    }
    const emb = await createEmbeddingForText(message, signal);
    const saved = await learnFromUserMessageAsync(message, emb);
    onChunk(
      saved
        ? 'Запам’ятав! Врахую це в наступних підказках для студентів.'
        : 'Не вдалося записати в Supabase — перевір консоль сервера.'
    );
    return;
  }

  const basicAnswer = tryBasicFastPath(message);
  if (basicAnswer) {
    console.log(`[FAST-PATH:BASIC] ${Date.now() - startTime} мс`);
    onChunk(basicAnswer);
    return;
  }

  const examsAnswer = await tryExamsAndSessionFastPath(message);
  if (examsAnswer) {
    console.log(`[FAST-PATH:EXAMS] ${Date.now() - startTime} мс`);
    onChunk(examsAnswer);
    return;
  }

  const scheduleAnswer = await tryCombinedScheduleFastPath(message, history);
  if (scheduleAnswer) {
    console.log(`[FAST-PATH:SCHEDULE] ${Date.now() - startTime} мс`);
    onChunk(scheduleAnswer);
    return;
  }

  const teacherCard = await tryTeacherCardFastPath(message);
  if (teacherCard) {
    console.log(`[FAST-PATH:TEACHER-CARD] ${Date.now() - startTime} мс`);
    onChunk(teacherCard);
    return;
  }

  const crowdAnswer = await tryCrowdMemoryFastPath(message);
  if (crowdAnswer) {
    console.log(`[FAST-PATH:CROWD-MEMORY] ${Date.now() - startTime} мс`);
    onChunk(crowdAnswer);
    return;
  }

  const { deanery, official, crowd } = await retrieveAllKnowledgeContext(message, signal);

  console.log(
    `[LLM-RESPONSE] Запуск ${OLLAMA_MODEL} (деканат: ${deanery.length}, офіційних: ${official.length}, студентських: ${crowd.length})...`
  );

  const systemPrompt =
    '/no_think\n' +
    'Ти — AI Навігатор ННІФТКН ЧНУ, живий і дружній помічник студентів. ' +
    'Відповідай ОДРАЗУ фінальним текстом природною українською мовою без англійських слів і без внутрішніх роздумів. Ніколи не називай університет «школою».';

  const messages = [{ role: 'system', content: systemPrompt }];

  if (Array.isArray(history) && history.length > 0) {
    for (const h of history.slice(-4)) {
      if (h?.role && h?.content && !String(h.content).includes("Помилка зв'язку")) {
        messages.push({ role: h.role, content: String(h.content) });
      }
    }
  }

  const contextParts = [];
  if (deanery.length > 0) {
    contextParts.push(`Оновлення з панелі деканату:\n${deanery.join('\n')}`);
  }
  if (official.length > 0) {
    contextParts.push(`Офіційна інформація ННІФТКН ЧНУ:\n${official.join('\n---\n')}`);
  }
  if (crowd.length > 0) {
    contextParts.push(`Нотатки від студентів:\n${crowd.join('\n---\n')}`);
  }

  const userContent =
    contextParts.length > 0
      ? `${contextParts.join('\n\n')}\n\nЗапитання студента: ${message}`
      : message;

  messages.push({ role: 'user', content: userContent });

  const timeoutSignal = AbortSignal.timeout(20000);
  const combinedSignal = signal
    ? AbortSignal.any([signal, timeoutSignal])
    : timeoutSignal;

  const ollamaRes = await fetch(`${OLLAMA_URL}/api/chat`, {
    method: 'POST',
    signal: combinedSignal,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: OLLAMA_MODEL,
      messages,
      stream: true,
      think: false,
      keep_alive: -1,
      options: {
        temperature: 0.5,
        num_predict: 400,
      },
    }),
  });

  if (!ollamaRes.ok || !ollamaRes.body) {
    const errText = await ollamaRes.text().catch(() => '');
    throw new Error(`Ollama chat error (${ollamaRes.status}): ${errText}`);
  }

  const decoder = new TextDecoder();
  let lineBuffer = '';
  let fullContent = '';
  let streamedLen = 0;

  for await (const chunk of ollamaRes.body) {
    if (combinedSignal.aborted) break;
    lineBuffer += decoder.decode(chunk, { stream: true });
    const lines = lineBuffer.split('\n');
    lineBuffer = lines.pop() || '';

    for (const line of lines) {
      if (!line.trim()) continue;
      try {
        const parsed = JSON.parse(line);
        const token = parsed.message?.content || '';
        if (!token) continue;

        fullContent += token;
        const cleanNow = stripThinkingMonologue(fullContent);
        if (cleanNow.length > streamedLen) {
          onChunk(cleanNow.slice(streamedLen));
          streamedLen = cleanNow.length;
        }
      } catch {}
    }
  }

  if (!combinedSignal.aborted && streamedLen === 0) {
    onChunk('Наразі за цим питанням точних даних у базі немає — уточни або звернися в деканат ННІФТКН (корпус №9, 3-й поверх).');
  }

  console.log(`[LLM-RESPONSE] Завершено за ${Date.now() - startTime} мс`);
}
"""

target_path = os.path.join(BASE_DIR, "services", "aiGateway.js")
with open(target_path, "w", encoding="utf-8") as f:
    f.write(AI_GATEWAY_CODE.strip() + "\n")

print(f"[OK] Файл успішно перезаписано: {target_path}")

try:
    subprocess.run(["taskkill", "/F", "/IM", "node.exe"], capture_output=True)
    print("[OK] Старі процеси node.exe зупинено.")
except Exception as e:
    print(f"[INFO] taskkill: {e}")

print("\nТепер просто запусти в терміналі: node server.js")