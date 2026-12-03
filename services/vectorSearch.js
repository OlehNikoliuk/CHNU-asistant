import fs from 'fs';
import path from 'path';

const OLLAMA_BASE_URL = (process.env.OLLAMA_BASE_URL || 'http://127.0.0.1:11434').replace(/\/$/, '');
export const OLLAMA_EMBED_MODEL = process.env.OLLAMA_EMBED_MODEL || 'nomic-embed-text';

export async function generateOllamaEmbedding(text) {
  const response = await fetch(`${OLLAMA_BASE_URL}/api/embed`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: OLLAMA_EMBED_MODEL,
      input: String(text || '').slice(0, 8000),
    }),
  });
  if (!response.ok) {
    throw new Error(`Ollama embedding HTTP ${response.status}: ${await response.text()}`);
  }
  const data = await response.json();
  const embedding = data.embeddings?.[0];
  if (!Array.isArray(embedding) || embedding.length !== 768) {
    throw new Error(`Ollama embedding must contain 768 dimensions, received ${embedding?.length ?? 0}`);
  }
  return embedding;
}

function tokenize(text) {
  return String(text)
    .toLowerCase()
    .replace(/[^а-яіїєґa-z0-9\s]/gi, ' ')
    .split(/\s+/)
    .filter((word) => word.length > 1);
}

function loadKnowledgeBase() {
  const file = path.resolve(process.cwd(), 'knowledge_base.json');
  if (!fs.existsSync(file)) return {};
  return JSON.parse(fs.readFileSync(file, 'utf-8'));
}

export function searchKnowledgeBase(userQuery) {
  const kb = loadKnowledgeBase();
  const queryLower = String(userQuery).toLower();
  const queryTokens = new Set(tokenize(userQuery));
  const results = [];

  if (/(дзвін|пара починається|час пар|коли пара)/i.test(queryLower)) {
    results.push({
      type: 'calls_schedule',
      title: 'Розклад дзвінків факультету',
      data: kb.commonInfo?.calls || null,
    });
  }

  if (/(корпус|адреса|де знаходиться|сторожинецька)/i.test(queryLower)) {
    results.push({
      type: 'buildings',
      title: 'Адреси корпусів',
      data: kb.commonInfo?.buildings || [],
    });
  }

  const teachers = kb.teachers;
  const teacherEntries = Array.isArray(teachers)
    ? Object.assign({}, ...teachers.map((entry) => entry?.teachers || {}))
    : teachers || {};

  for (const [key, teacher] of Object.entries(teacherEntries)) {
    if (!teacher || typeof teacher !== 'object') continue;
    const haystack = `${key} ${teacher.fullName || ''}`.toLower();
    if (tokenize(haystack).some((token) => queryTokens.has(token))) {
      results.push({
        type: 'teacher_info',
        id: key,
        fullName: teacher.fullName || key,
        department: teacher.department || null,
        position: teacher.position || null,
        subjects: teacher.subjects || [],
      });
      break;
    }
  }

  return results.length ? results : null;
}
