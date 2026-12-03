# Деплой CHNU Assistant

## Supabase

1. Створіть проєкт Supabase.
2. У SQL editor виконайте `supabase/schema.sql`.
3. Встановіть Python-залежності: `pip install requests python-dotenv`.
4. Додайте в `.env` `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY` і ключ провайдера ембеддингів.
5. Запустіть міграцію: `npm run sync:supabase`.

## Render

1. Підключіть GitHub-репозиторій у Render.
2. Render автоматично використає `render.yaml`.
3. У Environment задайте секрети `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY` і `GEMINI_API_KEY`.
4. Оберіть план із безперервною роботи́ та деплой.

Сервіс слухає `PORT`, отриманий Render. Публічний HTTPS-домен видається Render після успішного health check на `/`.

Для Docker/Railway збирайте кореневий `Dockerfile`: Railway запускає контейнер на змінній `PORT`.

## Railway

1. Створіть Service з цього репозиторію.
2. Додайте змінні середовища Supabase та LLM.
3. У Build встановіть Dockerfile.
4. У Networking згенеруйте публічний HTTPS-домен.
