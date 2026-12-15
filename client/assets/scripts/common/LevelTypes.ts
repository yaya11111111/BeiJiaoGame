/** 关卡 JSON 类型，不依赖 Cocos。levelId、viewId、assetKey、nodeId、progress 为跨模块约定。 */

export type ViewId = 'A' | 'B';

export type PlayMode = 'solo' | 'duo';

/**
 * 热点。rect 为 [x, y, w, h]，以原图左上角为原点、单位是原图像素，直接量原图。
 * 换算到 Cocos 的左下原点坐标由适配层做，不污染配置。
 */
/** use 操作成功后的场景叠图；取消或输入错误时不播放。例如拼图显影、紫外线揭示。 */
export interface RevealOverlayConfig {
  /** 叠什么图。局部揭示通常给整张新图，靠 `rect` 裁出要显示的那块 */
  assetKey: string;
  /**
   * `rect` 的用法：
   * - `'patch'`（默认）：素材是**整张场景图**，只露出 rect 那一块（第 2 关新地图）；
   * - `'sprite'`：素材是**局部小图**，直接摆进 rect（彩蛋灯、哭脸章）。
   */
  mode?: 'patch' | 'sprite';
  /** sprite 在槽位内的缩放方式；默认 contain，stretch 完整铺满槽位。 */
  fit?: 'contain' | 'stretch';
  /**
   * 原图坐标 `[x, y, w, h]`。给了就只显示这块区域（用 Mask 裁切），
   * 不给就是整屏叠图（第 3 关的 v2 公告栏）。
   */
  rect?: [number, number, number, number];
  /** 淡入时长，默认 0.5 秒 */
  fadeSec?: number;
  /**
   * 淡入后停留多久再自动淡出（秒）。**不填 = 一直留着**（路灯、显影）；
   * 哭脸这类「看一眼就散」的彩蛋用它，且不会被读档恢复重播。
   */
  autoHideSec?: number;
  /** 淡入结束后的目标场景，必须属于本视角；与立即切换的 gotoScene 互斥。 */
  gotoSceneAfter?: string;
}

/** 印章按压、停顿和回弹动画，可在背景或指定舞台图上播放。 */
export interface StampAnimationConfig {
  /** 舞台图；省略时直接使用当前背景，提供时按 contain 居中显示。 */
  stageKey?: string;
  /** 舞台占屏幕短边的比例。默认 0.8；用小图标当舞台时调小，放大越多越糊 */
  stageAreaRatio?: number;
  /** 盖下来的那枚印章图标（透明底 PNG） */
  stampKey: string;
  /**
   * 落点矩形 [x,y,w,h]：有 stageKey 时使用舞台图坐标，否则使用背景原图坐标。
   * 中心决定落点，宽高乘 stampScale 决定显示尺寸。
   */
  stampRect: [number, number, number, number];
  /** 印章显示大小相对 `stampRect.w/h` 的倍数。默认 1（落点红圈很小、但要盖大章时调大） */
  stampScale?: number;
  /** 印章倾斜角度（度）。正数逆时针，负数向右斜。默认 0 */
  stampAngleDeg?: number;
  /** 盖完之后再弹出的结果图（第 1 关是已盖章的领奖券） */
  resultKey?: string;
  /** 下压时长，默认 0.15 秒 */
  pressSec?: number;
  /** 落印停顿，默认 0.08 秒 */
  holdSec?: number;
  /** 回弹时长，默认 0.2 秒 */
  releaseSec?: number;
}

/** 特写图入场方式；不配置时直接显示。 */
export type DetailAnimation = 'pop' | 'rise' | 'zoom';

