/** 服务状态读数（甲板）：按页面缓存上一批读数，组件重挂载时首帧直接命中。 */
export interface DeckTile {
  label: string;
  text: string;
  unit?: string;
  spark?: string;
  hook?: string;
  since?: string;
}

interface DeckCacheEntry {
  tiles: DeckTile[];
  fetchedAt: number;
}

/** 甲板读数带 TTL：过期后先用缓存渲染，再后台刷新一次。 */
export const DECK_CACHE_TTL_MS = 60_000;
/** 最多缓存几个页面的甲板，防止长期运行后无界增长。 */
const DECK_CACHE_MAX_PAGES = 16;

export const deckCache = new Map<string, DeckCacheEntry>();

export function getDeckCache(page: string): DeckTile[] | null {
  const entry = deckCache.get(page);
  return entry ? entry.tiles : null;
}

export function isDeckCacheFresh(page: string, now = Date.now()): boolean {
  const entry = deckCache.get(page);
  return Boolean(entry && now - entry.fetchedAt < DECK_CACHE_TTL_MS);
}

export function setDeckCache(page: string, tiles: DeckTile[], now = Date.now()): void {
  // 重新插入放到末尾：Map 的插入顺序即最近刷新顺序。
  deckCache.delete(page);
  deckCache.set(page, { tiles, fetchedAt: now });
  while (deckCache.size > DECK_CACHE_MAX_PAGES) {
    const oldest = deckCache.keys().next().value;
    if (oldest === undefined) break;
    deckCache.delete(oldest);
  }
}

export function clearDeckCache(page?: string): void {
  if (page) deckCache.delete(page);
  else deckCache.clear();
}
