import { runLiveContentSync } from '../scripts/sync_live_content.js';

let isSyncRunning = false;
let lastSyncResult = null;
let lastSyncAt = null;
let dailyTimer = null;

export function getSyncStatus() {
  return {
    isRunning: isSyncRunning,
    lastSyncAt,
    lastSyncResult,
  };
}

export async function triggerManualSync() {
  if (isSyncRunning) {
    return {
      status: 'already_running',
      message: 'Синхронізація вже виконується у фоні.',
    };
  }

  isSyncRunning = true;
  try {
    const result = await runLiveContentSync();
    lastSyncAt = new Date().toISOString();
    lastSyncResult = { ok: true, ...result };
    return {
      status: 'completed',
      lastSyncAt,
      result,
    };
  } catch (err) {
    lastSyncAt = new Date().toISOString();
    lastSyncResult = { ok: false, error: err.message };
    console.error('[SCHEDULER][ERROR] Помилка фонової синхронізації:', err);
    return {
      status: 'failed',
      error: err.message,
    };
  } finally {
    isSyncRunning = false;
  }
}

/**
 * Запускає щоденну автоматичну перевірку сайтів кафедр ЧНУ о 04:00 ранку.
 */
export function startDailyScheduler({ targetHour = 4, targetMinute = 0 } = {}) {
  if (dailyTimer) {
    clearTimeout(dailyTimer);
  }

  const scheduleNextRun = () => {
    const now = new Date();
    const next = new Date(now);
    next.setHours(targetHour, targetMinute, 0, 0);

    if (next <= now) {
      next.setDate(next.getDate() + 1);
    }

    const delayMs = next.getTime() - now.getTime();
    console.log(
      `[SCHEDULER] Наступне автооновлення бази викладачів заплановано на ${next.toLocaleString('uk-UA')}`
    );

    dailyTimer = setTimeout(async () => {
      await triggerManualSync();
      scheduleNextRun();
    }, delayMs);

    // Дозволяє процесу коректно завершуватись при зупинці сервера
    if (typeof dailyTimer.unref === 'function') {
      dailyTimer.unref();
    }
  };

  scheduleNextRun();
}