export interface HotspotConfig {
  /** 同关内唯一 */
  nodeId: string;
  /** 场景底图缺失时显示给玩家的热点名称。 */
  placeholderLabel?: string;
  /** 由程序补画的操作按钮，区别于图片中已有的设备。 */
  buttonLabel?: string;
  /** 默认紧凑按钮；fill 用于覆盖美术已有的整块按钮。 */
  buttonStyle?: 'compact' | 'fill' | 'plaque';
  rightDock?: number;
  rightBottomSlot?: number;
  rect: [number, number, number, number];
  /**
   * pickup 拾取道具 / inspect 给一段文字 / submit 提交答案
   * / use 在某个装置上使用一件道具（玩家自己从背包里挑，可以挑错）
   */
  action: 'pickup' | 'inspect' | 'submit' | 'use' | 'goto';
  /**
   * pickup 拿到的道具。写字符串是拿一件，写数组是**一次拿多件**
   * （第 1 关的工具盒同时给蓝方印章和磁吸杆）。
   */
  itemId?: string | string[];
  /** 同一物件在不同场景的拾取热点共用完成态，消耗后仍不可重复领取。 */
  pickupGroup?: string;
  text?: string;
  /**
   * 特写资源 key，位于 levels Bundle 的 details/ 下。
   * inspect 点击时、pickup 拾取时、use 成功后展示；submit 在通关后展示。
   * 资源缺失时跳过图片，保留其他交互。
   */
  detailKey?: string;
  /** 仅已完成的热点点击时查看，不自动弹出。 */
  inspectDoneKey?: string;
  detailOnDoubleTap?: boolean;
  followupNode?: string;
  /** 特写原图内的查看区域。 */
  detailRect?: [number, number, number, number];
  /** pop 轻微缩放、rise 上浮、zoom 明显放大回弹；须同时配置 detailKey。 */
  detailAnimation?: DetailAnimation;
  /**
   * 操作成功后叠在场景上的局部表现（淡入 / 局部揭示 / 淡完切场景）。
   * 只对 `action: 'use'` 生效；详见 `RevealOverlayConfig`。
   */
  revealOverlay?: RevealOverlayConfig;
  /** 盖章按压动画（只对 `action: 'use'` 生效）。详见 `StampAnimationConfig` */
  stampAnimation?: StampAnimationConfig;
  /**
   * 交互前必须持有的道具；数组表示全部具备。
   * acceptedItems 检查选中的道具，requiresItem 只检查背包持有条件。
   */
  requiresItem?: string | string[];
  /**
   * 缺少前置道具时的提示；省略时使用通用提示。
   * 例如第 2 关需要同伴拼好的路线图，持有碎片并不足够。
   */
  requireText?: string;
  /** 点击后揭示另一个 nodeId，通常在另一视角 */
  revealsNode?: string;
  /** 初始不可见，被 revealsNode 揭示后才出现 */
  hiddenByDefault?: boolean;
  /** 热点所属场景。多场景视角必须指定，且仅在该场景显示；单场景视角省略。 */
  scene?: string;
  /** 本视角内的目标场景：goto 点击时切换，use 成功或 pickup 拾取后切换。 */
  gotoScene?: string;

  /** use 热点接受的背包道具。玩家先选道具再点击装置；选错仅显示拒绝提示，不扣次数。 */
  /** 认可的道具。玩家挑中其中一件才算对 */
  acceptedItems?: string[];
  /** 现场固定选项，不来自背包；通过 correctChoice 指定正确项。 */
  choices?: string[];
  /** choices 里哪个对。**必须出现在 choices 里**，否则玩家选遍所有选项也过不去（校验层会拦） */
  correctChoice?: string;
  /** 点击图片内选项时直接提交该值，不另弹选项框。 */
  clickChoice?: string;
  /**
   * 装置密码，按顺序逐位比较，使用数字键盘输入。
   * 与最终 puzzle 独立；错误不扣谜题次数，可配置 wrongCooldownSec。
   */
  code?: string[];
  /** 关内多字段选择表单，不作为最终成绩提交。 */
  form?: { answer: Record<string, string>; fieldOptions: Record<string, string[]> };
  /** 装置密码输错后的冷却秒数；省略时无冷却，与 puzzle 共用冷却计时器。 */
  wrongCooldownSec?: number;
  /** 用成功后要消耗掉的道具。**不填 = 什么都不消耗**（磁吸杆那种可重复用的） */
  consumes?: string[];
  /** 用成功后产出的新道具。写数组就一次产出多件（工具盒同时给印章和磁吸杆） */
  produces?: string | string[];
  /** 用成功后这关就通了。**一关的通关条件要么是 puzzle，要么是这个** */
  completes?: boolean;
  /** 输入面板的操作提示，用于区分场景中的不同装置。 */
  prompt?: string;
  /** 用成功后说一句话，让玩家知道发生了什么 */
  successText?: string;
  /** 挑错道具 / 输错密码时说什么 */
  rejectText?: string;
}

