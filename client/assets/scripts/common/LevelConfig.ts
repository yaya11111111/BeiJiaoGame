/**
 * 关卡配置的解析与校验。配置是 unknown JSON，必须先过这里再交给 LevelRuntime。
 *
 * 校验比看起来严，是因为关卡配置写错是最高频的故障源，而且「死局」这类错
 * 只在玩到一半才暴露、极难排查，所以在加载阶段就拦下并指明是哪个字段。
 *
 * 本文件不 import 任何 cc 模块。
 */

import type {
  EggConfig,
  EggGlowConfig,
  EggKnockConfig,
  FinishCardConfig,
  HotspotConfig,
  RevealOverlayConfig,
  StampAnimationConfig,
  ItemConfig,
  LevelConfig,
  PuzzleAnswer,
  PuzzleConfig,
  SceneConfig,
  ViewConfig,
  ViewId,
} from './LevelTypes';
import { setToArray } from './Collections';

export class LevelConfigError extends Error {
  constructor(levelId: string, detail: string) {
    super(`关卡配置错误 [${levelId}]：${detail}`);
    this.name = 'LevelConfigError';
  }
}

const VIEW_IDS: ViewId[] = ['A', 'B'];
const HOTSPOT_ACTIONS = ['pickup', 'inspect', 'submit', 'use', 'goto'] as const;
const PUZZLE_TYPES = ['route_rebuild', 'number_match', 'time_order', 'item_combine'] as const;
const INPUT_KINDS = ['none', 'numberpad', 'form'] as const;

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

// 不用 Array.prototype.includes：Cocos 的 target 是 ES2015，而 includes 是 ES2016
function isOneOf<T extends string>(list: readonly T[], value: unknown): value is T {
  return typeof value === 'string' && (list as readonly string[]).indexOf(value) !== -1;
}

function requireString(levelId: string, obj: Record<string, unknown>, key: string, where: string): string {
  const v = obj[key];
  if (typeof v !== 'string' || v.length === 0) {
    throw new LevelConfigError(levelId, `${where}.${key} 必须是非空字符串，实际是 ${JSON.stringify(v)}`);
  }
  return v;
}

function requireStringArray(levelId: string, obj: Record<string, unknown>, key: string, where: string): string[] {
  const v = obj[key];
  if (!Array.isArray(v) || v.some((item) => typeof item !== 'string')) {
    throw new LevelConfigError(levelId, `${where}.${key} 必须是字符串数组，实际是 ${JSON.stringify(v)}`);
  }
  return v as string[];
}

