import * as cheerio from 'cheerio';

const ROOT_URL = 'https://ptcsi.chnu.edu.ua/';
const KAFEDRY_URL = 'https://ptcsi.chnu.edu.ua/pro-instytut/kafedry/';

const DEPARTMENT_STAFF_URLS = [
  'http://radiotech.chnu.edu.ua/staff/',
  'http://corropt.chnu.edu.ua/pro-kafedru/pratsivnyky/',
  'https://cpmot.chnu.edu.ua/pratsivnyky/',
  'https://energy.chnu.edu.ua/pro-kafedru/spivrobitnyky/',
  'https://kkn.chnu.edu.ua/',
  'https://csn.chnu.edu.ua/employees',
  'https://mpuik.chnu.edu.ua/pro-nas/spivrobitnyky/',
  'https://pzks.chnu.edu.ua/pro-nas/spivrobitnyky-kafedry/',
  'https://itcp.chnu.edu.ua/pro-kafedru/spivrobitnyky/',
  'https://generalp.chnu.edu.ua/pro-kafedru/spivrobitnyky/',
  'https://termo.chnu.edu.ua/pro-nashu-kafedru/spivrobitnyky/',
];

const INSTITUTE_BRANCHES = {
  leadership: [
    'https://ptcsi.chnu.edu.ua/pro-instytut/kerivnytstvo/',
    'https://ptcsi.chnu.edu.ua/pro-instytut/administratsiia/',
    'https://ptcsi.chnu.edu.ua/pro-instytut/',
  ],
  news: [
    'https://ptcsi.chnu.edu.ua/novyny/',
    'https://ptcsi.chnu.edu.ua/',
  ],
  structure: [
    'https://ptcsi.chnu.edu.ua/pro-instytut/kafedry/',
    'https://ptcsi.chnu.edu.ua/pro-instytut/vchena-rada/',
    'https://ptcsi.chnu.edu.ua/abituriyentu/',
  ],
};

// Короткий HTTP-кеш у пам'яті (10 хв), щоб не перевантажувати сервер університету
const pageCache = new Map();
const CACHE_TTL_MS = 10 * 60 * 1000;

async function fetchHtml(url) {
  const cached = pageCache.get(url);
  if (cached && Date.now() - cached.ts < CACHE_TTL_MS) {
    return cached.html;
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);

  try {
    const res = await fetch(url, {
      signal: controller.signal,
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) CHNU-LiveNavigator/1.0',
      },
    });
    clearTimeout(timer);
    if (!res.ok) return null;
    const html = await res.text();
    pageCache.set(url, { html, ts: Date.now() });
    return html;
  } catch {
    clearTimeout(timer);
    return null;
  }
}

/**
 * 1. Живий HTTP-пошук викладача по всіх кафедрах та керівництву
 */
export async function fetchLiveTeacherFromSite(surnameStem) {
  if (!surnameStem || surnameStem.length < 3) return null;

  const visitedTrail = [ROOT_URL, KAFEDRY_URL];
  const urlsToScan = [
    ...INSTITUTE_BRANCHES.leadership,
    ...DEPARTMENT_STAFF_URLS,
  ];

  const results = await Promise.all(
    urlsToScan.map(async (url) => {
      const html = await fetchHtml(url);
      if (!html) return null;

      const $ = cheerio.load(html);

      // Спочатку шукаємо персональне посилання (включно з випадаючим меню <nav> на kkn.chnu.edu.ua)
      let personalUrl = null;
      $('a[href]').each((_, el) => {
        if (personalUrl) return;
        const linkText = $(el).text().trim();
        const href = $(el).attr('href');
        if (
          href &&
          !href.startsWith('#') &&
          linkText.toLowerCase().includes(surnameStem.toLowerCase())
        ) {
          try {
            personalUrl = new URL(href, url).toString();
          } catch {}
        }
      });

      $('nav, header, footer, script, style').remove();
      const bodyText = $('body').text().replace(/\s+/g, ' ');

      if (!personalUrl && !bodyText.toLowerCase().includes(surnameStem.toLowerCase())) {
        return null;
      }

      let targetUrl = url;
      let targetHtml = html;
      if (personalUrl && personalUrl !== url) {
        const deepHtml = await fetchHtml(personalUrl);
        if (deepHtml) {
          targetUrl = personalUrl;
          targetHtml = deepHtml;
        }
      }

      const $target = cheerio.load(targetHtml);
      $target('nav, header, footer, script, style').remove();
      const cleanText = $target('main, article, .entry-content, .elementor-widget-container, .content, body')
        .text()
        .replace(/\s+/g, ' ')
        .trim();

      const idx = cleanText.toLowerCase().indexOf(surnameStem.toLowerCase());
      const start = Math.max(0, idx - 150);
      const snippet = idx !== -1 ? cleanText.slice(start, start + 1400) : cleanText.slice(0, 1400);

      return {
        sourceUrl: targetUrl,
        httpTrail: [...visitedTrail, url, ...(targetUrl !== url ? [targetUrl] : [])],
        liveText: snippet,
      };
    })
  );

  const hits = results.filter(Boolean);
  if (hits.length === 0) return null;

  hits.sort((a, b) => b.httpTrail.length - a.httpTrail.length);
  return hits[0];
}