/** 视角内场景，包含背景及可选返回目标；ViewConfig 的 assetKey 与 scenes 互斥。 */
export interface SceneConfig {
  /** 获得进度标记后，此场景永久由新版场景替代。 */
  redirectWhen?: { itemId: string; sceneId: string };
  /** A/B 按这个命名出图，如 bg/L02_A_1 */
  assetKey: string;
  /** 返回目标场景；省略时不显示返回按钮。按钮由界面固定布局，不占原图热点。 */
  backScene?: string;
}

/** 道具配置：字符串仅指定名称；对象可附加图标、说明及隐藏状态。 */
export interface ItemConfig {
  /** 翻面时读取，不作为背包说明。 */
  backText?: string;
  backIconKey?: string;
  /** 玩家看得见的名字 */
  name: string;
  /** 一句话说明。背包里选中它时显示在名字下面。不填就只有名字 */
  desc?: string;
  /** 图标资源 key，不含扩展名；未配置时仅显示名称。 */
  iconKey?: string;
  /** 图标在原图中的局部区域，保留原始素材不另切图。 */
  iconRect?: [number, number, number, number];
  /** 内部流程道具，不显示在背包中；例如第 2 关的已归位碎片。 */
  hidden?: boolean;
}

export interface ViewConfig {
  viewId: ViewId;
  /**
   * 单场景视角的背景图（A/B 按这个命名出图，如 bg/L01_A）。
   * 和 `scenes` 二选一 —— 写了 `scenes` 就不用它。
   */
  assetKey?: string;
  /**
   * 多场景视角：场景 id → 场景。写了它就必须同时给 `initialScene`。
   * 场景 id 只需要在本视角内唯一，命名随游戏逻辑走（`fork1`、`fork1_left`…）。
   */
  scenes?: Record<string, SceneConfig>;
  /** 多场景视角：进关卡 / 「再来一次」后先显示哪个场景 */
  initialScene?: string;
  hotspots: HotspotConfig[];
}

export type PuzzleType = 'route_rebuild' | 'number_match' | 'time_order' | 'item_combine';

/**
 * 有序答案：逐位相等才算对。用于数字密码（["2","4","1"]）、路线顺序、背包顺序。
 */
export type SequenceAnswer = string[];

/**
 * 按键对的答案：键集合相同、每个键的值相等才算对，**顺序无关**。
 * 用于表单填空（{ 岗位: "接线员", 编号: "07" }）、拖放到位、单选（只有一个键）。
 * 表单天然是无序的 —— 玩家先填哪个空不该影响对错。
 */
export type KeyedAnswer = Record<string, string>;

export type PuzzleAnswer = SequenceAnswer | KeyedAnswer;

/** 玩家提交上来的答案，形状要与配置里的 answer 对应 */
export type SubmittedAnswer = PuzzleAnswer;

/** 玩家怎么把答案输进去 */
export type InputKind =
  /** 靠点热点，例如按顺序捡道具（默认） */
  | 'none'
  /** 屏幕上的数字键盘，用于数字密码 */
  | 'numberpad'
  /** 逐项选择填空，用于表单 */
  | 'form';

/** 界面输入规格，仅包含位数、字段和候选项，不包含正确答案。 */
export interface InputSpec {
  kind: InputKind;
  /** kind 为 numberpad 时：要输几位 */
  digitCount: number;
  /** kind 为 form 时：每个空的名字和候选项 */
  fields: { label: string; options: string[] }[];
}