function parseHotspot(levelId: string, raw: unknown, where: string, seenNodeIds: Set<string>): HotspotConfig {
  if (!isPlainObject(raw)) {
    throw new LevelConfigError(levelId, `${where} 必须是对象`);
  }

  const nodeId = requireString(levelId, raw, 'nodeId', where);
  if (seenNodeIds.has(nodeId)) {
    throw new LevelConfigError(levelId, `${where}.nodeId 重复：${nodeId}`);
  }
  seenNodeIds.add(nodeId);

  const rect = raw.rect;
  if (!Array.isArray(rect) || rect.length !== 4 || rect.some((n) => typeof n !== 'number' || !Number.isFinite(n))) {
    throw new LevelConfigError(levelId, `${where}.rect 必须是 4 个数字 [x, y, w, h]，实际是 ${JSON.stringify(rect)}`);
  }
  const [x, y, w, h] = rect as number[];
  if (w <= 0 || h <= 0) {
    throw new LevelConfigError(levelId, `${where}.rect 的宽高必须大于 0，实际是 w=${w} h=${h}`);
  }

  if (!isOneOf(HOTSPOT_ACTIONS, raw.action)) {
    throw new LevelConfigError(
      levelId,
      `${where}.action 必须是 ${HOTSPOT_ACTIONS.join(' / ')} 之一，实际是 ${JSON.stringify(raw.action)}`,
    );
  }

  const hotspot: HotspotConfig = {
    nodeId,
    rect: [x, y, w, h],
    action: raw.action,
  };

  if (raw.placeholderLabel !== undefined) {
    hotspot.placeholderLabel = requireString(levelId, raw, 'placeholderLabel', where);
  }
  if (raw.itemId !== undefined) {
    // 字符串 = 拿一件；数组 = 一次拿多件（工具盒那种）
    if (Array.isArray(raw.itemId)) {
      const ids = requireStringArray(levelId, raw, 'itemId', where);
      if (ids.length === 0) {
        throw new LevelConfigError(levelId, `${where}.itemId 写成数组时不能为空`);
      }
      hotspot.itemId = ids;
    } else {
      hotspot.itemId = requireString(levelId, raw, 'itemId', where);
    }
  }
  if (raw.text !== undefined) hotspot.text = requireString(levelId, raw, 'text', where);
  if (raw.requiresItem !== undefined) {
    // 写字符串 = 一件；写数组 = 这几件**都得有**（第 2 关拼合要三块齐）
    if (Array.isArray(raw.requiresItem)) {
      const list = requireStringArray(levelId, raw, 'requiresItem', where);
      if (list.length === 0) {
        throw new LevelConfigError(levelId, `${where}.requiresItem 写成数组时不能为空`);
      }
      hotspot.requiresItem = list;
    } else {
      hotspot.requiresItem = requireString(levelId, raw, 'requiresItem', where);
    }
  }
  if (raw.revealsNode !== undefined) hotspot.revealsNode = requireString(levelId, raw, 'revealsNode', where);
  if (raw.hiddenByDefault !== undefined) {
    if (typeof raw.hiddenByDefault !== 'boolean') {
      throw new LevelConfigError(levelId, `${where}.hiddenByDefault 必须是布尔值`);
    }
    hotspot.hiddenByDefault = raw.hiddenByDefault;
  }
  // 场景：这个热点属于哪个场景、点了切到哪个场景。存在性（指向的场景在不在）
  // 要等整个 views 解析完才知道，放在 parseView 里统一查
  if (raw.scene !== undefined) hotspot.scene = requireString(levelId, raw, 'scene', where);
  if (raw.gotoScene !== undefined) hotspot.gotoScene = requireString(levelId, raw, 'gotoScene', where);

  if (hotspot.action === 'pickup' && !hotspot.itemId) {
    throw new LevelConfigError(levelId, `${where} 的 action 是 pickup，必须提供 itemId`);
  }

  if (raw.acceptedItems !== undefined) {
    const accepted = requireStringArray(levelId, raw, 'acceptedItems', where);
    if (accepted.length === 0) {
      throw new LevelConfigError(levelId, `${where}.acceptedItems 不能是空数组`);
    }
    hotspot.acceptedItems = accepted;
  }
  if (raw.choices !== undefined) {
    const choices = requireStringArray(levelId, raw, 'choices', where);
    if (choices.length === 0) {
      throw new LevelConfigError(levelId, `${where}.choices 不能是空数组`);
    }
    hotspot.choices = choices;
  }
  if (raw.correctChoice !== undefined) {
    hotspot.correctChoice = requireString(levelId, raw, 'correctChoice', where);
  }
  if (raw.code !== undefined) {
    const code = requireStringArray(levelId, raw, 'code', where);
    if (code.length === 0) {
      throw new LevelConfigError(levelId, `${where}.code 不能是空数组`);
    }
    const bad = code.filter((digit) => !/^[0-9]$/.test(digit));
    if (bad.length > 0) {
      // 数字键盘打不出来的东西 —— 玩家永远输不对
      throw new LevelConfigError(
        levelId,
        `${where}.code 里有数字键盘打不出来的项：${bad.join(', ')}（只能是一位 0-9，死局）`,
      );
    }
    hotspot.code = code;
  }
  if (raw.consumes !== undefined) hotspot.consumes = requireStringArray(levelId, raw, 'consumes', where);
  if (raw.produces !== undefined) {
    // 字符串 = 产出一件；数组 = 一次产出多件（工具盒同时给印章和磁吸杆）
    if (Array.isArray(raw.produces)) {
      const ids = requireStringArray(levelId, raw, 'produces', where);
      if (ids.length === 0) {
        throw new LevelConfigError(levelId, `${where}.produces 写成数组时不能为空`);
      }
      hotspot.produces = ids;
    } else {
      hotspot.produces = requireString(levelId, raw, 'produces', where);
    }
  }
  if (raw.completes !== undefined) {
    if (typeof raw.completes !== 'boolean') {
      throw new LevelConfigError(levelId, `${where}.completes 必须是布尔值`);
    }
    hotspot.completes = raw.completes;
  }
  if (raw.prompt !== undefined) hotspot.prompt = requireString(levelId, raw, 'prompt', where);
  if (raw.successText !== undefined) hotspot.successText = requireString(levelId, raw, 'successText', where);
  if (raw.rejectText !== undefined) hotspot.rejectText = requireString(levelId, raw, 'rejectText', where);
  // 「缺什么就说什么」的话。挂在没写 requiresItem 的热点上永远不会被念到 ——
  // 那就是静默不生效，和 detailKey 一个道理，加载时就拦掉
  if (raw.requireText !== undefined) {
    if (raw.requiresItem === undefined) {
      throw new LevelConfigError(
        levelId,
        `${where}.requireText 要配合 requiresItem 用（没写 requiresItem 就没有「缺东西」这个状态）`,
      );
    }
    hotspot.requireText = requireString(levelId, raw, 'requireText', where);
  }
  // 密码门输错的罚站秒数。必须是正数 —— 写 0 是「关掉惩罚」的意图，那就别写这个字段，
  // 写 0 会被当成配置错误拦下来（免得有人以为 0 和「不填」一个意思却其实没生效）
  if (raw.wrongCooldownSec !== undefined) {
    if (typeof raw.wrongCooldownSec !== 'number' || !(raw.wrongCooldownSec > 0)) {
      throw new LevelConfigError(levelId, `${where}.wrongCooldownSec 必须是 > 0 的数字`);
    }
    hotspot.wrongCooldownSec = raw.wrongCooldownSec;
  }
  // 特写图。只校验「非空字符串」—— 图在不在是运行时的事（找不到就只打日志不弹），
  // 加载期读不到资源，在这儿查不了
  if (raw.detailKey !== undefined) hotspot.detailKey = requireString(levelId, raw, 'detailKey', where);
  if (raw.followupNode !== undefined) hotspot.followupNode = requireString(levelId, raw, 'followupNode', where);
  if (raw.detailOnDoubleTap !== undefined) {
    if (typeof raw.detailOnDoubleTap !== 'boolean' || !raw.detailKey) throw new LevelConfigError(levelId, `${where}.detailOnDoubleTap 必须配合 detailKey 且为布尔值`);
    hotspot.detailOnDoubleTap = raw.detailOnDoubleTap;
  }
  if (raw.inspectDoneKey !== undefined) hotspot.inspectDoneKey = requireString(levelId, raw, 'inspectDoneKey', where);
  if (raw.detailRect !== undefined) {
    const rect = raw.detailRect;
    if ((!hotspot.detailKey && !hotspot.inspectDoneKey) || !Array.isArray(rect) || rect.length !== 4 || rect.some(n => typeof n !== 'number' || !Number.isFinite(n)) || rect[0] < 0 || rect[1] < 0 || rect[2] <= 0 || rect[3] <= 0) throw new LevelConfigError(levelId, `${where}.detailRect 必须配合 detailKey 或 inspectDoneKey，且为有效区域`);
    hotspot.detailRect = rect.slice() as [number, number, number, number];
  }

  if (raw.detailAnimation !== undefined) {
    if (!hotspot.detailKey || (raw.detailAnimation !== 'pop' && raw.detailAnimation !== 'rise' && raw.detailAnimation !== 'zoom')) {
      throw new LevelConfigError(levelId, `${where}.detailAnimation 须配合 detailKey，且只能是 pop、rise 或 zoom`);
    }
    hotspot.detailAnimation = raw.detailAnimation;
  }

  // 成功后的局部表现：只对 use 有意义。inspect / pickup 没有「操作成功」这个时机，
  // 配了就是静默不生效 —— 和 detailKey 一样，加载时就拦掉
  if (raw.revealOverlay !== undefined) {
    if (hotspot.action !== 'use') {
      throw new LevelConfigError(
        levelId,
        `${where}.revealOverlay 只支持 action 为 use 的热点，当前是 ${hotspot.action}`,
      );
    }
    if (!isPlainObject(raw.revealOverlay)) {
      throw new LevelConfigError(
        levelId,
        `${where}.revealOverlay 必须是对象 { assetKey, rect?, fadeSec?, gotoSceneAfter? }`,
      );
    }
    const at = `${where}.revealOverlay`;
    const overlay: RevealOverlayConfig = {
      assetKey: requireString(levelId, raw.revealOverlay, 'assetKey', at),
    };
    if (raw.revealOverlay.mode !== undefined) {
      if (raw.revealOverlay.mode !== 'patch' && raw.revealOverlay.mode !== 'sprite') {
        throw new LevelConfigError(levelId, `${at}.mode 必须是 'patch' 或 'sprite'`);
      }
      overlay.mode = raw.revealOverlay.mode;
    }
    if (raw.revealOverlay.fit !== undefined) {
      if (raw.revealOverlay.fit !== 'contain' && raw.revealOverlay.fit !== 'stretch') {
        throw new LevelConfigError(levelId, `${at}.fit 必须是 'contain' 或 'stretch'`);
      }
      if (overlay.mode !== 'sprite' || raw.revealOverlay.rect === undefined) {
        throw new LevelConfigError(levelId, `${at}.fit 只支持带 rect 的 sprite 叠图`);
      }
      overlay.fit = raw.revealOverlay.fit;
    }
    if (raw.revealOverlay.rect !== undefined) {
      const r = raw.revealOverlay.rect;
      if (!Array.isArray(r) || r.length !== 4 || r.some((n) => typeof n !== 'number' || !Number.isFinite(n))) {
        throw new LevelConfigError(
          levelId,
          `${at}.rect 必须是 4 个数字 [x, y, w, h]，实际是 ${JSON.stringify(r)}`,
        );
      }
      const [rx, ry, rw, rh] = r as number[];
      if (rw <= 0 || rh <= 0) {
        throw new LevelConfigError(levelId, `${at}.rect 的宽高必须大于 0，实际是 w=${rw} h=${rh}`);
      }
      overlay.rect = [rx, ry, rw, rh];
    }
    if (raw.revealOverlay.fadeSec !== undefined) {
      if (typeof raw.revealOverlay.fadeSec !== 'number' || !(raw.revealOverlay.fadeSec > 0)) {
        throw new LevelConfigError(levelId, `${at}.fadeSec 必须是大于 0 的数字`);
      }
      overlay.fadeSec = raw.revealOverlay.fadeSec;
    }
    if (raw.revealOverlay.gotoSceneAfter !== undefined) {
      overlay.gotoSceneAfter = requireString(levelId, raw.revealOverlay, 'gotoSceneAfter', at);
      if (hotspot.gotoScene) {
        throw new LevelConfigError(
          levelId,
          `${where} 同时写了 gotoScene 和 revealOverlay.gotoSceneAfter —— 前者会立刻切走，动画没机会播，只能留一个`,
        );
      }
    }
    hotspot.revealOverlay = overlay;
  }

  // 盖章按压动画：同样只对 use 有意义（「操作成功」这个时机）
  if (raw.stampAnimation !== undefined) {
    if (hotspot.action !== 'use') {
      throw new LevelConfigError(
        levelId,
        `${where}.stampAnimation 只支持 action 为 use 的热点，当前是 ${hotspot.action}`,
      );
    }
    if (!isPlainObject(raw.stampAnimation)) {
      throw new LevelConfigError(
        levelId,
        `${where}.stampAnimation 必须是对象 { stageKey, stampKey, stampRect, pressSec?, holdSec?, releaseSec? }`,
      );
    }
    const at = `${where}.stampAnimation`;
    const anim: StampAnimationConfig = {
      stampKey: requireString(levelId, raw.stampAnimation, 'stampKey', at),
      stampRect: [0, 0, 1, 1],
    };
    if (raw.stampAnimation.stageKey !== undefined) {
      anim.stageKey = requireString(levelId, raw.stampAnimation, 'stageKey', at);
    }
    if (raw.stampAnimation.resultKey !== undefined) {
      anim.resultKey = requireString(levelId, raw.stampAnimation, 'resultKey', at);
    }
    if (raw.stampAnimation.stageAreaRatio !== undefined) {
      if (typeof raw.stampAnimation.stageAreaRatio !== 'number' || !(raw.stampAnimation.stageAreaRatio > 0)) {
        throw new LevelConfigError(levelId, `${at}.stageAreaRatio 必须是大于 0 的数字`);
      }
      anim.stageAreaRatio = raw.stampAnimation.stageAreaRatio;
    }
    if (raw.stampAnimation.stampScale !== undefined) {
      if (typeof raw.stampAnimation.stampScale !== 'number' || !(raw.stampAnimation.stampScale > 0)) {
        throw new LevelConfigError(levelId, `${at}.stampScale 必须是大于 0 的数字`);
      }
      anim.stampScale = raw.stampAnimation.stampScale;
    }
    if (raw.stampAnimation.stampAngleDeg !== undefined) {
      if (typeof raw.stampAnimation.stampAngleDeg !== 'number' || !Number.isFinite(raw.stampAnimation.stampAngleDeg)) {
        throw new LevelConfigError(levelId, `${at}.stampAngleDeg 必须是数字（度）`);
      }
      anim.stampAngleDeg = raw.stampAnimation.stampAngleDeg;
    }
    const r = raw.stampAnimation.stampRect;
    if (!Array.isArray(r) || r.length !== 4 || r.some((n) => typeof n !== 'number' || !Number.isFinite(n))) {
      throw new LevelConfigError(
        levelId,
        `${at}.stampRect 必须是 4 个数字 [x, y, w, h]，实际是 ${JSON.stringify(r)}`,
      );
    }
    const [sx, sy, sw, sh] = r as number[];
    if (sw <= 0 || sh <= 0) {
      throw new LevelConfigError(levelId, `${at}.stampRect 的宽高必须大于 0，实际是 w=${sw} h=${sh}`);
    }
    anim.stampRect = [sx, sy, sw, sh];
    for (const key of ['pressSec', 'holdSec', 'releaseSec'] as const) {
      if (raw.stampAnimation[key] !== undefined) {
        const value = raw.stampAnimation[key];
        if (typeof value !== 'number' || !(value > 0)) {
          throw new LevelConfigError(levelId, `${at}.${key} 必须是大于 0 的数字`);
        }
        anim[key] = value;
      }
    }
    hotspot.stampAnimation = anim;
  }

  // 顺序有讲究：先查「这个动作压根不该有这些字段」，再查字段之间配不配得上。
  // 反过来写的话，在 pickup 上误写 choices 会报「必须配 correctChoice」——
  // 那句话把人往错的方向引，真正的问题是 pickup 不该有 choices
  if (
    hotspot.action !== 'use' &&
    (hotspot.acceptedItems ||
      hotspot.code ||
      hotspot.wrongCooldownSec !== undefined ||
      hotspot.choices ||
      hotspot.correctChoice ||
      hotspot.consumes ||
      hotspot.produces ||
      hotspot.completes)
  ) {
    throw new LevelConfigError(
      levelId,
      `${where} 的 action 是 ${hotspot.action}，却写了 acceptedItems / code / wrongCooldownSec / ` +
        'choices / correctChoice / consumes / produces / completes —— 这几个字段只有 action 为 use 时才生效',
    );
  }

  // 罚站只对「带 code 的密码门」有意义。配在挑道具/选选项的门上，玩家根本不会
  // 有「输错密码」这个动作，等于静默不生效 —— 和 detailKey 一样，宁可加载时就报错
  if (hotspot.wrongCooldownSec !== undefined && !hotspot.code) {
    throw new LevelConfigError(
      levelId,
      `${where}.wrongCooldownSec 只支持配了 code 的密码门（当前这个 use 热点没写 code）`,
    );
  }

  // 特写图的触发路按 action 分：inspect 点击时、use 成功后、pickup 拾取时；
  // submit 上配的那张是**答题通关后的完结图**（LevelView 在 level:success 时弹）。
  // 配在别的 action 上就是**静默不生效** —— 玩家永远看不到那张图，而配置里明明写着。
  // 和上面那条「非 use 写 choices」同一个道理：宁可加载时就报错
  if (
    hotspot.detailKey &&
    hotspot.action !== 'inspect' &&
    hotspot.action !== 'use' &&
    hotspot.action !== 'pickup' &&
    hotspot.action !== 'submit'
  ) {
    throw new LevelConfigError(
      levelId,
      `${where}.detailKey 只支持 action 为 inspect（点击时弹）、use（操作成功后弹）、` +
        `pickup（拾取时弹）或 submit（答题通关后的完结图），当前是 ${hotspot.action}`,
    );
  }

  // goto 是纯导航：只认 gotoScene。没有 gotoScene 的 goto 点了什么都不发生
  if (hotspot.action === 'goto' && !hotspot.gotoScene) {
    throw new LevelConfigError(
      levelId,
      `${where} 的 action 是 goto，必须配 gotoScene（点了切到哪个场景）`,
    );
  }
  // gotoScene 有三种用法：goto 是「点一下就过去」，use 是「用成功后顺便过去」
  // （第 2 关 B 视角把三块碎片拼合完，背景要从旧地图换成新地图），
  // pickup 是「拿走东西后顺便过去」（第 3 关从打开的密码箱取走灯 → 换成取走后的右侧场景）
  if (
    hotspot.action !== 'goto' &&
    hotspot.action !== 'use' &&
    hotspot.action !== 'pickup' &&
    hotspot.gotoScene !== undefined
  ) {
    throw new LevelConfigError(
      levelId,
      `${where}.gotoScene 只支持 action 为 goto（点一下就过去）、use 或 pickup（成功后过去）的热点，` +
        `当前是 ${hotspot.action}`,
    );
  }

  if (raw.form !== undefined) {
    if (hotspot.action !== 'use' || !isPlainObject(raw.form) || !isPlainObject(raw.form.answer) || !isPlainObject(raw.form.fieldOptions)) {
      throw new LevelConfigError(levelId, `${where}.form 必须是 use 热点的多字段表单`);
    }
    const answer: Record<string, string> = {}; const fieldOptions: Record<string, string[]> = {};
    for (const label of Object.keys(raw.form.answer)) {
      const value = raw.form.answer[label];
      const options = raw.form.fieldOptions[label];
      if (!label || typeof value !== 'string' || !Array.isArray(options) || options.some(v => typeof v !== 'string') || options.indexOf(value) < 0) {
        throw new LevelConfigError(levelId, `${where}.form 字段候选项必须包含正确答案`);
      }
      answer[label] = value; fieldOptions[label] = options.slice();
    }
    if (!Object.keys(answer).length) throw new LevelConfigError(levelId, `${where}.form 不得为空`);
    hotspot.form = { answer, fieldOptions };
  }
  if (raw.buttonLabel !== undefined) hotspot.buttonLabel = requireString(levelId, raw, 'buttonLabel', where);
  if (raw.rightBottomSlot !== undefined) {
    if (!raw.buttonLabel || !Number.isInteger(raw.rightBottomSlot) || (raw.rightBottomSlot as number) < 0) throw new LevelConfigError(levelId, `${where}.rightBottomSlot 必须配合 buttonLabel，且为非负整数`);
    hotspot.rightBottomSlot = raw.rightBottomSlot as number;
  }
  if (raw.rightDock !== undefined) {
    if (!raw.buttonLabel || !Number.isInteger(raw.rightDock) || (raw.rightDock as number) < 0) throw new LevelConfigError(levelId, `${where}.rightDock 必须配合 buttonLabel，且为非负整数`);
    hotspot.rightDock = raw.rightDock as number;
  }
  if (raw.buttonStyle !== undefined) {
    if (!hotspot.buttonLabel || (raw.buttonStyle !== 'compact' && raw.buttonStyle !== 'fill' && raw.buttonStyle !== 'plaque')) throw new LevelConfigError(levelId, `${where}.buttonStyle 必须配合 buttonLabel，使用 compact、fill 或 plaque`);
    hotspot.buttonStyle = raw.buttonStyle;
  }

  if (raw.clickChoice !== undefined) {
    if (hotspot.action !== 'use' || typeof raw.clickChoice !== 'string' || !hotspot.choices || hotspot.choices.indexOf(raw.clickChoice) < 0) throw new LevelConfigError(levelId, `${where}.clickChoice 必须来自 choices`);
    hotspot.clickChoice = raw.clickChoice;
  }
  // action 是 use 却一个输入门都没给 → 玩家做什么都对，这个热点没有意义
  if (
    hotspot.action === 'use' &&
    !hotspot.acceptedItems &&
    !hotspot.code &&
    !hotspot.choices &&
    !hotspot.requiresItem &&
    !hotspot.form
  ) {
    throw new LevelConfigError(
      levelId,
      `${where} 的 action 是 use，必须提供 acceptedItems（认可哪些道具）、code（要输的密码）、` +
        'choices（现场摆着的几个选项）或 requiresItem（手上得有这几件，齐了点一下就成）之一',
    );
  }
  if (hotspot.choices && !hotspot.correctChoice) {
    throw new LevelConfigError(levelId, `${where}.choices 必须配 correctChoice（哪个选项对）`);
  }
  if (hotspot.choices && hotspot.correctChoice && hotspot.choices.indexOf(hotspot.correctChoice) === -1) {
    // 和表单的 fieldOptions 是同一类死局：玩家选遍所有选项都过不去
    throw new LevelConfigError(
      levelId,
      `${where}.correctChoice "${hotspot.correctChoice}" 不在 choices 里，玩家选遍所有选项也过不去（死局）`,
    );
  }

  return hotspot;
}

