import os
import json
import hashlib
import requests
from pathlib import Path
from dotenv import load_dotenv

# Завантажуємо .env з перезаписом системних змінних та очищенням пробілів
load_dotenv(override=True)

SUPABASE_URL = os.getenv("SUPABASE_URL", "").strip().rstrip("/")
SUPABASE_KEY = os.getenv("SUPABASE_SERVICE_ROLE_KEY", "").strip()
OLLAMA_URL = os.getenv("OLLAMA_BASE_URL", "http://127.0.0.1:11434").strip().rstrip("/")
EMBED_MODEL = os.getenv("OLLAMA_EMBED_MODEL", "nomic-embed-text").strip()

BASE_DIR = Path(__file__).resolve().parent.parent

if not SUPABASE_URL or not SUPABASE_KEY:
    raise RuntimeError("Помилка: SUPABASE_URL або SUPABASE_SERVICE_ROLE_KEY не знайдено у .env")

# Перевірка, що в ключі немає кирилиці чи сміття (захист від UnicodeEncodeError)
try:
    SUPABASE_KEY.encode("latin-1")
except UnicodeEncodeError:
    raise RuntimeError("Помилка: У SUPABASE_SERVICE_ROLE_KEY є кириличні символи! Перевір файл .env.")

HEADERS = {
    "apikey": SUPABASE_KEY,
    "Authorization": f"Bearer {SUPABASE_KEY}",
    "Content-Type": "application/json",
    "Prefer": "resolution=merge-duplicates,return=minimal",
}


def make_id(prefix: str, raw: str) -> str:
    digest = hashlib.md5(raw.encode("utf-8")).hexdigest()[:16]
    return f"{prefix}_{digest}"


def get_embedding(text: str) -> list[float]:
    """Генерує вектор розмірності 768 через локальну Ollama."""
    clean_text = " ".join(text.split())[:4000]
    resp = requests.post(
        f"{OLLAMA_URL}/api/embed",
        json={
            "model": EMBED_MODEL,
            "input": clean_text,
            "keep_alive": -1,
        },
        timeout=180,
    )
    resp.raise_for_status()
    data = resp.json()
    embeddings = data.get("embeddings") or []
    if not embeddings:
        raise ValueError(f"Ollama не повернула ембеддінг для тексту: {clean_text[:60]}...")
    return embeddings[0]


def supabase_upsert(table: str, rows: list[dict], chunk_size: int = 50):
    """Заливає дані в Supabase порціями з автоматичним оновленням дублікатів."""
    if not rows:
        print(f"[SKIP] {table}: немає даних для завантаження.")
        return

    for i in range(0, len(rows), chunk_size):
        batch = rows[i : i + chunk_size]
        resp = requests.post(
            f"{SUPABASE_URL}/rest/v1/{table}",
            headers=HEADERS,
            json=batch,
            timeout=60,
        )
        if not resp.ok:
            raise RuntimeError(f"Помилка Supabase [{table}] ({resp.status_code}): {resp.text}")

    print(f"[OK] {table}: успішно синхронізовано {len(rows)} записів.")


def load_json_if_exists(filename: str):
    path = BASE_DIR / filename
    if not path.exists():
        return None
    with open(path, "r", encoding="utf-8") as f:
        return json.load(f)