export interface PuzzleConfig {
  type: PuzzleType;
  /**
   * 提交热点 ID，必须指向 submit 热点。
   * input 为 none 时按背包顺序提交；numberpad/form 时仅打开输入面板。
   */
  submitNodeId: string;
  /** 答案形状决定比较方式：string[] 按顺序逐位比较，对象按键值比较且顺序无关。 */
  answer: PuzzleAnswer;
  /** 提交前必须已在背包里 */
  /**
   * 玩家怎么输入。不填 = 'none'，也就是答案靠点热点产生（按顺序捡道具、点提交）。
   * 填 'numberpad' 时 answer 必须是单个数字组成的数组；填 'form' 时 answer 必须是
   * 对象，且要一起给 fieldOptions。
   */
  input?: InputKind;
  /**
   * input 为 'form' 时每个空的可选项。**键必须和 answer 的键完全一致**，
   * 而且**每个空的正确答案必须出现在它自己的候选项里** —— 少了就是永远填不对的死局，
   * 校验层会拦。
   */
  fieldOptions?: Record<string, string[]>;
  /** 提交前必须已在背包里 */
  requiredItems?: string[];
  /** 仅在整关成功后消耗；答错保留。 */
  consumes?: string[];
  /** 容错次数，默认 3 */
  maxAttempts?: number;
  /** 谜题答错后的冷却秒数；省略时不启动冷却，答错次数仍按提交逻辑累计。 */
  wrongCooldownSec?: number;
}

export interface RewardConfig {
  /** 通关解锁的地图节点，E 的地图按这个挂入口 */
  progress: string[];
}

/**
 * 通关漫画卡展示：场景完结图 → front → back → 外层结算；两面各停留 holdSec 秒。
 * 背面独立配置，用于第 10 关按背字排列。
 */
export interface FinishCardConfig {
  /** 卡片正面（插画），放在 `details/` 下 */
  front: string;
  /** 卡片背面（那个字），放在 `details/` 下 */
  back: string;
  /** 正反面各停几秒。默认 1.2 秒；写 0 或负数会被校验层拦掉 */
  holdSec?: number;
}

/** 非主线彩蛋，通过热点操作发现，不改变通关条件。发现记录由各玩家独立保存。 */
export interface EggConfig {
  /** 跨版本稳定的彩蛋 ID，图鉴按此去重；省略时生成 ${levelId}_egg1 等标识，上线后避免修改。 */
  eggId: string;
  /** 图鉴里显示的标题 */
  title: string;
  /** 必须指向一个真实热点 */
  nodeId: string;
  /** 配了就必须和 nodeId 所在视角一致；不配 = 不校验（沿用热点自己的视角） */
  viewId?: ViewId;
  /**
   * 只在「对这个热点使用这件道具但被拒绝」时触发（第 1 关的红章哭脸）。
   * 配了它，正常成功操作**不会**触发这枚彩蛋。
   */
  triggerItem?: string;
  /** 预留的重复提示开关；当前仅透传，发现汇总始终按 eggId 去重。 */
  once?: boolean;
  /**
   * 发现时叠在场景上的图（第 2 关点灯就用它）。坐标是**背景原图**坐标；
   * 通常配 `mode: 'sprite'`，把局部图直接摆进 `rect`。
   */
  overlay?: RevealOverlayConfig;
  /** 连续点击彩蛋，达到阈值后由界面调用 triggerEgg；普通点击不会自动记录发现。 */
  knock?: EggKnockConfig;
  /** 可重复播放的连点短动画，发现记录仍按个人去重。 */
  tapAnimation?: EggTapAnimationConfig;
  /**
   * 「点一次随机二选一」（L03 正门）：首次点击按 `seed + 关卡 + 节点` 决定结果，
   * 之后不再重抽。双人靠同一个 roomCode 当 seed，两端结果一致。
   */
  door?: EggDoorConfig;
  /** 代码画的光圈（第 2 关路灯）。和 overlay 二选一，优先它 */
  glow?: EggGlowConfig;
}