function parseView(levelId: string, raw: unknown, viewId: ViewId, seenNodeIds: Set<string>): ViewConfig {
  const where = `views.${viewId}`;
  if (!isPlainObject(raw)) {
    throw new LevelConfigError(levelId, `${where} 必须是对象`);
  }

  // 允许省略 viewId，以键名为准；写了就必须一致，防止复制粘贴改漏
  if (raw.viewId !== undefined && raw.viewId !== viewId) {
    throw new LevelConfigError(
      levelId,
      `${where}.viewId 与键名不一致：键名是 ${viewId}，字段写的是 ${JSON.stringify(raw.viewId)}`,
    );
  }

  const hotspotsRaw = raw.hotspots;
  if (!Array.isArray(hotspotsRaw)) {
    throw new LevelConfigError(levelId, `${where}.hotspots 必须是数组`);
  }

  const hotspots = hotspotsRaw.map((h, i) =>
    parseHotspot(levelId, h, `${where}.hotspots[${i}]`, seenNodeIds),
  );

  // 单场景（老写法）和多场景（scenes）二选一。两个都给 / 都不给都要报错 ——
  // 两个都给的话，运行时用哪个都说得通，那就一定会有人写错却看不出来
  const hasScenes = raw.scenes !== undefined;
  if (hasScenes && raw.assetKey !== undefined) {
    throw new LevelConfigError(
      levelId,
      `${where} 同时写了 assetKey 和 scenes —— 只能二选一（一张图的视角用 assetKey，要切图的视角用 scenes）`,
    );
  }

  // 多场景视角：**每个热点都必须写明属于哪个场景**。不写的话它会每个场景都出现 ——
  // 那种错在真机上看着像「热点跑到别的图上去了」，比报错难查得多。
  // 单场景视角反过来：带了 scene 没有意义，也拦掉
  if (hasScenes) {
    const missing = hotspots.filter((h) => h.scene === undefined).map((h) => h.nodeId);
    if (missing.length > 0) {
      throw new LevelConfigError(
        levelId,
        `${where} 用了 scenes（多场景），每个热点都要写 scene 说明属于哪个场景，` +
          `这几个没写：${missing.join(', ')}`,
      );
    }
  } else {
    const withScene = hotspots.filter((h) => h.scene !== undefined).map((h) => h.nodeId);
    if (withScene.length > 0) {
      throw new LevelConfigError(
        levelId,
        `${where} 没写 scenes（单场景视角），热点不该带 scene，这几个带了：${withScene.join(', ')}`,
      );
    }
    // 单场景视角没有「别的场景」可切 —— 带 gotoScene 的热点点了会静默什么都不发生
    const withGoto = hotspots.filter((h) => h.gotoScene !== undefined).map((h) => h.nodeId);
    if (withGoto.length > 0) {
      throw new LevelConfigError(
        levelId,
        `${where} 没写 scenes（单场景视角），热点不该带 gotoScene（没有别的场景可切），` +
          `这几个带了：${withGoto.join(', ')}`,
      );
    }
    const withGotoAfter = hotspots
      .filter((h) => h.revealOverlay?.gotoSceneAfter !== undefined)
      .map((h) => h.nodeId);
    if (withGotoAfter.length > 0) {
      throw new LevelConfigError(
        levelId,
        `${where} 没写 scenes（单场景视角），热点不该带 revealOverlay.gotoSceneAfter，` +
          `这几个带了：${withGotoAfter.join(', ')}`,
      );
    }
  }

  if (!hasScenes) {
    return { viewId, assetKey: requireString(levelId, raw, 'assetKey', where), hotspots };
  }

  const scenes = parseScenes(levelId, raw.scenes, where);
  const initialScene = requireString(levelId, raw, 'initialScene', where);
  if (!scenes[initialScene]) {
    throw new LevelConfigError(
      levelId,
      `${where}.initialScene 指向了不存在的场景 ${JSON.stringify(initialScene)}`,
    );
  }
  // 用 Object.keys 而不是 Object.entries —— 视图那套 tsconfig 的 lib 到 ES2016 为止，
  // entries 是 ES2017（编译期就报错，而且只有 typecheck:view 才看得出来）
  for (const sceneId of Object.keys(scenes)) {
    const scene = scenes[sceneId];
    if (scene.redirectWhen && (!scenes[scene.redirectWhen.sceneId] || scene.redirectWhen.sceneId === sceneId)) throw new LevelConfigError(levelId, `${where}.scenes.${sceneId}.redirectWhen 目标场景无效`);
    if (scene.backScene !== undefined && !scenes[scene.backScene]) {
      throw new LevelConfigError(
        levelId,
        `${where}.scenes.${sceneId}.backScene 指向了不存在的场景 ${JSON.stringify(scene.backScene)}`,
      );
    }
  }
  // 热点引用的场景必须存在 —— 写错了的话那个热点永远不出现（静默不生效），
  // 和 detailKey 一个道理：宁可加载时就报错
  for (const hotspot of hotspots) {
    if (hotspot.scene !== undefined && !scenes[hotspot.scene]) {
      throw new LevelConfigError(
        levelId,
        `${where}.hotspots 里 ${hotspot.nodeId} 的 scene 指向了不存在的场景 ${JSON.stringify(hotspot.scene)}`,
      );
    }
    if (hotspot.gotoScene !== undefined && !scenes[hotspot.gotoScene]) {
      throw new LevelConfigError(
        levelId,
        `${where}.hotspots 里 ${hotspot.nodeId} 的 gotoScene 指向了不存在的场景 ${JSON.stringify(hotspot.gotoScene)}`,
      );
    }
    const after = hotspot.revealOverlay?.gotoSceneAfter;
    if (after !== undefined && !scenes[after]) {
      throw new LevelConfigError(
        levelId,
        `${where}.hotspots 里 ${hotspot.nodeId} 的 revealOverlay.gotoSceneAfter 指向了不存在的场景 ${JSON.stringify(after)}`,
      );
    }
  }

  return { viewId, scenes, initialScene, hotspots };
}

