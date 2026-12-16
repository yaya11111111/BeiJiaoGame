/**
 * 关卡运行时状态机。
 * 通过事件通知状态变化，不直接操作 Cocos 节点；界面渲染由 LevelView 负责。
 * 本文件不导入引擎模块，只保存规则、背包、场景和进度。
 *
 * 建议按下面的顺序阅读，与 LevelView.ts 文件头的界面流程对照：
 * ① 进入关卡：LevelView.mount() 创建本类 → constructor() 建索引、初始化视角和场景。
 *    有存档时接 restoreSnapshot()；没有存档时使用配置中的初始场景和开场文字。
 * ② 首次显示：LevelView 订阅事件后调用 getState() → applyState() → renderView()。
 * ③ 玩家操作：界面 onHotspotClick() → click()，按热点类型进入导航、查看、拾取或使用分支。
 *    输入装置继续走 useItem()/useCode()/useForm()/useChoice() → completeUse() → succeedUse()。
 * ④ 推进场景：goToScene() 或 revealFrom() 更新可见内容 → emitState() → 界面 applyState()。
 *    配有 gotoSceneAfter 的揭示动画由界面播完后调用 goToScene()，此处不抢先换图。
 * ⑤ 推进时间：LevelView.update() 每帧调用 tick()；第七关同时推进 TrainRuntime 的列车状态。
 * ⑥ 结束本轮：答案正确或操作通关 → succeed()；超时或次数耗尽 → fail()。
 *    界面收到结果后负责展示和上报，再经 notifyFinish() 把 getReview() 交给挂载层。
 * ⑦ 离开或重玩：挂载层负责页面导航和卸载；本类 reset() 只重置当前关，不跳下一关。
 *    getReview().nextLevelId 仅提供下一关编号，是否进入由外层页面决定。
 *
 * 如果要找某个机关操作后具体跳到哪张场景图，继续查看对应的 resources/configs/level.XX.json：
 * 导航目标看热点 gotoScene；动画后跳转看 revealOverlay.gotoSceneAfter；后继机关看 revealsNode。
 * 返回目标看场景 backScene；持有特定道具后的自动跳转看场景 redirectWhen。
 * 这些字段决定关卡内容，本文件的 goToScene()/emitState() 负责执行并通知界面。
 */

import type { ServerScore } from '../common/CloudApi';
import { Emitter, type Unsubscribe } from '../common/Emitter';
import { setToArray } from '../common/Collections';
import type {
  EggConfig,
  HotspotConfig,
  InputSpec,
  ItemConfig,
  LevelConfig,
  PlayMode,
  PuzzleAnswer,
  SceneConfig,
  SubmittedAnswer,
  ViewId,
} from '../common/LevelTypes';
import { buildIndex, nextLevelId, type LevelIndex } from '../common/LevelConfig';
import { TrainRuntime, parseTrainSnapshot, type TrainCommand, type TrainSnapshot, type TrainModel } from './TrainRuntime';
import { trainRouteDuration } from './TrainRoute';

const DEFAULT_MAX_ATTEMPTS = 3;
const DUO_RESULT_WAIT_SEC = 3;