/**
 * 代码画的光圈（第 2 关路灯）。不用图片：点击后直接出现一圈暖色光晕 + 亮核心，
 * 比整盏灯的照片明显，也不会把原来的灯盖住。
 */
export interface EggGlowConfig {
  /** 光圈中心/范围，背景原图坐标 `[x, y, w, h]`（没给 points 时画椭圆用） */
  rect: [number, number, number, number];
  /**
   * 沿着物件轮廓描边的折线点，背景原图坐标 `[x, y]`。
   *
   * 第 2 关路灯用它沿着灯罩描一圈光，而不是在灯里糊一块椭圆。
   */
  points?: Array<[number, number]>;
  /**
   * 可选：再叠一张灯图（第 2 关 `L02_lamp_lit`）。
   * `rect` 是它要落在背景上的位置；`crop` 是从原图**左上角**裁哪一块
   * （只取灯头，避免把整根杆压变形）。
   */
  lamp?: {
    assetKey: string;
    rect: [number, number, number, number];
    crop: [number, number, number, number];
    opacity?: number;
  };
  /** 淡入时长，默认 0.3 秒 */
  fadeSec?: number;
}

export interface EggDoorConfig {
  /** 抽到「纸条」时放进背包的道具 id */
  noteItem: string;
  /** 抽到「人物」时在门上浮现的叠图 */
  characterOverlay: RevealOverlayConfig;
}

export interface EggTapAnimationConfig {
  kind: 'graduation' | 'cat';
  taps: number;
  maxGapSec: number;
  sprites: Array<{assetKey: string; rect: [number, number, number, number]; angleDeg?: number}>;
  soundKey?: string;
}

export interface EggKnockConfig {
  /** 拉黑阈值范围（含两端）。开始连敲时随机取一个 */
  darkAfter: [number, number];
  /** 第 N 次点击说什么。没列出的次数不回应（比如第 1、4 次） */
  messages: Array<{
    at: number;
    text?: string;
    /** 从这几句里随机挑一句 */
    options?: string[];
  }>;
}

export interface LevelConfig {
  /** 第七站的沿轨控制器，其他关卡继续使用热点。 */
  mechanic?: 'campusTrain';
  levelId: string;
  chapterId: string;
  title: string;
  mode: PlayMode[];
  /** 新开一局时显示的任务说明，以及漫画卡展示后的剧情。 */
  openingText?: string;
  /** 分页剧情，点击继续；不消耗提示次数。 */
  openingDialogue?: string[];
  closingDialogue?: string[];
  closingText?: string;
  /** 不填表示不限时 */
  timeLimitSec?: number;
  /**
   * 通关完结图停留秒数，要求通关热点配置 detailKey；省略时不额外停留。
   * 展示期间不累计通关用时，双人两端使用相同配置。
   */
  finishHoldSec?: number;
  /** 完结图之后依次展示漫画卡正反面，再移交结算；总时长由 finishTotalHoldSec() 计算。 */
  finishCard?: FinishCardConfig;
  views: Record<ViewId, ViewConfig>;
  /** 可选的答题通关条件；未配置时需由操作热点或专用机关触发通关，例如第一关领奖柜。 */
  puzzle?: PuzzleConfig;
  /** 道具 ID 到名称或完整配置的映射；界面显示名称，配置与存档使用 ID。 */
  items?: Record<string, string | ItemConfig>;
  /** 提示梯度，按顺序解锁 */
  hints: string[];
  /** 沿用 hints 的顺序，在无操作或连续答错时给出下一条。 */
  autoHint?: { idleSec: number; wrongCount: number };
  rewards: RewardConfig;
  /** 本关彩蛋；未配置时不生成汇总。发现时发出 egg:found，结算通过 LevelReview.eggs 汇总。 */
  eggs?: EggConfig[];
}