function parseScenes(levelId: string, raw: unknown, where: string): Record<string, SceneConfig> {
  const at = `${where}.scenes`;
  if (!isPlainObject(raw)) {
    throw new LevelConfigError(levelId, `${at} 必须是对象（场景 id → { assetKey, backScene? }）`);
  }
  const sceneIds = Object.keys(raw);
  if (sceneIds.length === 0) {
    throw new LevelConfigError(levelId, `${at} 不能是空的 —— 至少给一个场景`);
  }
  const scenes: Record<string, SceneConfig> = {};
  for (const sceneId of sceneIds) {
    const sceneRaw = (raw as Record<string, unknown>)[sceneId];
    if (!isPlainObject(sceneRaw)) {
      throw new LevelConfigError(levelId, `${at}.${sceneId} 必须是对象`);
    }
    const scene: SceneConfig = {
      assetKey: requireString(levelId, sceneRaw, 'assetKey', `${at}.${sceneId}`),
    };
    if (sceneRaw.redirectWhen !== undefined) {
      if (!isPlainObject(sceneRaw.redirectWhen)) throw new LevelConfigError(levelId, `${at}.${sceneId}.redirectWhen 必须是对象`);
      scene.redirectWhen = {itemId: requireString(levelId,sceneRaw.redirectWhen,'itemId',at), sceneId: requireString(levelId,sceneRaw.redirectWhen,'sceneId',at)};
    }
    if (sceneRaw.backScene !== undefined) {
      scene.backScene = requireString(levelId, sceneRaw, 'backScene', `${at}.${sceneId}`);
    }
    scenes[sceneId] = scene;
  }
  return scenes;
}

/**
 * 解析标准答案。形状决定语义，所以这里同时承担「告诉写配置的人他写的是哪种」的职责：
 * - 数组 → 有序答案
 * - 对象 → 按键答案
 * 写成别的东西（数字、字符串、空对象）时要把话说明白，否则运行时才炸。
 */
function parseAnswer(levelId: string, obj: Record<string, unknown>, where: string): PuzzleAnswer {
  const raw = obj.answer;

  if (Array.isArray(raw)) {
    if (raw.length === 0) {
      throw new LevelConfigError(levelId, `${where}.answer 是数组时不能为空`);
    }
    if (raw.some((v) => typeof v !== 'string')) {
      throw new LevelConfigError(levelId, `${where}.answer 是数组时每一项都必须是字符串`);
    }
    return raw as string[];
  }

  if (isPlainObject(raw)) {
    const keys = Object.keys(raw);
    if (keys.length === 0) {
      throw new LevelConfigError(levelId, `${where}.answer 是对象时不能为空`);
    }
    const keyed: Record<string, string> = {};
    for (const key of keys) {
      const value = raw[key];
      if (typeof value !== 'string' || value.length === 0) {
        throw new LevelConfigError(
          levelId,
          `${where}.answer 是对象时，每一项的值都必须是非空字符串，但 "${key}" 是 ${JSON.stringify(value)}`,
        );
      }
      keyed[key] = value;
    }
    return keyed;
  }

  throw new LevelConfigError(
    levelId,
    `${where}.answer 必须是数组（有序答案）或对象（按键答案），实际是 ${JSON.stringify(raw)}`,
  );
}