/** 稳定的小字符串哈希。随机彩蛋靠 `seed + 关卡 + 节点` 保证双人结果一致 */
function hashString(value: string): number {
  let hash = 2166136261;
  for (let i = 0; i < value.length; i += 1) {
    hash ^= value.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

/** 把 `requiresItem` 归一成数组（写字符串 = 一件，写数组 = 这几件都得有） */
function requiredItemsOf(hotspot: HotspotConfig): string[] {
  if (typeof hotspot.requiresItem === 'string') return [hotspot.requiresItem];
  return hotspot.requiresItem ?? [];
}

/** 统一道具配置格式：将字符串形式转换为 `{ name }` 对象 */
function itemConfigOf(items: LevelConfig['items'], itemId: string): ItemConfig | undefined {
  const raw = items ? items[itemId] : undefined;
  if (raw === undefined) return undefined;
  return typeof raw === 'string' ? { name: raw } : raw;
}

/** 提交的答案和配置里的答案形状是否一致（数组 vs 对象） */
function shapeMatches(candidate: SubmittedAnswer, expected: PuzzleAnswer): boolean {
  return Array.isArray(candidate) === Array.isArray(expected);
}

/**
 * 判定。
 * - 数组：长度相同且逐位相等，顺序敏感。例如，密码 241 与 142 判定为不同答案。
 * - 对象：键集合相同且对应值相等，顺序无关。例如，表单字段的填写顺序不影响判定结果。
 */
function isAnswerCorrect(candidate: SubmittedAnswer, expected: PuzzleAnswer): boolean {
  if (Array.isArray(expected)) {
    if (!Array.isArray(candidate)) return false;
    return candidate.length === expected.length && candidate.every((v, i) => v === expected[i]);
  }
  if (Array.isArray(candidate)) return false;

  const expectedKeys = Object.keys(expected);
  if (Object.keys(candidate).length !== expectedKeys.length) return false;
  return expectedKeys.every((key) => candidate[key] === expected[key]);
}

export type LevelStatus = 'playing' | 'success' | 'failed';

export type FailureReason = 'attempts-exhausted' | 'timeout';

export interface InventoryItem {
  /** 仅视图翻面时使用，不写入存档或作为物品名称。 */
  faceText?: string;
  itemId: string;
  /** 道具显示名称，取自配置的 items；界面使用该名称而非 itemId。 */
  name: string;
  /** 道具来源热点，用于结算页的线索回顾。 */
  fromNodeId: string;
  /** 图标 key（配置里配了才有）。背包格子上画它 */
  iconKey?: string;
  /** 图标在原图中的局部区域，保留原始素材不另切图。 */
  iconRect?: [number, number, number, number];
  /** 一句话说明（配置里配了才有）。背包里选中它时显示 */
  desc?: string;
  /** 只在程序内部流转、**不进背包面板**（第 2 关的已归位碎片） */
  hidden?: boolean;
}

/** rect 仍是原图坐标，换算在 LevelView 做 */
export interface HotspotRuntime {
  nodeId: string;
  placeholderLabel?: string;
  rect: [number, number, number, number];
  /** 直接引用配置里的联合类型，加新动作时不会漏改这里 */
  action: HotspotConfig['action'];
  enabled: boolean;
  done: boolean;
}

export interface LevelViewModel {
  train?: TrainModel;
  levelId: string;
  chapterId: string;
  title: string;
  currentView: ViewId;
  canSwitchView: boolean;
  assetKey: string;
  /**
   * 当前**场景** id（写了 `scenes` 的视角才有；单场景视角是 null）。
   * 界面靠它判断要不要重画背景—— 视角没变、场景变了，背景一样得换。
   */
  sceneId: string | null;
  /** 当前场景配的返回目标；null = 没有返回出口（不显示返回按钮） */
  backSceneId: string | null;
  hotspots: HotspotRuntime[];
  inventory: InventoryItem[];
  /** 背包里当前选中的道具 id（没选是 null）。左下角背包面板高亮它 */
  selectedItemId: string | null;
  status: LevelStatus;
  awaitingResult: boolean;
  attemptsLeft: number;
  timeLeftSec: number | null;
  /** 答错惩罚的剩余秒数。0 表示现在可以提交 */
  cooldownLeftSec: number;
  /** 界面该画什么输入控件。不含答案 */
  input: InputSpec;
  hints: string[];
  hintsRemaining: number;
  lastLine: string | null;
}

export type ClickResult =
  | { ok: true; effect: 'picked'; itemId: string }
  | { ok: true; effect: 'inspected'; text: string | null }
  | { ok: true; effect: 'submitted'; correct: boolean }
  /** 点了一个面板类关卡的提交热点：该弹出关卡自己的输入面板了 */
  | { ok: true; effect: 'input-ready'; nodeId: string }
  | { ok: true; effect: 'form-ready'; nodeId: string; spec: InputSpec }
  /**
   * 点了一个 `goto` 热点：切了场景（第 2 关点岔路 / 往前走）。
   * `moved=false` 表示目标场景就是当前场景（配置写重了）—— 仍然算成功，
   * 界面不用为它单开一条点了没反应的分支
   */
  | { ok: true; effect: 'scene-changed'; sceneId: string | null; moved: boolean }
  /**
   * 点了一个 use 热点：该弹输入面板了。
   * `useInput` 说弹哪个（密码 → 数字键盘，道具 → 背包列表），
   * **不带 acceptedItems / code 本身** —— 那等于把答案摆在界面上。
   */
  | {
      ok: true;
      effect: 'use-ready';
      nodeId: string;
      useInput: 'code' | 'choice';
      digitCount: number;
      /** useInput 为 'choice' 时，现场摆着的那几个选项。**不含哪个对** */
      choices: string[];
      /** 打开面板时显示的那句话。场景里装置长得像的时候，这是唯一的区分 */
      prompt: string;
    }
  | {
      ok: false;
      reason: 'unknown-node' | 'not-visible' | 'already-done' | 'locked' | 'cooldown';
    }
  /** 道具使用成功，produced 为新产物，供界面选择特写图。 */
  | { ok: true; effect: 'used'; nodeId: string; produced: string[] }
  /** 走到了道具门，但背包里还没选中东西 —— 把 prompt 说出来让玩家去挑 */
  | { ok: false; reason: 'no-item-selected'; text: string }
  /** 选中的那件东西这个装置不收。软拒绝（红章/蓝章的辨析就靠这句 rejectText） */
  | { ok: false; reason: 'rejected' }
  /**
   * 缺道具，点不动。`text` 是配置里 `requireText` 那句话 ——
   * 界面拿它当提示语；没配就是 undefined，界面退回通用的还差点东西。
   */
  | { ok: false; reason: 'missing-item'; text?: string };

export type UseFailReason =
  | 'unknown-node'
  /** 这个热点不是 use、不在当前视角，或者用错了输入方式（该输密码却给了道具） */
  | 'not-usable'
  | 'already-done'
  /** 背包里没有这件道具，或者要消耗的道具不齐 */
  | 'missing-item'
  /** 挑错了道具 / 输错了密码。**默认是软拒绝**；密码门配了 wrongCooldownSec 才附带冷却 */
  | 'rejected'
  /** 还在冷却期（密码门输错的冷却，或答题答错的冷却），这次操作不收 */
  | 'cooldown'
  | 'locked';

export type UseResult = { ok: true; produced: string[] } | { ok: false; reason: UseFailReason };

/** 发现一枚彩蛋。外层拿它做不等通关就上报（C 的 `library.add`） */
export interface EggFound {
  levelId: string;
  eggId: string;
  title: string;
  /** 触发它的热点。视图按它找 `EggConfig.overlay` 播发现效果 */
  nodeId: string;
  /** 随机二选一彩蛋的结果：'note' / 'character'（L03 正门） */
  variant?: string;
}

/** 彩蛋累计汇总，包含 knownEggIds 中的历史发现；未传历史记录时仅统计本局。 */
export interface EggSummary {
  found: number;
  total: number;
  /** 已发现的彩蛋标题，按配置顺序 */
  titles: string[];
}

/**
 * 局内存档快照，使用 itemId/nodeId 保存逻辑状态，服务端原样存取。
 * 不保存临时选中态、提示进度和冷却状态。
 */
export interface LevelProgressSnapshot {
  train?: TrainSnapshot;
  /** 背包中的 itemId 列表，元素顺序与答案提交顺序一致，不应排序。 */
  inventory: string[];
  /** 已揭示的 nodeId */
  revealed: string[];
  /** 已经做完的 pickup / use 热点 nodeId（对应运行时的 consumed） */
  doneHotspots: string[];
  /** 答错次数（对应运行时的 attempts） */
  wrongCount: number;
  /** 当前场景 id；单场景视角是空字符串 */
  stage: string;
  /** 每个视角各自在哪个场景（单场景视角是 null） */
  views: Record<ViewId, string | null>;
  /** 本局已触发的彩蛋，旧存档可缺省 */
  activeEggIds?: string[];
}

/** 外层结算与退出所需的数据，由 getReview() 统一构建。 */
export interface LevelReview extends ServerScore {
  levelId: string;
  title: string;
  /** 'success' 通关 / 'failed' 失败 / 'playing' 还没结束（结算页不该在此时显示） */
  status: LevelStatus;
  elapsedSec: number;
  /** 当前背包里剩余的道具。 */
  items: InventoryItem[];
  /** 本局获得过的可见道具，包含已消耗的道具，按 itemId 去重。 */
  collectedItems: { itemId: string; name: string }[];
  /** 成功后可进入的下一关；未通关或已是最后一关时为 null。 */
  nextLevelId: string | null;
  /** 本次成功解锁的地图节点；未通关时为空。 */
  unlockedNodeIds: string[];
  /** 失败原因。只有 status === 'failed' 时才有 */
  failureReason?: FailureReason;
  /** 本关彩蛋汇总。配置了彩蛋的关才有（没配置的关不出现，E 显示暂无） */
  eggs?: EggSummary;
  /**
   * 局内快照。**中途退出时 E 拿它调 `save.write`**（FR-15）；
   * 通关时也有，但服务端会自动清存档，用不上。
   */
  progress: LevelProgressSnapshot;
}

/**
 * 同步结构性操作，不包含对方线索正文。
 * 按 seq 回放消耗与产出，避免直接合并背包集合导致已消耗道具重新出现。
 */
export type LevelSyncEvent =
  | { type: 'routeBook'; viewId: ViewId; fragments: string[]; assembled: number; active: boolean; collected?: string[] }
  | { type: 'train'; snapshot: TrainSnapshot }
  | { type: 'pickup'; nodeId: string; itemIds: string[] }
  | { type: 'use'; nodeId: string; consumed: string[]; produced: string[] }
  | { type: 'reveal'; nodeId: string }
  | { type: 'scene'; viewId: ViewId; sceneId: string }
  | { type: 'result'; status: LevelStatus; elapsedSec?: number; failureReason?: FailureReason };

/** 某个 use 热点操作成功（本地和远端都会发）。视图拿它播成功动画 */
export interface HotspotUsedEvent {
  nodeId: string;
  viewId: ViewId;
  consumed: string[];
  produced: string[];
}

export interface LevelEvents {
  'view:changed': { viewId: ViewId };
  'inventory:changed': { inventory: InventoryItem[] };
  /** 本地拾取、合成或远端同步实际入包的可见物品；读档不触发。 */
  'item:obtained': { item: InventoryItem };
  /** 本地发生了一件该广播给对面的操作。双人同步层订阅它去 publish（单人时没人收） */
  'sync:out': LevelSyncEvent;
  'hotspot:revealed': { nodeId: string; viewId: ViewId };
  'line:shown': { text: string };
  'hint:unlocked': { index: number; text: string };
  /** cooldownSec > 0 表示这次答错触发了惩罚，适配层要显示倒计时 */
  'answer:wrong': { attemptsLeft: number; cooldownSec: number };
  'level:success': { progress: string[]; elapsedSec: number; source: 'local' | 'remote' };
  'level:failed': { reason: FailureReason; elapsedSec: number };
  /** 某个 use 热点操作成功。**本地和远端都会发**，视图只在这里播一次动画 */
  'hotspot:used': HotspotUsedEvent;
  /** 发现时立即通知外层，无需等待通关；图鉴按 eggId 幂等记录，新局仍可触发场景效果。 */
  'egg:found': EggFound;
  /** 任何状态变化后都会发一次，适配层可以直接订阅它做整体重绘 */
  'state:changed': LevelViewModel;
}

export interface LevelRuntimeOptions {
  mode: PlayMode;
  /** duo 模式下由服务端指派，默认 'A' */
  initialView?: ViewId;
  /** 双人统一开局时，资源加载期间已经流逝的秒数。 */
  initialElapsedSec?: number;
  /**
   * 恢复存档时的局内快照（C 的 `save.load` → `mine`）。
   * 和 `initialElapsedSec` 一起用：用时走 `initialElapsedSec`，状态走这里。
   */
  restore?: LevelProgressSnapshot;
  /** 历史彩蛋 ID，仅用于累计汇总；本局效果可重新触发。省略时仅统计本局。 */
  knownEggIds?: string[];
  /**
   * 随机彩蛋的种子。双人传 roomCode（两端一致），单人传本局随机串。
   * 不传就退回 levelId（同一关每次都一样）。
   */
  seed?: string;
}

export class LevelRuntime {
  private train: TrainRuntime | null = null;
  private readonly config: LevelConfig;
  private readonly index: LevelIndex;
  private readonly mode: PlayMode;
  private readonly emitter = new Emitter<LevelEvents>();

  private readonly initialView: ViewId;
  private currentView: ViewId;

  /** 按视角分别保存当前场景，切换视角后仍保留各自位置；单场景为 null。 */
  private scenes: Record<ViewId, string | null> = { A: null, B: null };

  /** 用数组而不是 Set —— 顺序就是提交答案的顺序 */
  private inventory: InventoryItem[] = [];
  private readonly collectedItemIds = new Set<string>();
  /** 当前选中道具；被消耗时清空，可重复使用的工具保留选中状态。 */
  private selectedItemId: string | null = null;
  private readonly revealed = new Set<string>();
  private readonly consumed = new Set<string>();

  /** 玩家累计发现的彩蛋 id，用于结算和图鉴 */
  private readonly discoveredEggs = new Set<string>();
  /** 本局触发的彩蛋，重玩时清空，用于场景表现 */
  private readonly activeEggs = new Set<string>();
  /** nodeId → 彩蛋。配置校验保证一个热点最多一枚 */
  private readonly eggByNode = new Map<string, EggConfig>();

  private status: LevelStatus = 'playing';
  private attempts = 0;
  /** 失败原因。只有 status === 'failed' 时非空，`reset()` 清掉 */
  private failureReason: FailureReason | null = null;
  private timeoutWait: { remainingSec: number; peerTimedOut: boolean } | null = null;
  /** 随机彩蛋的种子（双人用 roomCode） */
  private readonly seed: string;
  private elapsedSec = 0;
  private serverScore: ServerScore = {};
  private runGeneration = 0;
  private hintsUnlocked = 0;
  private lastActivitySec = 0;
  private consecutiveWrong = 0;
  private lastLine: string | null = null;
  /**
   * 答错惩罚的解锁时刻，用 elapsedSec 表示（不是 Date.now）。
   * 用同一根时间轴，单测里只要 tick(10) 就能跳过惩罚，不用等真实时间。
   */
  private cooldownUntilSec = 0;

  /**
   * 正在应用对面的操作。期间 `sync:out` 一律不发 —— 否则对面的事件会被
   * 原样再广播回去，两边来回弹，房间事件表几秒钟就爆了。
   */
  private applyingRemote = false;

  /** 广播一条要同步给对面视角的操作。单人模式下没人订阅，等于空转 */
  private emitSync(event: LevelSyncEvent): void {
    if (this.applyingRemote) return;
    this.emitter.emit('sync:out', event);
  }

  /**
   * 流程①：由 LevelView.mount() 调用，先建立配置索引，再初始化双视角场景。
   * 恢复局内快照在最后执行，使存档覆盖初始值；这里只初始化，不通知界面。
   * 下一步回到 LevelView.mount() 安装监听器，再由 getState() 提供首屏数据。
   */
  constructor(config: LevelConfig, options: LevelRuntimeOptions) {
    this.config = config;
    this.index = buildIndex(config);
    this.mode = options.mode;
    this.seed = options.seed ?? config.levelId;
    this.initialView = options.initialView ?? 'A';
    this.currentView = this.initialView;
    this.elapsedSec = Math.max(0, options.initialElapsedSec ?? 0);
    this.lastActivitySec = this.elapsedSec;
    this.lastLine = options.restore ? null : config.openingText ?? null;

    for (const egg of config.eggs ?? []) {
      this.eggByNode.set(egg.nodeId, egg);
    }
    // 之前已经发现过的只入集合、不发事件 —— 那是别的局的事，重发会让 E 再上报一次
    for (const eggId of options.knownEggIds ?? []) {
      if (this.eggIdExists(eggId)) this.discoveredEggs.add(eggId);
    }

    this.resetScenes();
    if (config.mechanic === 'campusTrain') this.train = new TrainRuntime();
    if (options.restore) this.restoreSnapshot(options.restore);
  }

  /** 每个视角回到自己的初始场景（进关卡、以及再来一次都走这里） */
  private resetScenes(): void {
    for (const viewId of ['A', 'B'] as ViewId[]) {
      this.scenes[viewId] = this.config.views[viewId]?.initialScene ?? null;
    }
  }

  private eggIdExists(eggId: string): boolean {
    return (this.config.eggs ?? []).some((egg) => egg.eggId === eggId);
  }

  /** 检查操作是否发现彩蛋，仅首次通知；各玩家独立发现，不发送 sync:out。 */
  private discoverEgg(nodeId: string): void {
    const egg = this.eggByNode.get(nodeId);
    // triggerItem / knock 的彩蛋走各自专用路径，正常点击不算发现
    if (!egg || egg.triggerItem || egg.knock || egg.tapAnimation) return;
    if (egg.door) {
      this.resolveDoorEgg(egg, nodeId);
      return;
    }
    if (this.activeEggs.has(egg.eggId)) return;
    this.discoveredEggs.add(egg.eggId);
    this.emitEggFound(egg, nodeId);
  }

  /**
   * 正门按种子固定选择纸条或人物；纸条只领一份，人物每次点击都可出现。
   */
  private resolveDoorEgg(egg: EggConfig, nodeId: string): void {
    this.discoveredEggs.add(egg.eggId);

    const hash = hashString(`${this.seed}:${this.config.levelId}:${nodeId}`);
    const variant = hash % 2 === 0 ? 'note' : 'character';
    if (variant === 'note') {
      const noteItem = egg.door!.noteItem;
      if (this.hasItem(noteItem)) {
        this.showLine('纸条已经收进背包了。');
        return;
      }
      this.pushItem(noteItem, nodeId);
      // 同步通道会回放自己的领取事件，先标记已处理。
      this.consumed.add(nodeId);
      this.emitSync({ type: 'pickup', nodeId, itemIds: [noteItem] });
      this.emitter.emit('inventory:changed', { inventory: this.getInventory() });
      this.showLine('获得一张纸条。');
    }
    this.emitEggFound(egg, nodeId, variant);
  }

  /** 错误道具触发的彩蛋反馈可重复播放；图鉴仍按 eggId 去重。 */
  private discoverEggOnReject(nodeId: string, itemId: string): void {
    const egg = this.eggByNode.get(nodeId);
    if (!egg || egg.triggerItem !== itemId) return;
    this.discoveredEggs.add(egg.eggId);
    this.emitEggFound(egg, nodeId);
  }

  private emitEggFound(egg: EggConfig, nodeId: string, variant?: string): void {
    this.activeEggs.add(egg.eggId);
    const found: EggFound = {
      levelId: this.config.levelId,
      eggId: egg.eggId,
      title: egg.title,
      nodeId,
    };
    if (variant) found.variant = variant;
    this.emitter.emit('egg:found', found);
  }

  /** 玩家累计发现的彩蛋 id（含 knownEggIds） */
  getDiscoveredEggIds(): string[] {
    return setToArray(this.discoveredEggs);
  }

  /** 本局已触发的彩蛋，供视图恢复本局叠图 */
  getActiveEggIds(): string[] {
    return setToArray(this.activeEggs);
  }

  /** 界面说一句话（连点彩蛋的分次反馈用）。走和运行时同一条 lastLine 通道 */
  say(text: string): void {
    this.showLine(text);
    this.emitState();
  }

  /** 界面数到阈值后主动把一枚彩蛋记为发现（GUIDE 窗户拉黑） */
  triggerEgg(nodeId: string): boolean {
    const egg = this.eggByNode.get(nodeId);
    const hotspot = this.index.nodes.get(nodeId)?.hotspot;
    if (!egg || !hotspot || !this.canInteract() || !this.inCurrentScene(hotspot)
      || this.index.nodes.get(nodeId)?.viewId !== this.currentView || this.activeEggs.has(egg.eggId)) return false;
    this.discoveredEggs.add(egg.eggId);
    this.emitEggFound(egg, nodeId);
    return true;
  }

  /** 导出局内快照；Set 转换使用 setToArray，构建兼容性见 common/Collections.ts。 */
  getSnapshot(): LevelProgressSnapshot {
    return {
      ...(this.train ? { train: this.train.snapshot() } : {}),
      inventory: this.inventory.map((item) => item.itemId),
      revealed: setToArray(this.revealed),
      doneHotspots: setToArray(this.consumed),
      wrongCount: this.attempts,
      stage: this.scenes[this.currentView] ?? '',
      views: { A: this.scenes.A, B: this.scenes.B },
      ...(this.activeEggs.size > 0 ? { activeEggIds: this.getActiveEggIds() } : {}),
    };
  }

  /** 恢复配置中仍存在的道具和热点，忽略旧版本的无效 ID；不恢复终局状态。 */
  /**
   * 恢复入口：构造时读档或外部恢复局内进度时调用。
   * 按存档恢复背包、完成热点、阶段及双方场景，并补齐旧版本缺失的后继入口。
   * 不重发拾取奖励；构造期间的首次显示仍由 LevelView.mount() 最后读取 getState() 完成。
   */
  restoreSnapshot(snapshot: LevelProgressSnapshot): void {
    if (this.train) {
      const restored = parseTrainSnapshot(snapshot.train);
      if (restored && restored.phase !== 'done') this.train.restore(restored);
      else if (!snapshot.train && (snapshot.doneHotspots ?? []).indexOf('hs_a_lap1') !== -1) {
        // 旧选择题存档：第一轮已完成可保留；旧第二轮转为机械楼停靠，补做手动切 C。
        const second = snapshot.doneHotspots.indexOf('hs_a_lap2') !== -1;
        this.train.restore({ version: 1, revision: 1, a: second, b: second, c: false, d: true,
          eightChecked: false, phase: second ? 'round2b' : 'round2a', route: second ? 'round2a' : 'round1',
          routeTime: trainRouteDuration(second ? 'round2a' : 'round1'), running: false });
      }
    }
    // 背包顺序 = 提交答案的顺序，不能排序、不能去重
    for (const itemId of snapshot.inventory ?? []) {
      if (typeof itemId !== 'string') continue;
      if (!this.config.items || this.config.items[itemId] === undefined) continue;
      if (this.hasItem(itemId)) continue;
      this.pushItem(itemId, this.sourceNodeOf(itemId), false);
    }

    for (const nodeId of snapshot.revealed ?? []) {
      if (typeof nodeId === 'string' && this.index.nodes.has(nodeId)) this.revealed.add(nodeId);
    }

    // 只把 pickup / use 放进 consumed：inspect 放进去会让热点变灰、再也点不开
    const oldBoardNodes: Record<string, string> = this.config.levelId === 'L06' ? {
      hs_a_board_comic: 'hs_b_prep_comic', hs_a_board_site: 'hs_b_prep_site',
      hs_a_board_recovery: 'hs_b_trial_recovery', hs_a_board_full: 'hs_b_trial_full',
      hs_a_board_route: 'hs_b_removed_route', hs_a_board_station: 'hs_b_removed_station',
      hs_a_draft: 'hs_b_draft', hs_a_fragment_02: 'hs_b_fragment_02', hs_a_card06: 'hs_b_card06',
    } : {};
    for (const savedNodeId of snapshot.doneHotspots ?? []) {
      const nodeId = oldBoardNodes[savedNodeId] ?? savedNodeId;
      const hotspot = this.index.nodes.get(nodeId)?.hotspot;
      if (!hotspot) continue;
      if (hotspot.action === 'pickup' || hotspot.action === 'use') {
        this.consumed.add(nodeId);
        // 已完成的操作应恢复其后继热点，也包括存档生成后才补充的重返入口。
        // 这里只恢复可进入状态，不重新发放奖励。
        if (hotspot.revealsNode) this.revealed.add(hotspot.revealsNode);
        // 已完成的拾取或装置能还原已消耗的道具，沿用原有存档字段。
        const obtained = hotspot.action === 'pickup' ? hotspot.itemId : hotspot.produces;
        for (const itemId of typeof obtained === 'string' ? [obtained] : obtained ?? []) {
          this.collectedItemIds.add(itemId);
        }
      } else if (hotspot.action === 'inspect') {
        // 正门彩蛋只有领取纸条时才会把这个 inspect 热点记入存档。
        const noteItem = this.eggByNode.get(nodeId)?.door?.noteItem;
        if (noteItem) this.collectedItemIds.add(noteItem);
      }
    }

    // 旧机械楼已拉墙的存档已经开盖，迁移为 B 可进入的归档状态，避免重做工具链。
    if (this.config.levelId === 'L06' && this.config.items?.archive_ready &&
      (snapshot.doneHotspots ?? []).indexOf('hs_a_wall_open') !== -1 &&
      (snapshot.inventory ?? []).indexOf('archive_ready') === -1) {
      for (const id of ['archive_ready', 'archive_open']) if (!this.hasItem(id)) this.pushItem(id, 'hs_a_wall_open', false);
      this.revealed.add('hs_b_archive');
    }

    // 第十关旧存档到达配电室后，仍可能保留铜钥匙。
    // 这里补回门已永久解锁的状态，避免玩家重复开锁。
    if (this.config.levelId === 'L10' && this.config.items?.basement_unlocked && this.hasItem('basement_key') &&
      (this.hasItem('power_off') || this.hasItem('power_on') || this.hasItem('release_ready'))) {
      this.removeItem('basement_key');
      if (!this.hasItem('basement_unlocked')) this.pushItem('basement_unlocked', 'hs_a_stairs_b1', false);
      this.consumed.add('hs_a_stairs_b1'); this.revealed.add('hs_a_stairs_reopen');
    }

    // 早期版本会在额外的插卡步骤中消耗卡片十。
    // 为新版直接提交结论的流程补回这张卡，不重播拾取反馈。
    if (this.config.levelId === 'L10' && (snapshot.doneHotspots ?? []).indexOf('hs_a_place_final_card') !== -1) {
      if (!this.hasItem('card_10')) this.pushItem('card_10', 'hs_a_take_card10', false);
      this.revealed.add('hs_a_final_slot');
    }

    this.activeEggs.clear();
    for (const eggId of Array.isArray(snapshot.activeEggIds) ? snapshot.activeEggIds : []) {
      if (!this.eggIdExists(eggId)) continue;
      this.activeEggs.add(eggId);
      this.discoveredEggs.add(eggId);
    }

    const wrongCount = typeof snapshot.wrongCount === 'number' && Number.isFinite(snapshot.wrongCount)
      ? Math.floor(snapshot.wrongCount)
      : 0;
    this.attempts = Math.max(0, Math.min(this.maxAttempts(), wrongCount));
    this.failureReason = null;

    // 每个视角各自恢复场景；配置里没有的 sceneId 退回该视角的初始场景
    for (const viewId of ['A', 'B'] as ViewId[]) {
      const sceneId = snapshot.views ? snapshot.views[viewId] : undefined;
      const valid = typeof sceneId === 'string' && !!this.config.views[viewId]?.scenes?.[sceneId];
      this.scenes[viewId] = valid
        ? (sceneId as string)
        : (this.config.views[viewId]?.initialScene ?? null);
      const id = this.scenes[viewId];
      const redirect = id ? this.config.views[viewId].scenes?.[id]?.redirectWhen : undefined;
      if (redirect && this.hasItem(redirect.itemId)) this.scenes[viewId] = redirect.sceneId;
    }
  }

  /** 某件道具最初是从哪个热点拿到的 / 合成出来的（恢复背包时补 fromNodeId 用） */
  private sourceNodeOf(itemId: string): string {
    for (const [nodeId, entry] of this.index.nodes) {
      const hs = entry.hotspot;
      const picked = typeof hs.itemId === 'string'
        ? [hs.itemId]
        : hs.itemId ?? [];
      const produced = typeof hs.produces === 'string'
        ? [hs.produces]
        : hs.produces ?? [];
      if (picked.indexOf(itemId) !== -1 || produced.indexOf(itemId) !== -1) return nodeId;
    }
    return '';
  }

  on<K extends keyof LevelEvents>(event: K, listener: (payload: LevelEvents[K]) => void): Unsubscribe {
    return this.emitter.on(event, listener);
  }

  once<K extends keyof LevelEvents>(event: K, listener: (payload: LevelEvents[K]) => void): Unsubscribe {
    return this.emitter.once(event, listener);
  }

  /**
   * 流程②：生成当前视角可显示的状态，供首次挂载和每次 emitState() 使用。
   * 热点先经 getVisibleHotspots() 过滤，再与背包、计时、场景背景一起交给界面。
   * 下一步在 LevelView.applyState()；返回新对象，避免外层改动运行时状态。
   */
  getState(): LevelViewModel {
    return {
      ...(this.train ? { train: this.getTrainModel()! } : {}),
      levelId: this.config.levelId,
      chapterId: this.config.chapterId,
      title: this.config.title,
      currentView: this.currentView,
      canSwitchView: this.canSwitchView(),
      assetKey: this.assetKeyOf(this.currentView),
      sceneId: this.scenes[this.currentView],
      backSceneId: this.sceneConfigOf(this.currentView)?.backScene ?? null,
      hotspots: this.getVisibleHotspots(),
      inventory: this.getInventory(),
      selectedItemId: this.selectedItemId,
      status: this.status,
      awaitingResult: this.isAwaitingResult(),
      attemptsLeft: this.maxAttempts() - this.attempts,
      timeLeftSec: this.timeLeftSec(),
      cooldownLeftSec: this.cooldownLeftSec(),
      input: this.inputSpec(),
      hints: this.config.hints.slice(0, this.hintsUnlocked),
      hintsRemaining: this.config.hints.length - this.hintsUnlocked,
      lastLine: this.lastLine,
    };
  }

  getRunGeneration(): number { return this.runGeneration; }

  getStatus(): LevelStatus {
    return this.status;
  }

  isAwaitingResult(): boolean {
    return this.timeoutWait !== null;
  }

  canInteract(): boolean {
    const limit = this.config.timeLimitSec;
    return this.status === 'playing' && (this.mode !== 'duo' || limit === undefined || this.elapsedSec < limit);
  }

  getCurrentView(): ViewId {
    return this.currentView;
  }

  getInventory(): InventoryItem[] {
    return this.inventory.map((item) => ({ ...item }));
  }

  /** 选择背包中的道具，再次选择同一道具则取消；拒绝不存在的道具。 */
  selectItem(itemId: string | null): boolean {
    if (!this.canInteract()) return false;
    if (itemId !== null && !this.hasItem(itemId)) return false;
    this.selectedItemId = itemId === this.selectedItemId ? null : itemId;
    this.emitState();
    return true;
  }

  /** 双人模式视角由服务端指派，客户端不能自行切换。 */
  canSwitchView(): boolean {
    return this.mode === 'solo' && this.config.mode.indexOf('solo') !== -1;
  }

  /** 多场景使用当前场景的背景，单场景使用 assetKey；无效场景回退至 assetKey。 */
  private assetKeyOf(viewId: ViewId): string {
    const scene = this.sceneConfigOf(viewId);
    return scene ? scene.assetKey : this.config.views[viewId].assetKey ?? '';
  }

  private sceneConfigOf(viewId: ViewId): SceneConfig | undefined {
    const sceneId = this.scenes[viewId];
    if (sceneId === null) return undefined;
    return this.config.views[viewId].scenes?.[sceneId];
  }

  /** 当前视角的场景 id（单场景视角是 null）。界面判断「背景要不要重画」用 */
  getCurrentScene(): string | null {
    return this.scenes[this.currentView];
  }

  /**
   * 流程④：切换当前视角内部的场景，供导航热点、返回按钮和动画结束回调调用。
   * 更新场景并按需广播后，emitState() → LevelView.applyState() → renderView() 加载目标背景。
   * 目标已经是当前场景时直接返回，不重复导航；切场景不消耗道具或尝试次数。
   */
  goToScene(sceneId: string, keepLine = false, broadcast = true): boolean {
    if (!this.canInteract()) return false;
    const view = this.config.views[this.currentView];
    const redirect = view.scenes?.[sceneId]?.redirectWhen;
    if (redirect && this.hasItem(redirect.itemId)) sceneId = redirect.sceneId;
    if (!view.scenes || !view.scenes[sceneId]) return false;
    if (this.scenes[this.currentView] === sceneId) return false;

    this.scenes[this.currentView] = sceneId;
    // 和切视角同理：上一句反馈是上一个场景里看到的，带到新场景就是错的。
    // **但「动画淡完再切」那一支是例外**：那句话说的就是新场景的内容，
    // 切过去还该留着（第 3 关紫外线的成功提示）。
    if (!keepLine) this.lastLine = null;
    // 淡入动画那一支**不广播 scene**：两边各自收到 use 事件后各自淡完再切，
    // 否则先切完的那一端会把另一端正在播的动画直接盖掉（第 3 关紫外线）
    if (broadcast) this.emitSync({ type: 'scene', viewId: this.currentView, sceneId });
    this.emitState();
    return true;
  }

  shareRouteFragments(itemIds: string[]): void {
    let changed = false;
    for (const id of itemIds) {
      if (!/^route_fragment_[123]$/.test(id) || !this.config.items?.[id] || this.hasItem(id)) continue;
      this.pushItem(id, this.sourceNodeOf(id)); changed = true;
    }
    if (changed) { this.emitter.emit('inventory:changed',{inventory:this.getInventory()}); this.emitState(); }
  }

  /**
   * 回放同步操作：pickup/use 按完成热点去重，reveal/scene 重复写入不累积。
   * 仅在 playing 时接收；回放期间关闭 sync:out，防止循环广播。
   */
  applyRemote(event: LevelSyncEvent): void {
    if (this.status !== 'playing') return;
    this.applyingRemote = true;
    try {
      switch (event.type) {
        case 'train': {
          const snapshot = parseTrainSnapshot(event.snapshot);
          // A 是唯一行车控制端，自己的回声不能将动画倒退。B 只接收检查点，不自行触发奖励。
          if (this.mode === 'duo' && this.initialView === 'B' && this.train && snapshot &&
              snapshot.revision > this.train.snapshot().revision) this.train.restore(snapshot);
          break;
        }
        case 'pickup': {
          if (this.isHotspotConsumed(event.nodeId)) break;
          const door = this.eggByNode.get(event.nodeId)?.door;
          for (const itemId of event.itemIds) {
            if ((door?.noteItem === itemId || /^route_fragment_[123]$/.test(itemId)) && this.hasItem(itemId)) continue;
            this.pushItem(itemId, event.nodeId);
          }
          this.consumed.add(event.nodeId);
          this.emitter.emit('inventory:changed', { inventory: this.getInventory() });
          break;
        }
        case 'use': {
          if (this.isHotspotConsumed(event.nodeId)) break;
          for (const itemId of event.consumed) this.removeItem(itemId);
          for (const itemId of event.produced) {
            if (/^route_fragment_[123]$/.test(itemId) && this.hasItem(itemId)) continue;
            this.pushItem(itemId, event.nodeId);
          }
          this.consumed.add(event.nodeId);
          this.emitter.emit('inventory:changed', { inventory: this.getInventory() });
          // 对面做的操作也要在我这边播一次成功动画（不做的话只有动手的人看得到）
          const entry = this.index.nodes.get(event.nodeId);
          if (entry) {
            this.emitter.emit('hotspot:used', {
              nodeId: event.nodeId,
              viewId: entry.viewId,
              consumed: event.consumed.slice(),
              produced: event.produced.slice(),
            });
          }
          break;
        }
        case 'reveal': {
          this.revealed.add(event.nodeId);
          break;
        }
        case 'scene': {
          // 仅接受当前配置中存在的场景，避免双方配置版本不一致时写入无效状态。
          if (this.config.views[event.viewId]?.scenes?.[event.sceneId]) {
            this.scenes[event.viewId] = event.sceneId;
          }
          break;
        }
        case 'result': {
          this.applyRemoteResult(event);
          break;
        }
      }
    } finally {
      this.applyingRemote = false;
    }
    this.emitState();
  }

  private applyRemoteResult(event: Extract<LevelSyncEvent, { type: 'result' }>): void {
    const elapsed = event.elapsedSec;
    const validElapsed = typeof elapsed === 'number' && Number.isFinite(elapsed) && elapsed >= 0;
    const limit = this.config.timeLimitSec;

    if (this.mode === 'duo' && limit !== undefined) {
      if (event.status === 'failed' && event.failureReason === 'timeout') {
        // 队友的超时消息也不能抢先结束本机的等待窗口。
        this.elapsedSec = limit;
        this.timeoutWait ??= { remainingSec: DUO_RESULT_WAIT_SEC, peerTimedOut: false };
        this.timeoutWait.peerTimedOut = true;
        return;
      }
      if (event.status === 'success' && (!validElapsed || elapsed >= limit)) return;
    }

    if (validElapsed) this.elapsedSec = elapsed;
    if (event.status === 'success') this.succeed();
    if (event.status === 'failed') this.fail(event.failureReason ?? 'attempts-exhausted');
  }

  /**
   * 单人切视角入口：LevelView.onSwitchViewClick() 转发目标视角到这里。
   * 保留双方各自的场景位置，只更换当前视角；下一步 emitState() 让界面换图。
   * 双人模式由服务端分配视角，canSwitchView() 会拒绝本地切换。
   */
  switchView(viewId: ViewId): boolean {
    if (this.status !== 'playing') return false;
    if (!this.canSwitchView()) return false;
    if (viewId === this.currentView) return false;
    if (!this.config.views[viewId]) return false;

    this.currentView = viewId;
    // 切换视角时清除上一条反馈，避免显示属于其他视角的信息。
    // **必须在这里清 `lastLine`** —— 界面那边也会把对话框收起来，但下一次
    // state:changed（倒计时、点东西……）会照着 lastLine 又把它显示回来
    this.lastLine = null;
    this.emitter.emit('view:changed', { viewId });
    this.emitState();
    return true;
  }

  /**
   * 流程③：场景热点的统一入口，由 LevelView.onHotspotClick() 调用。
   * 先校验可交互状态、当前场景和前置道具，再按动作分流：
   * 导航 → goToScene()；查看/拾取 → 更新线索与背包，再 revealFrom()、emitState()。
   * 使用装置 → 返回待输入结果，由界面打开对应面板，再接各类 use 方法。
   * 提交 → 直接 attemptSubmit()，或返回待输入结果，由界面收集答案后调用 submit()。
   * 返回值供界面决定是否弹特写、开面板或显示失败原因，不在这里操作界面节点。
   */
  click(nodeId: string): ClickResult {
    if (!this.canInteract()) return { ok: false, reason: 'locked' };

    const entry = this.index.nodes.get(nodeId);
    if (!entry) return { ok: false, reason: 'unknown-node' };

    const { viewId, hotspot } = entry;

    if (viewId !== this.currentView) return { ok: false, reason: 'not-visible' };
    // 多场景视角里，别的场景的热点点不动 —— 和「不在当前视角」一样，视同不可见
    if (!this.inCurrentScene(hotspot)) return { ok: false, reason: 'not-visible' };
    if (hotspot.hiddenByDefault && !this.revealed.has(nodeId)) return { ok: false, reason: 'not-visible' };
    if ((hotspot.action === 'pickup' || hotspot.action === 'use') && this.isHotspotConsumed(nodeId)) {
      return { ok: false, reason: 'already-done' };
    }
    if (!this.hasAllRequired(hotspot)) {
      // 配置 requireText 时显示具体的前置条件提示，说明缺少的道具或所需协作操作。
      return hotspot.requireText
        ? { ok: false, reason: 'missing-item', text: hotspot.requireText }
        : { ok: false, reason: 'missing-item' };
    }
    // pickup 和 use 都是一次性的：pickup 再点会重复入包，
    // use 是一台装置只能用一次（used 之后就该变灰）。
    // inspect 必须允许反复点：双人模式下对面要来回确认线索文字，读一次就锁死
    // 会让关键线索（如第 1 关的施工告示）再也调不出来。submit 用来重试。

    // goto：纯导航（第 2 关点岔路 / 往前走 / 返回）。切场景的活儿交给 goToScene，
    // 它自己会 emitState —— 这里不重复发
    if (hotspot.action === 'goto') {
      const moved = hotspot.gotoScene ? this.goToScene(hotspot.gotoScene) : false;
      if (moved && hotspot.text) this.say(hotspot.text);
      this.discoverEgg(nodeId);
      return { ok: true, effect: 'scene-changed', sceneId: this.scenes[this.currentView], moved };
    }

    if (hotspot.action === 'submit') {
      // 面板类关卡（input 为 numberpad/form）：点提交热点只是**打开面板**，
      // 不在这里判定。不然玩家手滑点一下就会拿背包顺序当答案交上去，
      // 白扣一次机会甚至触发答错惩罚
      const puzzle = this.config.puzzle;
      if (puzzle && puzzle.input && puzzle.input !== 'none') {
        return { ok: true, effect: 'input-ready', nodeId };
      }

      const outcome = this.attemptSubmit();
      // 道具没凑齐时不算「提交了一次」，如实报点不动，
      // 否则渲染层会播一个「答错」的动画，但玩家根本没提交
      if (outcome === 'blocked') return { ok: false, reason: 'missing-item' };
      // 惩罚期里也点不动。要单独报一个 reason，渲染层才能显示「还有 N 秒」
      // 而不是手足无措地什么都不说
      if (outcome === 'cooling') return { ok: false, reason: 'cooldown' };
      return { ok: true, effect: 'submitted', correct: outcome === 'success' };
    }

    // use 热点：这里只报「可以输入了」，具体输入交给 useCode / useItem / useChoice。
    // choices 要带出去（那是现场看得见的东西），但**不带 correctChoice** —— 那才是答案
    if (hotspot.action === 'use') {
      // 冷却期间连面板都不该弹开 —— 弹了玩家输进去才发现被拒，白挨一次
      if (this.cooldownLeftSec() > 0) return { ok: false, reason: 'cooldown' };
      if (hotspot.form) return { ok: true, effect: 'form-ready', nodeId, spec: { kind: 'form', digitCount: 0, fields: Object.keys(hotspot.form.answer).map(label => ({ label, options: hotspot.form!.fieldOptions[label].slice() })) } };
      const prompt = hotspot.prompt ?? '';
      // 密码装置的 prompt 写入运行时 lastLine，避免刷新时丢失；选项面板自行显示提示。
      if (hotspot.code && prompt) this.showLine(prompt);
      if (hotspot.code) {
        return {
          ok: true,
          effect: 'use-ready',
          nodeId,
          useInput: 'code',
          digitCount: hotspot.code.length,
          choices: [],
          prompt,
        };
      }
      if (hotspot.choices && hotspot.clickChoice !== undefined) {
        const result = this.useChoice(nodeId, hotspot.clickChoice);
        return result.ok ? { ok: true, effect: 'used', nodeId, produced: result.produced } : { ok: false, reason: 'rejected' };
      }
      if (hotspot.choices) {
        return {
          ok: true,
          effect: 'use-ready',
          nodeId,
          useInput: 'choice',
          digitCount: 0,
          // slice 而不是直接给引用：渲染层改了它不该影响到配置
          choices: hotspot.choices.slice(),
          prompt,
        };
      }

      // 「东西齐了点一下就成」那种装置（第 2 关的拼合区）：**不涉及选择**。
      // 前置道具已经在上面 hasAllRequired 查过了，这里直接执行 ——
      // 所以「已归位碎片」那种中间道具根本不用进背包，也就不会让玩家困惑
      if (!hotspot.acceptedItems && !hotspot.code && !hotspot.choices) {
        const blocked = this.checkConsumes(hotspot);
        if (blocked) return { ok: false, reason: 'missing-item' };
        const produced = this.succeedUse(nodeId, hotspot);
        return { ok: true, effect: 'used', nodeId, produced };
      }

      // 道具门：**不再弹「挑一件东西」的面板**。玩家先在左下角背包里选中一件，
      // 再点装置 —— 没选就只把 prompt 说出来（进对话框），让他知道这里要用东西
      if (!this.selectedItemId) {
        if (prompt) this.showLine(prompt);
        return { ok: false, reason: 'no-item-selected', text: prompt };
      }
      const used = this.useItem(nodeId, this.selectedItemId);
      // 用成功了：选中的东西要是被消耗掉了（removeItem 会同时清除选中态），
      // 界面对照 produced 弹特写图
      if (used.ok) return { ok: true, effect: 'used', nodeId, produced: used.produced };
      // 挑错了：useItem 已经念过 rejectText 了，这里只把结果带回去。
      // **选中态保留** —— 玩家换一件再点就行，不用重新开背包
      return { ok: false, reason: 'rejected' };
    }

    let effect: ClickResult;

    if (hotspot.action === 'pickup') {
      this.consecutiveWrong = 0;
      // itemId 写成数组时一次拿多件（工具盒那种）。配置校验保证至少有一件
      const itemIds = typeof hotspot.itemId === 'string' ? [hotspot.itemId] : hotspot.itemId!;
      for (const itemId of itemIds) {
        this.pushItem(itemId, nodeId);
      }
      // consumed 只收 pickup / use，语义是「这个热点的东西已经被拿走了」。
      // inspect 不进这个集合，否则 getVisibleHotspots() 会把它标成 done 且
      // enabled:false，渲染层照样点不动，上层这条放行等于白改。
      this.consumed.add(nodeId);
      effect = { ok: true, effect: 'picked', itemId: itemIds[0] };
      this.emitSync({ type: 'pickup', nodeId, itemIds });
      this.emitter.emit('inventory:changed', { inventory: this.getInventory() });
    } else {
      const text = this.train && nodeId === 'hs_b_records'
        ? this.train.getModel().logs.join('\n\n') || '尚未生成检测报告。'
        : hotspot.text;
      effect = { ok: true, effect: 'inspected', text: text ?? null };
      if (text) this.showLine(text);
    }

    this.revealFrom(hotspot);
    // pickup / inspect 走到这里就说明这次操作成功了（use / submit 在各自的分支里报）
    this.discoverEgg(nodeId);
    // pickup 也能顺便切场景（第 3 关从打开的密码箱取走紫外线灯后，
    // 右侧画面要换成「灯已经被拿走」的那张）。和 use 一样放在最后，
    // 切场景会把上一句反馈清掉，但它本来就没有 successText
    if (hotspot.action === 'pickup' && hotspot.gotoScene) this.goToScene(hotspot.gotoScene);
    this.emitState();
    return effect;
  }

  /** 揭示后继热点并去重，避免重复播放动画；查看、拾取和使用均可触发。 */
  private revealFrom(hotspot: HotspotConfig): void {
    if (!hotspot.revealsNode) return;
    if (this.revealed.has(hotspot.revealsNode)) return;

    this.revealed.add(hotspot.revealsNode);
    this.emitSync({ type: 'reveal', nodeId: hotspot.revealsNode });
    const target = this.index.nodes.get(hotspot.revealsNode);
    if (target) {
      this.emitter.emit('hotspot:revealed', { nodeId: hotspot.revealsNode, viewId: target.viewId });
    }
  }

  /**
   * 答题流程入口：界面收齐数字或表单后提交到这里，再转 attemptSubmit() 检查条件和答案。
   * 正确 → succeed()；错误 → 记录次数/冷却，必要时 fail()；未满足前置条件则继续探索。
   * 数组答案可省略参数并使用背包顺序；对象答案必须显式传入。
   */
  submit(answer?: SubmittedAnswer): boolean {
    return this.attemptSubmit(answer) === 'success';
  }

  private attemptSubmit(answer?: SubmittedAnswer): 'success' | 'wrong' | 'blocked' | 'cooling' {
    if (!this.canInteract()) return 'blocked';
    if (this.cooldownLeftSec() > 0) return 'cooling';

    // 这关没有 puzzle —— 它靠一个 completes 的 use 热点通关，答题这条路走不通
    const puzzle = this.config.puzzle;
    if (!puzzle) return 'blocked';

    for (const item of (puzzle.requiredItems ?? []).concat(puzzle.consumes ?? [])) {
      if (!this.hasItem(item)) {
        this.showLine('还差点东西，再找找。');
        this.emitState();
        return 'blocked';
      }
    }

    const expected = puzzle.answer;
    const candidate = answer ?? this.defaultCandidate(expected);

    // 按键答案（表单/拖放/单选）必须显式传答案，不传就交不了 —— 这不是错误，
    // 是设计如此：那种关的提交按钮在表单里，不走热点点击。
    if (candidate === null) return 'blocked';

    // 形状对不上（该给对象却给了数组，或反过来）是调用方写错了，不是玩家答错。
    // 前置条件不满足时返回 blocked，避免错误扣减尝试次数或触发答错冷却。
    if (!shapeMatches(candidate, expected)) {
      console.error('[LevelRuntime] 提交的答案形状与配置不符，本次提交被忽略');
      return 'blocked';
    }

    if (isAnswerCorrect(candidate, expected)) {
      // 提交热点上也能挂彩蛋（比如「答对了才看到的那行小字」）
      this.discoverEgg(puzzle.submitNodeId);
      this.succeed();
      return 'success';
    }

    this.attempts += 1;
    this.recordWrong();
    const attemptsLeft = this.maxAttempts() - this.attempts;

    const cooldownSec = puzzle.wrongCooldownSec ?? 0;
    if (cooldownSec > 0) this.cooldownUntilSec = this.elapsedSec + cooldownSec;

    if (attemptsLeft <= 0) {
      this.fail('attempts-exhausted');
    } else {
      // 先写文案再广播：适配层收到 answer:wrong 后要把它染红，
      // 顺序反了的话染色会被这里刚写的文案复位掉
      // 有惩罚就报惩罚，没惩罚才报剩余次数 —— 同时报两个玩家不知道该看哪个
      this.showLine(
        cooldownSec > 0
          ? `不对，再想想。（${Math.ceil(cooldownSec)} 秒后才能再试）`
          : `不对，再想想。（还剩 ${attemptsLeft} 次）`,
      );
      this.emitter.emit('answer:wrong', { attemptsLeft, cooldownSec });
    }

    this.emitState();
    return 'wrong';
  }

  /** 未显式传入答案时，使用背包道具顺序作为候选答案；仅适用于有序答案。 */
  private defaultCandidate(expected: PuzzleAnswer): SubmittedAnswer | null {
    if (!Array.isArray(expected)) return null;
    return this.inventory.map((item) => item.itemId);
  }

  /** 向 use 热点提交背包道具；选错仅提示，不扣谜题次数或启动冷却。 */
  useItem(nodeId: string, itemId: string): UseResult {
    const guarded = this.guardUse(nodeId);
    if (!guarded.ok) return guarded;
    const { hotspot } = guarded;

    // 这台装置要的是密码或固定选项，不是背包里的道具
    if (hotspot.code || hotspot.choices) return { ok: false, reason: 'not-usable' };

    if (!this.hasItem(itemId)) return { ok: false, reason: 'missing-item' };

    const accepted = hotspot.acceptedItems ?? [];
    if (accepted.indexOf(itemId) === -1) {
      // 挑错也可能是彩蛋（第 1 关用红章 → 哭脸）
      this.discoverEggOnReject(nodeId, itemId);
      return this.rejectUse(hotspot);
    }

    return this.completeUse(nodeId, hotspot);
  }

  /** 提交装置密码；错误不扣谜题次数，配置 wrongCooldownSec 时启动冷却。 */
  useCode(nodeId: string, digits: string[]): UseResult {
    const guarded = this.guardUse(nodeId);
    if (!guarded.ok) return guarded;
    const { hotspot } = guarded;

    // 这台装置要的是道具，不是密码
    if (!hotspot.code) return { ok: false, reason: 'not-usable' };

    if (!isAnswerCorrect(digits, hotspot.code)) return this.rejectCodeUse(hotspot);

    return this.completeUse(nodeId, hotspot);
  }

  /** 提交装置表单，字段按键值比较；错误仅提示，不扣谜题次数。 */
  useForm(nodeId: string, values: Record<string, string>): UseResult {
    const guarded = this.guardUse(nodeId); if (!guarded.ok) return guarded;
    const hotspot = guarded.hotspot; const form = hotspot.form;
    if (!form) return { ok: false, reason: 'not-usable' };
    if (!isAnswerCorrect(values, form.answer)) return this.rejectUse(hotspot);
    return this.completeUse(nodeId, hotspot);
  }

  useChoice(nodeId: string, choice: string): UseResult {
    const guarded = this.guardUse(nodeId);
    if (!guarded.ok) return guarded;
    const { hotspot } = guarded;

    if (!hotspot.choices) return { ok: false, reason: 'not-usable' };
    // 传了一个不在列表里的值 —— 是调用方传错了，不是玩家选错
    if (hotspot.choices.indexOf(choice) === -1) return { ok: false, reason: 'not-usable' };

    if (choice !== hotspot.correctChoice) return this.rejectUse(hotspot);

    return this.completeUse(nodeId, hotspot);
  }

  /** 这个热点是不是在当前场景里（单场景视角恒为 true） */
  private inCurrentScene(hotspot: HotspotConfig): boolean {
    const sceneId = this.scenes[this.currentView];
    if (sceneId === null) return true;
    return hotspot.scene === sceneId;
  }

  /**
   * `requiresItem` 要求的那几件都在不在背包里。
   * 没写这个字段 = 不要求（`requiredItemsOf` 返回空数组，`every` 空数组恒真）。
   */
  private hasAllRequired(hotspot: HotspotConfig): boolean {
    return requiredItemsOf(hotspot).every((itemId) => this.hasItem(itemId));
  }

  /** 各类 use 输入的公共前置检查。 */
  private guardUse(nodeId: string): { ok: true; hotspot: HotspotConfig } | { ok: false; reason: UseFailReason } {
    if (!this.canInteract()) return { ok: false, reason: 'locked' };
    // 密码门输错后的冷却期间，任何 use 操作都不收 —— 挑道具 / 选选项的门也一起，
    // 因为它们用的是同一个冷却计时器（一次冷却不是「只禁这一台装置」）
    if (this.cooldownLeftSec() > 0) return { ok: false, reason: 'cooldown' };

    const entry = this.index.nodes.get(nodeId);
    if (!entry) return { ok: false, reason: 'unknown-node' };

    const { viewId, hotspot } = entry;
    if (viewId !== this.currentView) return { ok: false, reason: 'not-usable' };
    if (!this.inCurrentScene(hotspot)) return { ok: false, reason: 'not-usable' };
    if (hotspot.action !== 'use') return { ok: false, reason: 'not-usable' };
    if (this.isHotspotConsumed(nodeId)) return { ok: false, reason: 'already-done' };

    // 公开 use 方法可绕过 click 直接调用，因此此处仍需检查隐藏状态和前置道具。
    if (hotspot.hiddenByDefault && !this.revealed.has(nodeId)) {
      return { ok: false, reason: 'not-usable' };
    }
    if (!this.hasAllRequired(hotspot)) return { ok: false, reason: 'missing-item' };

    return { ok: true, hotspot };
  }

  /** 挑错道具 / 输错密码。软拒绝，只说一句话 */
  private rejectUse(hotspot: HotspotConfig): UseResult {
    this.recordWrong();
    if (hotspot.rejectText) this.showLine(hotspot.rejectText);
    this.emitState();
    return { ok: false, reason: 'rejected' };
  }

  /** 密码错误时按配置设置共享冷却，并显示剩余等待时间。 */
  private rejectCodeUse(hotspot: HotspotConfig): UseResult {
    this.recordWrong();
    const cooldownSec = hotspot.wrongCooldownSec ?? 0;
    if (cooldownSec > 0) this.cooldownUntilSec = this.elapsedSec + cooldownSec;

    const text = hotspot.rejectText ?? '不对。';
    this.showLine(cooldownSec > 0 ? `${text}（${Math.ceil(cooldownSec)} 秒后才能再试）` : text);
    this.emitState();
    return { ok: false, reason: 'rejected' };
  }

  /** 要消耗的道具必须都在。合成到一半发现少一件就很难解释 */
  private checkConsumes(hotspot: HotspotConfig): UseResult | null {
    for (const required of hotspot.consumes ?? []) {
      if (!this.hasItem(required)) {
        this.showLine('还差点东西，再找找。');
        this.emitState();
        return { ok: false, reason: 'missing-item' };
      }
    }
    return null;
  }

  /** 各类输入验证通过后，统一检查消耗条件并执行成功操作。 */
  private completeUse(nodeId: string, hotspot: HotspotConfig): UseResult {
    const blocked = this.checkConsumes(hotspot);
    if (blocked) return blocked;
    return { ok: true, produced: this.succeedUse(nodeId, hotspot) };
  }

  /**
   * 用成功：消耗、产出、把装置标成已用。
   * 如果这个热点标了 completes，这一下就是通关。
   * 下一步依次通知 hotspot:used、广播同步、revealFrom() 揭示后继热点，并按配置切场景。
   * 普通操作结束走 emitState()；通关操作走 succeed()，界面统一接收结果。
   * 有揭示动画且要求播完再跳转时，场景切换留给 LevelView.showOverlay() 的结束回调。
   */
  private succeedUse(nodeId: string, hotspot: HotspotConfig): string[] {
    this.consecutiveWrong = 0;
    for (const spent of hotspot.consumes ?? []) this.removeItem(spent);

    const outputs =
      typeof hotspot.produces === 'string' ? [hotspot.produces] : hotspot.produces ?? [];
    for (const itemId of outputs) {
      this.pushItem(itemId, nodeId);
    }

    // 装置只能用一次；consumes 不填的话道具留背包里，磁吸杆那种就能反复用
    this.consumed.add(nodeId);

    // 操作成功才算发现（点开面板又取消不算）
    this.discoverEgg(nodeId);

    // 视图的成功动画只认这一个事件；本地和远端都发，动作完全一致
    const usedEntry = this.index.nodes.get(nodeId);
    if (usedEntry) {
      this.emitter.emit('hotspot:used', {
        nodeId,
        viewId: usedEntry.viewId,
        consumed: (hotspot.consumes ?? []).slice(),
        produced: outputs.slice(),
      });
    }

    // 同步给对面：消耗了什么、产出了什么。对面拿这个把背包对齐
    this.emitSync({
      type: 'use',
      nodeId,
      consumed: hotspot.consumes ?? [],
      produced: outputs,
    });

    // use 热点也会揭示下一个节点（第 2 关的岔口链、第 3 关的紫外线链）
    this.revealFrom(hotspot);

    // 用成功后顺便切场景 —— 第 2 关 B 视角把三块碎片拼合完，背景立刻从旧地图
    // 换成新地图。放在 showLine 之前：切场景会把上一句反馈清掉，顺序反了刚写的
    // successText 立刻就没
    // gotoSceneAfter 是「动画淡完再切」，这里不能立刻切走，否则旧图先没了
    if (hotspot.gotoScene && !hotspot.revealOverlay?.gotoSceneAfter) {
      this.goToScene(hotspot.gotoScene);
    }

    if (hotspot.successText) this.showLine(hotspot.successText);
    this.emitter.emit('inventory:changed', { inventory: this.getInventory() });

    if (hotspot.completes) this.succeed();
    else this.emitState();

    return outputs;
  }

  /**
   * 流程⑥失败分支：由 tick() 的超时检查、答题次数检查或远端失败结果进入。
   * 标记本轮失败后发 level:failed；LevelView 的监听器显示失败提示并调用 notifyFinish()。
   * 下一步由 LevelMountView.reportResult() 延后交给外层失败回调，再卸载关卡。
   */
  private fail(reason: FailureReason, broadcast = true): void {
    if (this.status !== 'playing') return;
    this.status = 'failed';
    this.timeoutWait = null;
    this.failureReason = reason;
    if (broadcast) this.emitSync({ type: 'result', status: 'failed', elapsedSec: this.elapsedSec, failureReason: reason });
    this.emitter.emit('level:failed', { reason, elapsedSec: this.elapsedSec });
  }

  /**
   * 流程⑥成功分支：答题正确、标有通关的操作以及列车最终路线完成都汇合到这里。
   * 停止本轮交互与计时，广播队伍结果，再发 level:success 和最新状态。
   * 下一步 LevelView.onLevelSuccess() 展示收尾、上报成绩，随后 notifyFinish() 交回挂载层。
   */
  private succeed(): void {
    // 本地通关和收到搭档通关结果时，都移除同一批已提交的道具。
    for (const itemId of this.config.puzzle?.consumes ?? []) this.removeItem(itemId);
    if (this.config.puzzle?.consumes?.length) this.emitter.emit('inventory:changed', { inventory: this.getInventory() });
    this.status = 'success';
    this.timeoutWait = null;
    // 「一人完成 → 全队完成」：谁先完成谁广播，对面收到后也跟着进结算
    this.emitSync({ type: 'result', status: 'success', elapsedSec: this.elapsedSec });
    this.emitter.emit('level:success', {
      progress: [...this.config.rewards.progress],
      elapsedSec: this.elapsedSec,
      source: this.applyingRemote ? 'remote' : 'local',
    });
    this.emitState();
  }

  /**
   * 入包。名字从配置的 items 取 —— 界面显示名字，itemId 只在配置和存档里流转。
   * 取不到名字时退回 id：校验层保证这不会发生，但不能让界面显示 undefined
   */
  private pushItem(itemId: string, fromNodeId: string, announce = true): void {
    const item = itemConfigOf(this.config.items, itemId);
    const obtained: InventoryItem = {
      itemId,
      name: item?.name ?? itemId,
      fromNodeId,
      iconKey: item?.iconKey,
      ...(item?.iconRect ? { iconRect: item.iconRect.slice() as [number, number, number, number] } : {}),
      desc: item?.desc,
      hidden: item?.hidden,
    };
    this.inventory.push(obtained);
    this.collectedItemIds.add(itemId);
    if (announce && !obtained.hidden) this.emitter.emit('item:obtained', { item: { ...obtained } });
  }

  /** 从背包里移除一件。只有第一件 —— 同一 id 不会有多件 */
  private removeItem(itemId: string): void {
    const index = this.inventory.findIndex((item) => item.itemId === itemId);
    if (index !== -1) this.inventory.splice(index, 1);
    // 被消耗掉的那件如果正被选中，选中态要跟着清 —— 不然背包里会出现一个
    // 「选中了但根本不存在」的幽灵状态（面板高亮一个空格子）
    if (this.selectedItemId === itemId && !this.hasItem(itemId)) this.selectedItemId = null;
  }

  /**
   * 由 LevelView.update(dt) 每帧推进时间，便于测试控制。
   * 普通帧只累计时间；倒计时显示值变化或列车经过检测点时，再通过 emitState() 刷新界面。
   * 超时进入 fail()；列车最终路线完成进入 succeed()；其余情况继续下一帧。
   * 自动提示被弹窗等条件暂缓时，仍会继续推进计时。
   * 不限时关卡也累计用时；倒计时和冷却仅在显示秒数变化时通知界面。
   */
  tick(deltaSec: number, allowAutoHint = true): void {
    if (this.status !== 'playing') return;
    if (!(deltaSec > 0)) return;

    if (this.timeoutWait) {
      this.timeoutWait.remainingSec -= deltaSec;
      if (this.timeoutWait.remainingSec <= 0) {
        this.fail('timeout', !this.timeoutWait.peerTimedOut);
        this.emitState();
      }
      return;
    }

    const timeLeftBefore = this.timeLeftSec();
    const cooldownBefore = this.cooldownLeftSec();
    this.elapsedSec += deltaSec;

    const limit = this.config.timeLimitSec;
    if (limit !== undefined && this.elapsedSec >= limit) {
      this.elapsedSec = limit;
      if (this.mode === 'duo') {
        this.timeoutWait = { remainingSec: DUO_RESULT_WAIT_SEC, peerTimedOut: false };
      } else {
        this.fail('timeout');
      }
      this.emitState();
      return;
    }

    if (this.train && (this.mode === 'solo' || this.initialView === 'A')) {
      if (this.train.tick(deltaSec)) {
        this.emitSync({ type: 'train', snapshot: this.train.snapshot() });
        if (this.train.getModel().phase === 'done') {
          const outputs = ['card_07', 'route_fragment_3'];
          for (const id of outputs) if (!this.hasItem(id)) this.pushItem(id, 'train_finish');
          this.emitSync({ type: 'use', nodeId: 'train_finish', consumed: [], produced: outputs });
          this.showLine('十站线路测试完成。获得卡 07《校园小列车》与线路连接图③。');
          this.succeed();
          return;
        }
        this.emitState();
      }
    }

    const rule = this.config.autoHint;
    const idleSec = this.elapsedSec - this.lastActivitySec;
    if (allowAutoHint && rule && this.cooldownLeftSec() === 0 && (
      idleSec >= rule.idleSec || (this.consecutiveWrong >= rule.wrongCount && idleSec >= 3)
    ) && this.requestHint('auto')) return;

    if (this.timeLeftSec() !== timeLeftBefore || this.cooldownLeftSec() !== cooldownBefore) {
      this.emitState();
    }
  }

  noteActivity(): void {
    this.lastActivitySec = this.elapsedSec;
  }

  private recordWrong(): void {
    this.consecutiveWrong += 1;
    this.noteActivity();
  }

  requestHint(source: 'manual' | 'auto' = 'manual'): string | null {
    if (!this.canInteract()) return null;
    if (this.hintsUnlocked >= this.config.hints.length) return null;

    const index = this.hintsUnlocked;
    const text = this.config.hints[index];
    this.hintsUnlocked += 1;
    this.consecutiveWrong = 0;
    this.noteActivity();

    this.emitter.emit('hint:unlocked', { index, text });
    this.showLine(source === 'auto' ? `小轨：${text}` : text);
    this.emitState();
    return text;
  }

  /**
   * 流程⑦重玩：LevelView.onRestartClick() 清理界面后调用，恢复本关初始进度并发出新状态。
   * 下一步仍在当前 LevelView.applyState() 重新显示首场景；不会进入下一关。
   */
  reset(): void {
    this.runGeneration += 1;
    this.train?.reset();
    this.inventory = [];
    this.collectedItemIds.clear();
    this.selectedItemId = null;
    this.revealed.clear();
    this.consumed.clear();
    this.status = 'playing';
    this.timeoutWait = null;
    // 图鉴保留累计发现记录，本局彩蛋和场景从头开始。
    this.activeEggs.clear();
    this.failureReason = null;
    this.attempts = 0;
    this.elapsedSec = 0;
    this.serverScore = {};
    this.hintsUnlocked = 0;
    this.lastActivitySec = 0;
    this.consecutiveWrong = 0;
    this.lastLine = null;
    this.cooldownUntilSec = 0;
    this.currentView = this.initialView;
    this.resetScenes();
    if (this.config.openingText) this.showLine(this.config.openingText);
    this.emitState();
  }

  /** 第七站的控制入口。B 侧只能查看检测记录，不能操作 A/C 或发车。 */
  commandTrain(command: TrainCommand): boolean {
    if (!this.train || !this.canInteract() || this.currentView !== 'A') return false;
    if (command === 'toggleC' && !this.hasItem('c_shaft_installed')) {
      this.showLine('C 道岔的操作杆不见了。');
      this.emitState();
      return false;
    }
    const result = this.train.command(command);
    this.noteActivity();
    if (result.ok) this.lastLine = null;
    if (result.text) this.showLine(result.text);
    if (result.ok) this.emitSync({ type: 'train', snapshot: this.train.snapshot() });
    this.emitState();
    return result.ok;
  }

  getTrainModel(): TrainModel | null {
    if (!this.train) return null;
    const model = this.train.getModel();
    const shaftInstalled = this.hasItem('c_shaft_installed');
    return { ...model, shaftInstalled,
      operatorStatus: !shaftInstalled && model.phase === 'round2b' && !model.running
        ? '列车停靠机械楼。C 道岔缺少操作杆。' : model.operatorStatus };

  }

  /** 本地不计算分数或排名，只接收当前已通关轮次的有效服务端成绩。 */
  setServerScore(result: ServerScore): void {
    if (this.status !== 'success') return;
    if (typeof result.score !== 'number' || !Number.isFinite(result.score) || result.score < 0
      || typeof result.rank !== 'number' || !Number.isInteger(result.rank) || result.rank < 1) return;
    this.serverScore = { score: result.score, rank: result.rank,
      ...(typeof result.isNewBest === 'boolean' ? { isNewBest: result.isNewBest } : {}),
      scoreRuleVersion: result.scoreRuleVersion };
  }

  /**
   * 结果交接数据：LevelView.notifyFinish() 或退出流程从这里读取回顾和存档快照。
   * 成功时附带下一关编号，供外层结算页面导航；本方法只组装数据，不直接切换页面。
   * 回顾不包含正确答案；中途退出时，外层可用快照继续本轮。
   */
  getReview(): LevelReview {
    const collectedItems: LevelReview['collectedItems'] = [];
    this.collectedItemIds.forEach((itemId) => {
      const item = itemConfigOf(this.config.items, itemId);
      if (item && !item.hidden) collectedItems.push({ itemId, name: item.name });
    });
    const review: LevelReview = {
      ...(this.status === 'success' ? this.serverScore : {}),
      levelId: this.config.levelId,
      title: this.config.title,
      status: this.status,
      elapsedSec: this.elapsedSec,
      items: this.getInventory(),
      collectedItems,
      nextLevelId: this.status === 'success' ? nextLevelId(this.config.levelId) : null,
      unlockedNodeIds: this.status === 'success' ? this.config.rewards.progress.slice() : [],
      progress: this.getSnapshot(),
    };
    if (this.status === 'failed' && this.failureReason) {
      review.failureReason = this.failureReason;
    }
    const eggs = this.config.eggs ?? [];
    if (eggs.length > 0) {
      const found = eggs.filter((egg) => this.discoveredEggs.has(egg.eggId));
      review.eggs = {
        found: found.length,
        total: eggs.length,
        titles: found.map((egg) => egg.title),
      };
    }
    return review;
  }

  private maxAttempts(): number {
    if (!this.config.puzzle) return DEFAULT_MAX_ATTEMPTS;
    return this.config.puzzle.maxAttempts ?? DEFAULT_MAX_ATTEMPTS;
  }

  private timeLeftSec(): number | null {
    if (this.config.timeLimitSec === undefined) return null;
    return Math.max(0, Math.ceil(this.config.timeLimitSec - this.elapsedSec));
  }

  private cooldownLeftSec(): number {
    return Math.max(0, Math.ceil(this.cooldownUntilSec - this.elapsedSec));
  }

  /** 返回控件所需的规格，不包含正确答案；配置合法性由 LevelConfig 保证。 */
  private inputSpec(): InputSpec {
    const puzzle = this.config.puzzle;
    // 没 puzzle 的关卡（靠 completes 的 use 热点通关）不需要输入控件
    if (!puzzle) return { kind: 'none', digitCount: 0, fields: [] };

    const kind = puzzle.input ?? 'none';

    if (kind === 'numberpad' && Array.isArray(puzzle.answer)) {
      return { kind, digitCount: puzzle.answer.length, fields: [] };
    }

    if (kind === 'form' && !Array.isArray(puzzle.answer)) {
      const fields = Object.keys(puzzle.answer).map((label) => ({
        label,
        options: puzzle.fieldOptions ? puzzle.fieldOptions[label] : [],
      }));
      return { kind, digitCount: 0, fields };
    }

    return { kind: 'none', digitCount: 0, fields: [] };
  }

  private hasItem(itemId: string): boolean {
    return this.inventory.some((item) => item.itemId === itemId);
  }

  private showLine(text: string): void {
    this.lastLine = text;
    this.emitter.emit('line:shown', { text });
  }

  /** 判断一次性操作是否已完成；查看类热点保持可重复阅读。 */
  private isHotspotConsumed(nodeId: string): boolean {
    if (this.consumed.has(nodeId)) return true;
    const group = this.index.nodes.get(nodeId)?.hotspot.pickupGroup;
    if (!group) return false;
    for (const [id, entry] of this.index.nodes) {
      if (entry.hotspot.pickupGroup === group && this.consumed.has(id)) return true;
    }
    return false;
  }

  /** 过滤其他视角、其他场景和未满足显示条件的热点，供 getState() 生成当前可见内容。 */
  private getVisibleHotspots(): HotspotRuntime[] {
    const hotspots: HotspotRuntime[] = [];
    const sceneId = this.scenes[this.currentView];
    for (const hotspot of this.config.views[this.currentView].hotspots) {
      // 多场景视角（sceneId 非 null）：只画本场景的热点。
      // 校验层保证这种视角里每个热点都写了 scene，所以这里不会误杀
      if (sceneId !== null && hotspot.scene !== sceneId) continue;
      if (hotspot.hiddenByDefault && !this.revealed.has(hotspot.nodeId)) continue;
      hotspots.push({
        nodeId: hotspot.nodeId,
        ...(hotspot.placeholderLabel ? { placeholderLabel: hotspot.placeholderLabel } : {}),
        rect: [...hotspot.rect] as [number, number, number, number],
        action: hotspot.action,
        enabled:
          this.hasAllRequired(hotspot) &&
          !(hotspot.action !== 'submit' && this.isHotspotConsumed(hotspot.nodeId)),
        // 注意：答错惩罚**不**把 enabled 置 false。置了的话适配层就不会派发点击，
        // 保留点击响应，由 click 返回 'cooldown' 并提示剩余时间，避免操作无反馈。
        done: this.isHotspotConsumed(hotspot.nodeId),
      });
    }
    return hotspots;
  }

  /**
   * 状态变化的公共出口：先按道具状态执行场景重定向，再生成可见状态。
   * 下一步发 state:changed → LevelView.applyState()；界面据此决定换背景还是只刷新热点。
   * 这里不加载图片，也不等待网络，避免把规则推进绑在资源返回时间上。
   */
  private emitState(): void {
    for (const viewId of ['A', 'B'] as ViewId[]) {
      const id = this.scenes[viewId];
      const redirect = id ? this.config.views[viewId].scenes?.[id]?.redirectWhen : undefined;
      if (redirect && this.hasItem(redirect.itemId)) this.scenes[viewId] = redirect.sceneId;
    }
    this.emitter.emit('state:changed', this.getState());
  }
}
