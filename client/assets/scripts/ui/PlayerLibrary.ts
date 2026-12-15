/**
 * 跨关收藏：线索道具和个人彩蛋发现记录。
 * 关卡发现事件及结算结果更新记录；已上线目录提供未游玩关卡的彩蛋总数。
 * 存储通过 LocalStore 读写，不依赖 Cocos 或微信运行环境。
 */

import type { KeyValueStore } from './LocalStore';
import { readJson, writeJson } from './LocalStore';

/** 已上线的第六至十关彩蛋目录，未进入或结算关卡时也能显示配置总数。
 * 只提供目录，不会创建发现记录；测试与关卡 JSON 核对，避免两侧漏同步。
 */
export const LEVEL_EGG_CATALOG: Record<string, Array<{ eggId: string; title: string }>> = {
  "L06": [
    {
      "eggId": "L06_egg_model_train",
      "title": "展柜里的准点列车"
    }
  ],
  "L07": [
    {
      "eggId": "L07_egg_graduation",
      "title": "屋顶上的学士帽"
    }
  ],
  "L08": [
    {
      "eggId": "L08_egg_empty_stands",
      "title": "想象中的满场掌声"
    }
  ],
  "L09": [
    {
      "eggId": "L09_egg_binders",
      "title": "文件夹的站岗日常"
    }
  ],
  "L10": [
    {
      "eggId": "L10_egg_cat",
      "title": "书柜旁的小猫"
    }
  ]
};

export interface CollectedClue {
  itemId: string;
  name: string;
  levelId: string;
  collectedAt: number;
}

export interface EggDiscovery {
  /** `${levelId}:${title}` —— 配置里没有稳定 eggId 之前的去重键 */
  eggId: string;
  title: string;
  levelId: string;
  foundAt: number;
}

/** 关卡运行时发现彩蛋时立即写入，避免退出关卡后丢失。 */
export function recordEggDiscovery(
  library: PlayerLibrary,
  egg: { levelId: string; eggId: string; title: string },
  foundAt: number,
): PlayerLibrary {
  const existing = library.eggs.find((item) => item.levelId === egg.levelId
    && (item.eggId === egg.eggId || item.title === egg.title));
  if (existing) return library;
  return {
    ...library,
    eggs: library.eggs.concat({ eggId: egg.eggId, title: egg.title, levelId: egg.levelId, foundAt }),
  };
}

export interface PlayerLibrary {
  clues: CollectedClue[];
  eggs: EggDiscovery[];
  /** 关卡上报的彩蛋总数；展示时结合已上线目录，不依赖先通关。 */
  eggTotals: Record<string, number>;
}

/** D 的 `LevelReview.items` 里 E 用得到的字段（避免 import 关卡运行时） */
export interface CollectedItemLike {
  itemId: string;
  name: string;
  hidden?: boolean;
}

/** 关卡结算带回来的彩蛋结果。 */
export interface EggSummary {
  found: number;
  total: number;
  /** 本次新发现 / 已发现的彩蛋标题，按配置顺序 */
  titles: string[];
}

export const LIBRARY_STORAGE_KEY = 'bjg:player-library';

export function emptyLibrary(): PlayerLibrary {
  return { clues: [], eggs: [], eggTotals: {} };
}

export function mergePlayerLibraries(local: PlayerLibrary, remote: PlayerLibrary): PlayerLibrary {
  const clues = local.clues.slice();
  for (const clue of remote.clues) {
    if (!clues.some((item) => item.levelId === clue.levelId && item.itemId === clue.itemId)) clues.push(clue);
  }
  const eggs = local.eggs.slice();
  for (const egg of remote.eggs) {
    if (!eggs.some((item) => item.levelId === egg.levelId && (item.eggId === egg.eggId || item.title === egg.title))) eggs.push(egg);
  }
  const eggTotals = { ...local.eggTotals };
  for (const levelId of Object.keys(remote.eggTotals)) {
    eggTotals[levelId] = Math.max(eggTotals[levelId] || 0, remote.eggTotals[levelId]);
  }
  return { clues, eggs, eggTotals };
}

/**
 * 把一次通关的战利品并进图鉴。
 *
 * **hidden 的道具不收**：那是关卡内部的中间件（第 2 关「已归位碎片」），
 * 玩家从没在背包里见过，收进图鉴只会让人困惑。
 */