function parsePuzzle(levelId: string, raw: unknown): PuzzleConfig {
  const where = 'puzzle';
  if (!isPlainObject(raw)) {
    throw new LevelConfigError(levelId, `${where} 必须是对象`);
  }

  if (!isOneOf(PUZZLE_TYPES, raw.type)) {
    throw new LevelConfigError(
      levelId,
      `${where}.type 必须是 ${PUZZLE_TYPES.join(' / ')} 之一，实际是 ${JSON.stringify(raw.type)}`,
    );
  }

  const puzzle: PuzzleConfig = {
    type: raw.type,
    // 两种输入方式都要它：input 为 none 时是「点一下提交」，
    // 为 numberpad/form 时是「点一下打开输入面板」
    submitNodeId: requireString(levelId, raw, 'submitNodeId', where),
    answer: parseAnswer(levelId, raw, where),
  };

  parseInput(levelId, raw, puzzle);

  if (raw.requiredItems !== undefined) {
    puzzle.requiredItems = requireStringArray(levelId, raw, 'requiredItems', where);
  }
  if (raw.consumes !== undefined) puzzle.consumes = requireStringArray(levelId, raw, 'consumes', where);
  if (raw.maxAttempts !== undefined) {
    if (typeof raw.maxAttempts !== 'number' || !Number.isInteger(raw.maxAttempts) || raw.maxAttempts < 1) {
      throw new LevelConfigError(levelId, `${where}.maxAttempts 必须是 >= 1 的整数`);
    }
    puzzle.maxAttempts = raw.maxAttempts;
  }
  if (raw.wrongCooldownSec !== undefined) {
    if (typeof raw.wrongCooldownSec !== 'number' || !(raw.wrongCooldownSec > 0)) {
      // 0 是常见的写错法 —— 多半是想表达「不惩罚」，那就该整个字段都不写
      throw new LevelConfigError(
        levelId,
        `${where}.wrongCooldownSec 必须是大于 0 的数字；不想惩罚就不要写这个字段，而不是写 0`,
      );
    }
    puzzle.wrongCooldownSec = raw.wrongCooldownSec;
  }

  return puzzle;
}

/**
 * 解析「玩家怎么输入」，并检查输入方式和答案是否自洽。
 *
 * 这里的两条死局检测很关键，因为写错的表现是「这关永远通不了」，
 * 而且只有玩到一半才会发现：
 * - numberpad 只能打 0-9 一位数字，答案里出现 "10" 或字母就永远输不出来
 * - form 的候选项里如果没有正确答案，玩家点遍所有选项都填不对
 */
function parseInput(levelId: string, raw: Record<string, unknown>, puzzle: PuzzleConfig): void {
  const where = 'puzzle';
  const input = raw.input;

  if (input === undefined) {
    puzzle.input = 'none';
    return;
  }
  if (!isOneOf(INPUT_KINDS, input)) {
    throw new LevelConfigError(
      levelId,
      `${where}.input 必须是 ${INPUT_KINDS.join(' / ')} 之一，实际是 ${JSON.stringify(input)}`,
    );
  }
  puzzle.input = input;

  if (input === 'numberpad') {
    if (!Array.isArray(puzzle.answer)) {
      throw new LevelConfigError(levelId, `${where}.input 是 numberpad 时，answer 必须是数字数组`);
    }
    const bad = puzzle.answer.filter((digit) => !/^[0-9]$/.test(digit));
    if (bad.length > 0) {
      throw new LevelConfigError(
        levelId,
        `${where}.answer 里有数字键盘打不出来的项：${bad.join(', ')}（只能是一位 0-9，死局）`,
      );
    }
    return;
  }

  if (input === 'form') {
    if (Array.isArray(puzzle.answer)) {
      throw new LevelConfigError(levelId, `${where}.input 是 form 时，answer 必须写成对象（空名 → 正确答案）`);
    }

    const optionsRaw = raw.fieldOptions;
    if (!isPlainObject(optionsRaw)) {
      throw new LevelConfigError(levelId, `${where}.input 是 form 时必须提供 fieldOptions`);
    }

    const labels = Object.keys(puzzle.answer);
    for (const label of labels) {
      if (optionsRaw[label] === undefined) {
        throw new LevelConfigError(levelId, `${where}.fieldOptions 缺少 "${label}" 这一项的候选项`);
      }
    }
    for (const key of Object.keys(optionsRaw)) {
      if (labels.indexOf(key) === -1) {
        throw new LevelConfigError(
          levelId,
          `${where}.fieldOptions 里的 "${key}" 在 answer 里没有对应的空，两边必须一一对应`,
        );
      }
    }

    const fieldOptions: Record<string, string[]> = {};
    for (const label of labels) {
      const list = optionsRaw[label];
      if (!Array.isArray(list) || list.length === 0 || list.some((v) => typeof v !== 'string')) {
        throw new LevelConfigError(levelId, `${where}.fieldOptions.${label} 必须是至少一项的字符串数组`);
      }
      const values = list as string[];
      if (values.indexOf(puzzle.answer[label]) === -1) {
        throw new LevelConfigError(
          levelId,
          `${where}.fieldOptions.${label} 里没有正确答案，玩家点遍所有选项也填不对（死局）`,
        );
      }
      fieldOptions[label] = values;
    }
    puzzle.fieldOptions = fieldOptions;
  }
}