/**
 * 2. Живий HTTP-обхід керівництва, структури, кафедр та новин інституту (ptcsi.chnu.edu.ua)
 */
export async function fetchLiveInstituteInfo(query) {
  const q = (query || '').toLowerCase();

  let targetUrls = [];
  if (q.includes('новин') || q.includes('поді') || q.includes('оголошен') || q.includes('актуальн') || q.includes('що нового')) {
    targetUrls = INSTITUTE_BRANCHES.news;
  } else if (q.includes('директор') || q.includes('керівництв') || q.includes('адміністрац') || q.includes('заступник')) {
    targetUrls = INSTITUTE_BRANCHES.leadership;
  } else if (q.includes('кафедр') || q.includes('вчена рада') || q.includes('вступ') || q.includes('абітурієнт') || q.includes('спеціальност') || q.includes('про інститут')) {
    targetUrls = INSTITUTE_BRANCHES.structure;
  } else {
    return null;
  }

  // Також перевіряємо динамічні гілки з меню головної сторінки ptcsi.chnu.edu.ua
  const rootHtml = await fetchHtml(ROOT_URL);
  if (rootHtml) {
    const $root = cheerio.load(rootHtml);
    const dynamicUrls = [];
    $root('a[href]').each((_, el) => {
      const text = $root(el).text().toLowerCase().trim();
      const href = $root(el).attr('href');
      if (!href || href.startsWith('#')) return;
      if (
        (q.includes('новин') && text.includes('новин')) ||
        ((q.includes('директор') || q.includes('керівництв')) && (text.includes('керівництв') || text.includes('адміністрац'))) ||
        (q.includes('вчена рада') && text.includes('вчена рада')) ||
        (q.includes('вступ') && (text.includes('абітурієнт') || text.includes('вступ')))
      ) {
        try {
          const full = new URL(href, ROOT_URL).toString();
          if (full.includes('ptcsi.chnu.edu.ua')) dynamicUrls.push(full);
        } catch {}
      }
    });
    targetUrls = [...new Set([...dynamicUrls, ...targetUrls])];
  }

  for (const url of targetUrls) {
    const html = await fetchHtml(url);
    if (!html) continue;

    const $ = cheerio.load(html);
    $('nav, header, footer, script, style').remove();

    // Якщо це сторінка новин — збираємо заголовки останніх новин з посиланнями
    if (url.includes('novyny') || url === ROOT_URL) {
      const newsItems = [];
      $('article, .news-item, .post, h2 a, h3 a, .entry-title a').each((_, el) => {
        const title = $(el).text().replace(/\s+/g, ' ').trim();
        const href = $(el).attr('href') || $(el).find('a').attr('href');
        if (title.length > 15 && href && !title.toLowerCase().includes('читати далі')) {
          try {
            const link = new URL(href, url).toString();
            newsItems.push(`• ${title} (${link})`);
          } catch {}
        }
      });
      const uniqueNews = [...new Set(newsItems)].slice(0, 8);
      if (uniqueNews.length > 0) {
        return {
          sourceUrl: url,
          liveText: `Останні новини з офіційного сайту ННІФТКН:\n${uniqueNews.join('\n')}`,
        };
      }
    }

    const cleanText = $('main, article, .entry-content, .content, body')
      .first()
      .text()
      .replace(/\s+/g, ' ')
      .trim();

    if (cleanText.length > 120) {
      return {
        sourceUrl: url,
        liveText: cleanText.slice(0, 1800),
      };
    }
  }

  return null;
}