def sync_teachers():
    """Синхронізація викладачів із teachers_directory.json або knowledge_base.json."""
    raw_teachers = load_json_if_exists("teachers_directory.json")
    kb_data = load_json_if_exists("knowledge_base.json")

    teachers_map = {}

    if isinstance(raw_teachers, list):
        for item in raw_teachers:
            name = (item.get("full_name") or item.get("name") or "").strip()
            if name:
                teachers_map[name] = item
    elif isinstance(raw_teachers, dict):
        for name, item in raw_teachers.items():
            if isinstance(item, dict):
                item.setdefault("full_name", name)
                teachers_map[name] = item

    if isinstance(kb_data, dict) and isinstance(kb_data.get("teachers"), list):
        for item in kb_data["teachers"]:
            name = (item.get("full_name") or item.get("name") or "").strip()
            if name and name not in teachers_map:
                teachers_map[name] = item

    if not teachers_map:
        print("[WARN] Не знайдено викладачів у JSON-файлах.")
        return

    rows = []
    total = len(teachers_map)
    print(f"[INFO] Генерація векторів для {total} викладачів...")

    for idx, (full_name, info) in enumerate(teachers_map.items(), 1):
        short_name = (info.get("short_name") or "").strip()
        if not short_name:
            parts = full_name.split()
            if len(parts) >= 3:
                short_name = f"{parts[0]} {parts[1][0]}.{parts[2][0]}."
            else:
                short_name = full_name

        department = (info.get("department") or "Кафедра не вказана").strip()
        institute = (info.get("institute") or "ННІФТКН ЧНУ ім. Ю. Федьковича").strip()
        degree = (info.get("degree") or info.get("position") or "").strip()
        bio = (info.get("bio") or info.get("description") or "").strip()
        source_url = (info.get("url") or info.get("source_url") or "").strip()

        profile_text = (
            f"Викладач: {full_name} ({short_name}). "
            f"Інститут: {institute}. Кафедра: {department}. "
            f"Посада/ступінь: {degree}. {bio}"
        ).strip()

        embedding = get_embedding(profile_text)

        rows.append({
            "id": make_id("tch", full_name),
            "full_name": full_name,
            "short_name": short_name,
            "department": department,
            "institute": institute,
            "degree": degree,
            "bio": bio,
            "source_url": source_url,
            "embedding": embedding,
        })

        if idx % 10 == 0 or idx == total:
            print(f"   Оброблено викладачів: {idx}/{total}")

    supabase_upsert("teachers", rows)


def sync_schedule():
    """Синхронізація розкладу із заповненням обох варіантів колонок (для SQL-роутера server.js)."""
    raw_schedule = load_json_if_exists("schedule_2026.json") or load_json_if_exists("schedule.json")
    if not isinstance(raw_schedule, list):
        print("[WARN] Файл розкладу не знайдено або має некоректний формат.")
        return

    rows_dict = {}
    for item in raw_schedule:
        day = str(item.get("day", "")).strip().lower()
        period = int(item.get("period", 0))
        group_name = str(item.get("group", "")).strip()
        subject = str(item.get("subject", "")).strip()
        teacher = str(item.get("teacher", "")).strip()
        room = str(item.get("room", "")).strip()
        lesson_type = str(item.get("type", "")).strip()
        teachers_list = item.get("teachers_list") or ([teacher] if teacher else [])

        if not day or not group_name or not subject:
            continue

        unique_key = f"{group_name}|{day}|{period}|{subject}|{room}"
        row_id = make_id("sch", unique_key)

        rows_dict[row_id] = {
            "id": row_id,
            "group_name": group_name,
            "day": day,
            "day_of_week": day,
            "period": period,
            "pair_number": period,
            "subject": subject,
            "teacher": teacher,
            "teacher_name": teacher,
            "teachers_list": teachers_list,
            "room": room,
            "lesson_type": lesson_type,
        }

    supabase_upsert("schedule", list(rows_dict.values()))


def sync_knowledge():
    """Синхронізація загальних знань (деканат, дзвінки, інститут) у knowledge_chunks."""
    kb_data = load_json_if_exists("knowledge_base.json")
    md_path = BASE_DIR / "nniftkn_knowledge.md"

    chunks = []

    if isinstance(kb_data, dict):
        for key, val in kb_data.items():
            if key == "teachers":
                continue
            text_block = json.dumps(val, ensure_ascii=False) if isinstance(val, (dict, list)) else str(val)
            if len(text_block.strip()) > 20:
                chunks.append((f"kb_{key}", text_block.strip()))

    if md_path.exists():
        md_text = md_path.read_text(encoding="utf-8")
        paragraphs = [p.strip() for p in md_text.split("\n\n") if len(p.strip()) > 40]
        for idx, para in enumerate(paragraphs):
            chunks.append((f"md_{idx}", para))

    if not chunks:
        print("[SKIP] Немає текстових фрагментів для knowledge_chunks.")
        return

    rows = []
    print(f"[INFO] Генерація векторів для {len(chunks)} фрагментів знань...")
    for source_tag, content in chunks:
        embedding = get_embedding(content)
        rows.append({
            "id": make_id("knw", f"{source_tag}:{content[:80]}"),
            "source": source_tag,
            "content": content,
            "embedding": embedding,
        })

    supabase_upsert("knowledge_chunks", rows)


if __name__ == "__main__":
    print("=== Старт синхронізації даних ЧНУ в Supabase ===")
    sync_teachers()
    sync_schedule()
    sync_knowledge()
    print("=== Синхронізацію завершено успішно! ===")