export function parseLevelConfig(raw: unknown, fallbackId = '<未知关卡>'): LevelConfig {
  if (!isPlainObject(raw)) {
    throw new LevelConfigError(fallbackId, '配置根节点必须是对象');
  }

  const levelId = requireString(fallbackId, raw, 'levelId', '<root>');

  const seenNodeIds = new Set<string>();
  const viewsRaw = raw.views;
  if (!isPlainObject(viewsRaw)) {
    throw new LevelConfigError(levelId, 'views 必须是对象，且包含 A 和 B 两个视角');
  }

  const views = {} as Record<ViewId, ViewConfig>;
  for (const viewId of VIEW_IDS) {
    if (viewsRaw[viewId] === undefined) {
      throw new LevelConfigError(levelId, `views.${viewId} 缺失，单人和双人模式都要求两个视角都存在`);
    }
    views[viewId] = parseView(levelId, viewsRaw[viewId], viewId, seenNodeIds);
  }

  const modeRaw = raw.mode;
  if (!Array.isArray(modeRaw) || modeRaw.length === 0 || modeRaw.some((m) => m !== 'solo' && m !== 'duo')) {
    throw new LevelConfigError(levelId, `mode 必须是 ['solo'] / ['duo'] / ['solo','duo'] 之一`);
  }

  const hints = requireStringArray(levelId, raw, 'hints', '<root>');
  if (hints.length === 0) {
    throw new LevelConfigError(levelId, 'hints 不能为空');
  }

  const rewardsRaw = raw.rewards;
  if (!isPlainObject(rewardsRaw)) {
    throw new LevelConfigError(levelId, 'rewards 必须是对象');
  }

  const puzzle = raw.puzzle === undefined ? undefined : parsePuzzle(levelId, raw.puzzle);

  const config: LevelConfig = {
    levelId,
    chapterId: requireString(levelId, raw, 'chapterId', '<root>'),
    title: requireString(levelId, raw, 'title', '<root>'),
    mode: modeRaw as LevelConfig['mode'],
    views,
    hints,
    rewards: { progress: requireStringArray(levelId, rewardsRaw, 'progress', 'rewards') },
  };
  if (puzzle) config.puzzle = puzzle;

  for (const key of ['openingDialogue', 'closingDialogue'] as const) {
    if (raw[key] === undefined) continue;
    const pages = requireStringArray(levelId, raw, key, '<root>');
    if (!pages.length || pages.some(page => !page.trim())) throw new LevelConfigError(levelId, key + ' 需要非空的剧情段落');
    config[key] = pages;
  }
  if (raw.openingText !== undefined) config.openingText = requireString(levelId, raw, 'openingText', '<root>');
  if (raw.closingText !== undefined) config.closingText = requireString(levelId, raw, 'closingText', '<root>');
  if (raw.autoHint !== undefined) {
    const rule = raw.autoHint;
    if (!isPlainObject(rule) || typeof rule.idleSec !== 'number' || !Number.isFinite(rule.idleSec) ||
        rule.idleSec <= 0 || typeof rule.wrongCount !== 'number' || !Number.isInteger(rule.wrongCount) ||
        rule.wrongCount <= 0) {
      throw new LevelConfigError(levelId, 'autoHint 需要正数 idleSec 和正整数 wrongCount');
    }
    config.autoHint = { idleSec: rule.idleSec, wrongCount: rule.wrongCount };
  }

  if (raw.mechanic !== undefined) {
    if (raw.mechanic !== 'campusTrain' || levelId !== 'L07') {
      throw new LevelConfigError(levelId, 'mechanic 只支持第七站 L07 的 campusTrain');
    }
    config.mechanic = 'campusTrain';
  }
  if (raw.timeLimitSec !== undefined) {
    if (typeof raw.timeLimitSec !== 'number' || !(raw.timeLimitSec > 0)) {
      throw new LevelConfigError(levelId, 'timeLimitSec 必须是大于 0 的数字');
    }
    config.timeLimitSec = raw.timeLimitSec;
  }

  // 通关后完结图停留的秒数。写 0 是「不要停留」的意图，那就别写这个字段 ——
  // 和 wrongCooldownSec 一样的口径，免得有人以为 0 和「不填」一个意思
  if (raw.finishHoldSec !== undefined) {
    if (typeof raw.finishHoldSec !== 'number' || !(raw.finishHoldSec > 0)) {
      throw new LevelConfigError(
        levelId,
        'finishHoldSec 必须是大于 0 的数字；不想停留就不要写这个字段，而不是写 0',
      );
    }
    // 停的必须是**真有的一张完结图**：操作通关热点（completes）或者答题通关的
    // 提交热点（puzzle.submitNodeId）上配了 detailKey。
    // 本关一个都没有的话这几秒就是白停（玩家盯着一个没有图结束画面）。
    // 和 requireText / detailKey 同一个道理：会静默不生效的配置，加载时就拦
    const finishSubmitNodeId = config.puzzle?.submitNodeId;
    let finishDetailCount = 0;
    for (const viewId of VIEW_IDS) {
      for (const hotspot of views[viewId].hotspots) {
        const isFinishHotspot = hotspot.completes || hotspot.nodeId === finishSubmitNodeId;
        if (isFinishHotspot && hotspot.detailKey) finishDetailCount += 1;
      }
    }
    if (finishDetailCount === 0) {
      throw new LevelConfigError(
        levelId,
        'finishHoldSec 要配合「通关热点（completes: true 或 puzzle.submitNodeId）上配了 detailKey」用 —— ' +
          '本关没有任何这种热点，配了也不会生效（通关时没有图可停）',
      );
    }
    config.finishHoldSec = raw.finishHoldSec;
  }

  // 通关后的漫画卡：先正后反，各停一会儿，再交回结算页。
  // 和 finishHoldSec 一样，必须真有「通关热点」才会播；没有就是加载错误
  if (raw.finishCard !== undefined) {
    if (!isPlainObject(raw.finishCard)) {
      throw new LevelConfigError(levelId, 'finishCard 必须是对象 { front, back, holdSec? }');
    }
    const card: FinishCardConfig = {
      front: requireString(levelId, raw.finishCard, 'front', 'finishCard'),
      back: requireString(levelId, raw.finishCard, 'back', 'finishCard'),
    };
    if (raw.finishCard.holdSec !== undefined) {
      if (typeof raw.finishCard.holdSec !== 'number' || !(raw.finishCard.holdSec > 0)) {
        throw new LevelConfigError(
          levelId,
          'finishCard.holdSec 必须是大于 0 的数字；不写就用默认的 1.2 秒',
        );
      }
      card.holdSec = raw.finishCard.holdSec;
    }
    const finishSubmitNodeId = config.puzzle?.submitNodeId;
    const hasFinishHotspot = VIEW_IDS.some((viewId) =>
      views[viewId].hotspots.some(
        (hs) => hs.completes || hs.nodeId === finishSubmitNodeId,
      ),
    );
    // 列车机关由运行时抵达终点触发成功，不依赖普通通关热点。
    if (!hasFinishHotspot && config.mechanic !== 'campusTrain') {
      throw new LevelConfigError(
        levelId,
        'finishCard 要配合通关热点（completes: true 或 puzzle.submitNodeId）用 —— ' +
          '本关没有通关热点，卡片永远不会播出来',
      );
    }
    config.finishCard = card;
  }

  // 道具的显示名。缺了不会崩，但界面上会显示技术 id，玩家看不懂 —— 所以加载时就提醒
  if (raw.items !== undefined) {
    if (!isPlainObject(raw.items)) {
      throw new LevelConfigError(levelId, 'items 必须是对象（道具 id → 玩家看得见的名字）');
    }
    const items: Record<string, string | ItemConfig> = {};
    for (const key of Object.keys(raw.items)) {
      const entry = raw.items[key];
      // 字符串 = 只给名字（老写法）；对象 = 还能带图标/说明/「不进背包」
      if (typeof entry === 'string') {
        items[key] = requireString(levelId, raw.items, key, 'items');
        continue;
      }
      if (!isPlainObject(entry)) {
        throw new LevelConfigError(
          levelId,
          `items.${key} 必须是字符串（只给名字）或对象 { name, desc?, iconKey?, hidden? }`,
        );
      }
      const where = `items.${key}`;
      const item: ItemConfig = { name: requireString(levelId, entry, 'name', where) };
      if (entry.desc !== undefined) item.desc = requireString(levelId, entry, 'desc', where);
      if (entry.backText !== undefined) item.backText = requireString(levelId, entry, 'backText', where);
      if (entry.backIconKey !== undefined) item.backIconKey = requireString(levelId, entry, 'backIconKey', where);
      if (entry.iconKey !== undefined) item.iconKey = requireString(levelId, entry, 'iconKey', where);
      if (entry.iconRect !== undefined) {
        const rect = entry.iconRect;
        if (!item.iconKey || !Array.isArray(rect) || rect.length !== 4 || rect.some(n => typeof n !== 'number' || !Number.isFinite(n)) || rect[0] < 0 || rect[1] < 0 || rect[2] <= 0 || rect[3] <= 0) {
          throw new LevelConfigError(levelId, `${where}.iconRect 必须配合 iconKey，且为有效的 [x,y,w,h]`);
        }
        item.iconRect = rect.slice() as [number, number, number, number];
      }

      if (entry.hidden !== undefined) {
        if (typeof entry.hidden !== 'boolean') {
          throw new LevelConfigError(levelId, `${where}.hidden 必须是布尔值`);
        }
        item.hidden = entry.hidden;
      }
      items[key] = item;
    }
    config.items = items;
  }

  const allNodeIds = new Set<string>();
  const nodeActions = new Map<string, string>();
  const nodeViewIds = new Map<string, ViewId>();
  const completesNodes: string[] = [];
  for (const viewId of VIEW_IDS) {
    for (const hs of views[viewId].hotspots) {
      allNodeIds.add(hs.nodeId);
      nodeActions.set(hs.nodeId, hs.action);
      nodeViewIds.set(hs.nodeId, viewId);
      if (hs.completes) completesNodes.push(hs.nodeId);
    }
  }

  // 彩蛋：挂在热点上的非主线奖励。挂在幽灵节点上永远不会触发，加载时就拦掉
  if (raw.eggs !== undefined) {
    if (!Array.isArray(raw.eggs)) {
      throw new LevelConfigError(levelId, 'eggs 必须是数组');
    }
    const eggs: EggConfig[] = [];
    const seenEggIds = new Set<string>();
    const seenEggNodes = new Set<string>();
    raw.eggs.forEach((entry, index) => {
      const where = `eggs[${index}]`;
      if (!isPlainObject(entry)) {
        throw new LevelConfigError(levelId, `${where} 必须是对象 { eggId?, title, nodeId, viewId?, once? }`);
      }
      const title = requireString(levelId, entry, 'title', where);
      const nodeId = requireString(levelId, entry, 'nodeId', where);
      if (!allNodeIds.has(nodeId)) {
        throw new LevelConfigError(
          levelId,
          `${where}.nodeId 指向的节点不存在：${nodeId}。彩蛋挂不到它上面，永远发现不了`,
        );
      }
      if (seenEggNodes.has(nodeId)) {
        throw new LevelConfigError(
          levelId,
          `${where}.nodeId 重复：${nodeId}。一个热点只能挂一枚彩蛋，否则分不清是哪一枚`,
        );
      }
      seenEggNodes.add(nodeId);

      const eggId = entry.eggId === undefined
        ? `${levelId}_egg${index + 1}`
        : requireString(levelId, entry, 'eggId', where);
      if (seenEggIds.has(eggId)) {
        throw new LevelConfigError(
          levelId,
          `${where}.eggId 重复：${eggId}。图鉴按 eggId 去重，重复会让两枚彩蛋被记成一枚`,
        );
      }
      seenEggIds.add(eggId);

      const egg: EggConfig = { eggId, title, nodeId };
      if (entry.viewId !== undefined) {
        if (!isOneOf(VIEW_IDS, entry.viewId)) {
          throw new LevelConfigError(levelId, `${where}.viewId 必须是 'A' 或 'B'`);
        }
        const actual = nodeViewIds.get(nodeId);
        if (actual !== entry.viewId) {
          throw new LevelConfigError(
            levelId,
            `${where}.viewId 写的是 ${entry.viewId}，但 ${nodeId} 属于 ${actual} 视角`,
          );
        }
        egg.viewId = entry.viewId;
      }
      if (entry.once !== undefined) {
        if (typeof entry.once !== 'boolean') {
          throw new LevelConfigError(levelId, `${where}.once 必须是布尔值`);
        }
        egg.once = entry.once;
      }
      if (entry.triggerItem !== undefined) {
        egg.triggerItem = requireString(levelId, entry, 'triggerItem', where);
      }
      if (entry.knock !== undefined) {
        if (!isPlainObject(entry.knock)) {
          throw new LevelConfigError(levelId, `${where}.knock 必须是对象 { darkAfter, messages }`);
        }
        const at = `${where}.knock`;
        const range = entry.knock.darkAfter;
        if (
          !Array.isArray(range) ||
          range.length !== 2 ||
          range.some((n) => typeof n !== 'number' || !Number.isInteger(n) || n < 1) ||
          range[0] > range[1]
        ) {
          throw new LevelConfigError(levelId, `${at}.darkAfter 必须是 [最小次数, 最大次数]，且都 ≥1`);
        }
        if (!Array.isArray(entry.knock.messages)) {
          throw new LevelConfigError(levelId, `${at}.messages 必须是数组`);
        }
        const knock: EggKnockConfig = { darkAfter: [range[0], range[1]], messages: [] };
        entry.knock.messages.forEach((msg, i) => {
          const mAt = `${at}.messages[${i}]`;
          if (!isPlainObject(msg)) throw new LevelConfigError(levelId, `${mAt} 必须是对象`);
          if (typeof msg.at !== 'number' || !Number.isInteger(msg.at) || msg.at < 1) {
            throw new LevelConfigError(levelId, `${mAt}.at 必须是 ≥1 的整数`);
          }
          const item: EggKnockConfig['messages'][number] = { at: msg.at };
          if (msg.text !== undefined) item.text = requireString(levelId, msg, 'text', mAt);
          if (msg.options !== undefined) item.options = requireStringArray(levelId, msg, 'options', mAt);
          if (!item.text && !item.options) {
            throw new LevelConfigError(levelId, `${mAt} 至少要有 text 或 options`);
          }
          knock.messages.push(item);
        });
        egg.knock = knock;
      }
      if (entry.door !== undefined) {
        if (!isPlainObject(entry.door)) {
          throw new LevelConfigError(levelId, `${where}.door 必须是对象 { noteItem, characterOverlay }`);
        }
        const at = `${where}.door`;
        const co = entry.door.characterOverlay;
        if (!isPlainObject(co)) {
          throw new LevelConfigError(levelId, `${at}.characterOverlay 必须是对象`);
        }
        const chAt = `${at}.characterOverlay`;
        const characterOverlay: RevealOverlayConfig = {
          assetKey: requireString(levelId, co, 'assetKey', chAt),
        };
        if (co.mode !== undefined) {
          if (co.mode !== 'patch' && co.mode !== 'sprite') {
            throw new LevelConfigError(levelId, `${chAt}.mode 必须是 'patch' 或 'sprite'`);
          }
          characterOverlay.mode = co.mode;
        }
        if (co.rect !== undefined) {
          const r = co.rect;
          if (!Array.isArray(r) || r.length !== 4 || r.some((n) => typeof n !== 'number' || !Number.isFinite(n))) {
            throw new LevelConfigError(levelId, `${chAt}.rect 必须是 4 个数字 [x, y, w, h]`);
          }
          const [rx, ry, rw, rh] = r as number[];
          if (rw <= 0 || rh <= 0) {
            throw new LevelConfigError(levelId, `${chAt}.rect 的宽高必须大于 0`);
          }
          characterOverlay.rect = [rx, ry, rw, rh];
        }
        if (co.fadeSec !== undefined) {
          if (typeof co.fadeSec !== 'number' || !(co.fadeSec > 0)) {
            throw new LevelConfigError(levelId, `${chAt}.fadeSec 必须是大于 0 的数字`);
          }
          characterOverlay.fadeSec = co.fadeSec;
        }
        if (co.autoHideSec !== undefined) {
          if (typeof co.autoHideSec !== 'number' || !(co.autoHideSec > 0)) {
            throw new LevelConfigError(levelId, `${chAt}.autoHideSec 必须是大于 0 的数字`);
          }
          characterOverlay.autoHideSec = co.autoHideSec;
        }
        egg.door = {
          noteItem: requireString(levelId, entry.door, 'noteItem', at),
          characterOverlay,
        };
      }
      if (entry.glow !== undefined) {
        if (!isPlainObject(entry.glow)) {
          throw new LevelConfigError(levelId, `${where}.glow 必须是对象 { rect, fadeSec? }`);
        }
        const at = `${where}.glow`;
        const r = entry.glow.rect;
        if (!Array.isArray(r) || r.length !== 4 || r.some((n) => typeof n !== 'number' || !Number.isFinite(n))) {
          throw new LevelConfigError(levelId, `${at}.rect 必须是 4 个数字 [x, y, w, h]`);
        }
        const [gx, gy, gw, gh] = r as number[];
        if (gw <= 0 || gh <= 0) {
          throw new LevelConfigError(levelId, `${at}.rect 的宽高必须大于 0`);
        }
        const glow: EggGlowConfig = { rect: [gx, gy, gw, gh] };
        if (entry.glow.points !== undefined) {
          if (!Array.isArray(entry.glow.points) || entry.glow.points.length < 3) {
            throw new LevelConfigError(levelId, `${at}.points 至少要有 3 个 [x, y] 点`);
          }
          const points: Array<[number, number]> = [];
          entry.glow.points.forEach((p, i) => {
            if (
              !Array.isArray(p) ||
              p.length !== 2 ||
              p.some((n) => typeof n !== 'number' || !Number.isFinite(n))
            ) {
              throw new LevelConfigError(levelId, `${at}.points[${i}] 必须是 [x, y]`);
            }
            points.push([p[0], p[1]]);
          });
          glow.points = points;
        }
        if (entry.glow.fadeSec !== undefined) {
          if (typeof entry.glow.fadeSec !== 'number' || !(entry.glow.fadeSec > 0)) {
            throw new LevelConfigError(levelId, `${at}.fadeSec 必须是大于 0 的数字`);
          }
          glow.fadeSec = entry.glow.fadeSec;
        }
        if (entry.glow.lamp !== undefined) {
          const lampRaw = entry.glow.lamp;
          if (!isPlainObject(lampRaw)) {
            throw new LevelConfigError(levelId, `${at}.lamp 必须是对象 { assetKey, rect, crop, opacity? }`);
          }
          const lampAt = `${at}.lamp`;
          const parseBox = (key: 'rect' | 'crop'): [number, number, number, number] => {
            const b = lampRaw[key];
            if (!Array.isArray(b) || b.length !== 4 || b.some((n) => typeof n !== 'number' || !Number.isFinite(n))) {
              throw new LevelConfigError(levelId, `${lampAt}.${key} 必须是 4 个数字 [x, y, w, h]`);
            }
            const [bx, by, bw, bh] = b as number[];
            if (bw <= 0 || bh <= 0) {
              throw new LevelConfigError(levelId, `${lampAt}.${key} 的宽高必须大于 0`);
            }
            return [bx, by, bw, bh];
          };
          const lamp: NonNullable<EggGlowConfig['lamp']> = {
            assetKey: requireString(levelId, lampRaw, 'assetKey', lampAt),
            rect: parseBox('rect'),
            crop: parseBox('crop'),
          };
          if (lampRaw.opacity !== undefined) {
            if (typeof lampRaw.opacity !== 'number' || lampRaw.opacity < 0 || lampRaw.opacity > 255) {
              throw new LevelConfigError(levelId, `${lampAt}.opacity 必须是 0~255 的数字`);
            }
            lamp.opacity = lampRaw.opacity;
          }
          glow.lamp = lamp;
        }
        egg.glow = glow;
      }
      if (entry.overlay !== undefined) {
        if (!isPlainObject(entry.overlay)) {
          throw new LevelConfigError(
            levelId,
            `${where}.overlay 必须是对象 { assetKey, mode?, rect?, fadeSec? }`,
          );
        }
        const at = `${where}.overlay`;
        const overlay: RevealOverlayConfig = {
          assetKey: requireString(levelId, entry.overlay, 'assetKey', at),
        };
        if (entry.overlay.mode !== undefined) {
          if (entry.overlay.mode !== 'patch' && entry.overlay.mode !== 'sprite') {
            throw new LevelConfigError(levelId, `${at}.mode 必须是 'patch' 或 'sprite'`);
          }
          overlay.mode = entry.overlay.mode;
        }
        if (entry.overlay.rect !== undefined) {
          const r = entry.overlay.rect;
          if (!Array.isArray(r) || r.length !== 4 || r.some((n) => typeof n !== 'number' || !Number.isFinite(n))) {
            throw new LevelConfigError(
              levelId,
              `${at}.rect 必须是 4 个数字 [x, y, w, h]，实际是 ${JSON.stringify(r)}`,
            );
          }
          const [rx, ry, rw, rh] = r as number[];
          if (rw <= 0 || rh <= 0) {
            throw new LevelConfigError(levelId, `${at}.rect 的宽高必须大于 0，实际是 w=${rw} h=${rh}`);
          }
          overlay.rect = [rx, ry, rw, rh];
        }
        if (entry.overlay.fadeSec !== undefined) {
          if (typeof entry.overlay.fadeSec !== 'number' || !(entry.overlay.fadeSec > 0)) {
            throw new LevelConfigError(levelId, `${at}.fadeSec 必须是大于 0 的数字`);
          }
          overlay.fadeSec = entry.overlay.fadeSec;
        }
        if (entry.overlay.autoHideSec !== undefined) {
          if (typeof entry.overlay.autoHideSec !== 'number' || !(entry.overlay.autoHideSec > 0)) {
            throw new LevelConfigError(levelId, `${at}.autoHideSec 必须是大于 0 的数字`);
          }
          overlay.autoHideSec = entry.overlay.autoHideSec;
        }
        egg.overlay = overlay;
      }
      eggs.push(egg);
    });
    if (eggs.length > 0) config.eggs = eggs;
  }

  // 注：completes 只可能在 use 热点上 —— parseHotspot 已经把「非 use 却写了 use 专属字段」
  // 拦掉了，所以这里不用再查一遍动作类型

  // 通关条件必须有一个，否则玩家做对了也没反应 —— 这是最容易漏的死局
  if (!puzzle && completesNodes.length === 0 && config.mechanic !== 'campusTrain') {
    throw new LevelConfigError(
      levelId,
      '这关没有任何通关条件：要么给 puzzle（答题通关），要么给某个 use 热点标 completes: true（操作通关）。两个都没有就永远通不了',
    );
  }

  // 下面几条是死局检测：配置写错会让关卡永远通不了
  const submitNodeId = puzzle ? puzzle.submitNodeId : undefined;
  if (submitNodeId !== undefined) {
    if (!allNodeIds.has(submitNodeId)) {
      throw new LevelConfigError(
        levelId,
        `puzzle.submitNodeId 指向的节点不存在：${submitNodeId}。现有节点：${setToArray(allNodeIds).join(', ')}`,
      );
    }
    // 指到 use 热点上也通不了：use 不经过 attemptSubmit，
    // 玩家在那儿做对了也只会得到 items，弹不出「通关」
    if (nodeActions.get(submitNodeId) !== 'submit') {
      throw new LevelConfigError(
        levelId,
        `puzzle.submitNodeId 指向的 ${submitNodeId} 的 action 是 ${nodeActions.get(submitNodeId)}，` +
          "必须是 submit。想用「操作完成通关」就给那个 use 热点标 completes: true",
      );
    }
  }

  const allItemIds = new Set<string>();
  if (config.mechanic === 'campusTrain') {
    allItemIds.add('card_07');
    allItemIds.add('route_fragment_3');
  }
  for (const viewId of VIEW_IDS) {
    for (const hs of views[viewId].hotspots) {
      // itemId 可能是字符串也可能是数组（一次拿多件），两种都要收进全集，
      // 否则后面的死局检测会把「工具盒给的那两件」当成拿不到
      if (typeof hs.itemId === 'string') allItemIds.add(hs.itemId);
      else if (Array.isArray(hs.itemId)) for (const id of hs.itemId) allItemIds.add(id);

      // 道具也可能由 use 热点合成出来（空白券 + 蓝方章 → 已盖章的券）。
      // 只算 pickup 的话，那些**合成产物**会被误判成「拿不到」而拦住一个合法配置
      if (typeof hs.produces === 'string') allItemIds.add(hs.produces);
      else if (Array.isArray(hs.produces)) for (const id of hs.produces) allItemIds.add(id);

      if (hs.followupNode && !allNodeIds.has(hs.followupNode)) throw new LevelConfigError(levelId, `${hs.nodeId}.followupNode 指向的节点不存在`);
      if (hs.revealsNode && !allNodeIds.has(hs.revealsNode)) {
        throw new LevelConfigError(levelId, `${hs.nodeId}.revealsNode 指向的节点不存在：${hs.revealsNode}`);
      }
    }
  }

  // 每件拿得到的道具都得有名字。少了的话道具面板会列出一串 frag_sign、stamp_blue，
  // 玩家不知道那是什么、也没法在列表里挑 —— 这是直达玩家眼睛的问题，所以按错误处理
  const unnamed = setToArray(allItemIds).filter((id) => !config.items || !config.items[id]);
  if (unnamed.length > 0) {
    throw new LevelConfigError(
      levelId,
      `这些道具没有显示名：${unnamed.join(', ')}。在 items 里补上（道具 id → 玩家看得见的名字），` +
        '否则界面上会直接显示技术 id',
    );
  }

  for (const item of (puzzle && puzzle.requiredItems) || []) {
    if (!allItemIds.has(item)) {
      throw new LevelConfigError(levelId, `puzzle.requiredItems 里的道具拿不到：${item}（死局）`);
    }
  }
  for (const item of puzzle?.consumes ?? []) {
    if (!allItemIds.has(item)) throw new LevelConfigError(levelId, `puzzle.consumes 里的道具拿不到：${item}（死局）`);
  }
  for (const viewId of VIEW_IDS) {
    for (const hs of views[viewId].hotspots) {
      // requiresItem 可能是字符串，也可能是数组（第 2 关拼合要三块齐），两种都查
      const required = typeof hs.requiresItem === 'string' ? [hs.requiresItem] : hs.requiresItem ?? [];
      for (const itemId of required) {
        if (!allItemIds.has(itemId)) {
          throw new LevelConfigError(levelId, `${hs.nodeId}.requiresItem 指向的道具拿不到：${itemId}（死局）`);
        }
      }
      // use 热点也要查：认可的道具和要消耗的道具，玩家必须拿得到，
      // 否则这个热点永远用不了 —— 而这类错只玩到一半才暴露
      for (const item of hs.acceptedItems ?? []) {
        if (!allItemIds.has(item)) {
          throw new LevelConfigError(levelId, `${hs.nodeId}.acceptedItems 里的道具拿不到：${item}（死局）`);
        }
      }
      for (const item of hs.consumes ?? []) {
        if (!allItemIds.has(item)) {
          throw new LevelConfigError(levelId, `${hs.nodeId}.consumes 里的道具拿不到：${item}（死局）`);
        }
      }
    }
  }

  return config;
}

