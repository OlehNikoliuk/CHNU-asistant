import os
import re

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
INDEX_PATH = os.path.join(BASE_DIR, "index.html")

with open(INDEX_PATH, "r", encoding="utf-8") as f:
    html = f.read()

# 1. Видаляємо стару дублюючу темну смужку під меню ("Корпус №9... (0372) 54-71-73")
html = re.sub(
    r'<(?:div|section|header)\b[^>]*>(?:(?!</(?:div|section|header)>).){0,500}?\(0372\)\s*54-71-73[\s\S]{0,200}?</(?:div|section|header)>\s*',
    "",
    html,
    count=1,
    flags=re.IGNORECASE,
)

# 2. Замінюємо рожевий емодзі 📍 на білу SVG-іконку як в оригіналі
WHITE_PIN_SVG = (
    '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" '
    'stroke="#ffffff" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">'
    '<path d="M21 10c0 7-9 13-9 13s-9-6-9-13a9 9 0 0 1 18 0z"></path>'
    '<circle cx="12" cy="10" r="3"></circle></svg>'
)
html = html.replace("📍 м.Чернівці", f"{WHITE_PIN_SVG} м.Чернівці")

# 3. Робимо заголовок у 4 рядки по центру та вирівнюємо підзаголовок як в оригіналі
PIXEL_FIX_CSS = """
<style id="chnu-pixel-fix">
  .chnu-hero-banner {
    min-height: 520px !important;
    display: flex !important;
    flex-direction: column !important;
    align-items: center !important;
    justify-content: center !important;
    text-align: center !important;
  }
  .chnu-hero-banner > * {
    max-width: 720px !important;
    margin-left: auto !important;
    margin-right: auto !important;
    text-align: center !important;
  }
  .chnu-hero-banner h1 {
    font-size: clamp(32px, 3.6vw, 48px) !important;
    line-height: 1.18 !important;
    max-width: 680px !important;
    margin: 0 auto 16px auto !important;
    text-align: center !important;
    text-shadow: 0 2px 10px rgba(0, 0, 0, 0.78), 0 0 3px rgba(0, 0, 0, 0.95) !important;
  }
  .chnu-hero-banner p {
    font-size: clamp(17px, 1.5vw, 22px) !important;
    line-height: 1.35 !important;
    max-width: 520px !important;
    margin: 0 auto !important;
    text-align: center !important;
    text-shadow: 0 1px 8px rgba(0, 0, 0, 0.85), 0 0 2px rgba(0, 0, 0, 0.95) !important;
  }
</style>
"""

html = re.sub(r'<style id="chnu-pixel-fix">[\s\S]*?</style>\s*', "", html)
html = html.replace("</head>", PIXEL_FIX_CSS + "\n</head>", 1)

with open(INDEX_PATH, "w", encoding="utf-8") as f:
    f.write(html)

print("[OK] Усі 4 відмінності виправлено!")