export function mergeCollectedClues(
  library: PlayerLibrary,
  levelId: string,
  items: CollectedItemLike[],
  collectedAt: number,
): PlayerLibrary {
  const existing = new Set(library.clues.map((clue) => clue.itemId));
  const added: CollectedClue[] = [];
  for (const item of items) {
    if (!item || !item.itemId || item.hidden) continue;
    if (existing.has(item.itemId)) continue;
    existing.add(item.itemId);
    added.push({
      itemId: item.itemId,
      name: item.name || item.itemId,
      levelId,
      collectedAt,
    });
  }
  if (added.length === 0) return library;
  return { ...library, clues: library.clues.concat(added) };
}

/**
 * 把一次结算里的彩蛋结果并进图鉴。
 *
 * `summary` 为 undefined / total 为 0 时原样返回 —— D 还没配彩蛋的关不会被
 * 画成「0/0」，地图和结算页据此显示「本关暂未配置」。
 */
export function mergeEggDiscoveries(
  library: PlayerLibrary,
  levelId: string,
  summary: EggSummary | undefined,
  foundAt: number,
): PlayerLibrary {
  if (!summary || !Number.isFinite(summary.total) || summary.total <= 0) return library;
  const titles = Array.isArray(summary.titles) ? summary.titles.filter((title) => typeof title === 'string' && title.trim() !== '') : [];
  const existing = new Set(library.eggs.map((egg) => egg.eggId));
  const added: EggDiscovery[] = [];
  for (const title of titles) {
    const eggId = levelId + ':' + title;
    if (existing.has(eggId) || library.eggs.some((egg) => egg.levelId === levelId && egg.title === title)) continue;
    existing.add(eggId);
    added.push({ eggId, title, levelId, foundAt });
  }
  const eggTotals = { ...library.eggTotals, [levelId]: Math.max(library.eggTotals[levelId] || 0, Math.floor(summary.total)) };
  const eggs = added.length > 0 ? library.eggs.concat(added) : library.eggs;
  if (added.length === 0 && eggTotals[levelId] === library.eggTotals[levelId]) return library;
  return { ...library, eggs, eggTotals };
}

export function countDiscoveredEggs(library: PlayerLibrary, levelId: string): number {
  return library.eggs.filter((egg) => egg.levelId === levelId).length;
}

export function eggTotalForLevel(library: PlayerLibrary, levelId: string): number {
  const total = library.eggTotals[levelId];
  const reported = typeof total === 'number' && Number.isFinite(total) && total > 0 ? total : 0;
  return Math.max(reported, (LEVEL_EGG_CATALOG[levelId] ?? []).length);
}

export function cluesForLevel(library: PlayerLibrary, levelId: string): CollectedClue[] {
  return library.clues.filter((clue) => clue.levelId === levelId);
}

/** 读本地缓存。任何脏数据都退成空图鉴，不让页面因为一条旧记录起不来。 */
export function libraryFromUnknown(raw: unknown): PlayerLibrary {
  if (!raw || typeof raw !== 'object') return emptyLibrary();
  const source = raw as Partial<PlayerLibrary>;
  const clues = Array.isArray(source.clues)
    ? source.clues.filter(isCollectedClue).map((clue) => ({ ...clue }))
    : [];
  const eggs = Array.isArray(source.eggs)
    ? source.eggs.filter(isEggDiscovery).map((egg) => ({ ...egg }))
    : [];
  const eggTotals: Record<string, number> = {};
  if (source.eggTotals && typeof source.eggTotals === 'object') {
    for (const levelId of Object.keys(source.eggTotals)) {
      const total = source.eggTotals[levelId];
      if (typeof total === 'number' && Number.isFinite(total) && total > 0) eggTotals[levelId] = Math.floor(total);
    }
  }
  return { clues, eggs, eggTotals };
}

export function loadPlayerLibrary(store: KeyValueStore): PlayerLibrary {
  return libraryFromUnknown(readJson(store, LIBRARY_STORAGE_KEY));
}

export function savePlayerLibrary(store: KeyValueStore, library: PlayerLibrary): void {
  writeJson(store, LIBRARY_STORAGE_KEY, library);
}

function isCollectedClue(value: unknown): value is CollectedClue {
  if (!value || typeof value !== 'object') return false;
  const clue = value as Partial<CollectedClue>;
  return typeof clue.itemId === 'string' && clue.itemId !== ''
    && typeof clue.name === 'string'
    && typeof clue.levelId === 'string'
    && typeof clue.collectedAt === 'number';
}

function isEggDiscovery(value: unknown): value is EggDiscovery {
  if (!value || typeof value !== 'object') return false;
  const egg = value as Partial<EggDiscovery>;
  return typeof egg.eggId === 'string' && egg.eggId !== ''
    && typeof egg.title === 'string'
    && typeof egg.levelId === 'string'
    && typeof egg.foundAt === 'number';
}