/**
 * 关卡总顺序。客户端拿它算结算页的「下一关」按钮（`nextLevelId`）。
 *
 * 和服务端房间选关的顺序一致。公开关卡 ID 与地图编号一致，第 6～8 站
 * 依次是机械楼 L06、八教 L07、西操 L08。
 */
export const LEVEL_ORDER: readonly string[] = [
  'GUIDE',
  'L01',
  'L02',
  'L03',
  'L04',
  'L05',
  'L06',
  'L07',
  'L08',
  'L09',
  'L10',
];

/**
 * 下一关是哪一关。最后一关和不在顺序表里的返回 null。
 * 结算页的「下一关」按钮用它（E 提的需求）。
 */
export function nextLevelId(levelId: string): string | null {
  const index = LEVEL_ORDER.indexOf(levelId);
  if (index === -1 || index === LEVEL_ORDER.length - 1) return null;
  return LEVEL_ORDER[index + 1];
}

/**
 * levelId → `resources.load()` 的路径（相对 resources/、不带扩展名）。
 * GUIDE → configs/level.guide；L01 → configs/level.01。
 *
 * 映射写死在这里而不是就地拼字符串，是为了让「文件名不合规」在加载前就
 * 抛出来。否则拼错的路径会被 `resources.load()` 吃下去，回一个语焉不详的
 * 失败，排查要绕一大圈才想到是命名对不上。
 */
export function levelConfigPath(levelId: string): string {
  if (levelId === 'GUIDE') return 'configs/level.guide';
  if (/^L\d{2}$/.test(levelId)) return `configs/level.${levelId.slice(1)}`;
  throw new LevelConfigError(levelId, `levelId 必须是 GUIDE 或 L01~L99，实际是 ${JSON.stringify(levelId)}`);
}

export interface LevelIndex {
  /** nodeId → 它属于哪个视角 */
  readonly nodes: ReadonlyMap<string, { viewId: ViewId; hotspot: HotspotConfig }>;
}

export function buildIndex(config: LevelConfig): LevelIndex {
  const nodes = new Map<string, { viewId: ViewId; hotspot: HotspotConfig }>();
  for (const viewId of VIEW_IDS) {
    for (const hotspot of config.views[viewId].hotspots) {
      nodes.set(hotspot.nodeId, { viewId, hotspot });
    }
  }
  return { nodes };
}
