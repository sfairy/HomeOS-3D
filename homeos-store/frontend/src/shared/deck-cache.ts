/** 服务状态读数（甲板）：按页面缓存上一批读数，组件重挂载时首帧直接命中。 */
export interface DeckTile {
  label: string;
  text: string;
  unit?: string;
  spark?: string;
  hook?: string;
  since?: string;
}

export const deckCache = new Map<string, DeckTile[]>();
