/**
 * 关卡配置的类型定义，与 assets/resources/configs/*.json 一一对应。
 * 本文件不 import 任何 cc 模块，保持引擎无关，才能在 Node 里直接跑单测。
 *
 * 9/22 冻结的五个字段：levelId / viewId / assetKey / nodeId / progress。
 */

export type ViewId = 'A' | 'B';

export type PlayMode = 'solo' | 'duo';

/**
 * 热点。rect 为 [x, y, w, h]，以原图左上角为原点、单位是原图像素，直接量原图。
 * 换算到 Cocos 的左下原点坐标由适配层做，不污染配置。
 */
/**
 * 操作成功后叠在场景上的局部表现（不是特写弹窗，也不进背包）。
 *
 * 第 2 关用它把新地图的三块区域逐块「显影」到旧地图上；第 3 关用它让
 * 紫外线下的整张 v2 公告栏淡入，淡完再切场景。只支持 `action: 'use'`，
 * 因为只有「操作成功」这一个时机是确定的（取消 / 挑错都不播）。
 */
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
  /**
   * 淡入完成后切到这个场景。**配了它就不能再配 `gotoScene`** ——
   * 那个会立刻切走，动画还没开始旧图就没了。
   *
   * 必须是本视角 `scenes` 里存在的场景。
   */
  gotoSceneAfter?: string;
}

/**
 * 「盖章」这类按压动画。先用一张**票面特写**当舞台，再把印章图标从上方压下来、
 * 停一下、回弹，最后保持盖好的样子。
 *
 * 第 1 关的蓝色印章用它；图不是新素材 —— `stageKey` 用现成的
 * `details/L01_A_stamp`，`stampKey` 用背包里的 `details/L01_blue`。
 */
export interface StampAnimationConfig {
  /**
   * 可选：舞台图（通常是**空白领奖券**）。
   *
   * **不填 = 直接盖在当前场景/地图上**；填了就把这张图按 contain 铺在屏幕中间，
   * 和印章一起出现（第 1 关用它展示未盖章的券）。
   */
  stageKey?: string;
  /** 舞台占屏幕短边的比例。默认 0.8；用小图标当舞台时调小，放大越多越糊 */
  stageAreaRatio?: number;
  /** 盖下来的那枚印章图标（透明底 PNG） */
  stampKey: string;
  /**
   * 印章最终落点的 `[x, y, w, h]`。
   *
   * 没填 `stageKey` 时坐标是**当前背景原图**的；填了就是**舞台图原图**的。
   * 只有中心点决定落点，`w/h` 还要乘 `stampScale` 才是印章显示大小。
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
  text?: string;
  /**
   * 特写图（放大图）的资源 key，放在 `assets/levels/details/` 下。
   *
   * 点这个热点时弹出一张放大的图，**只有关闭功能，图本身不能互动** ——
   * 目的是让玩家看清背景图里太小、看不清文字或细节的物件。
   *
   * 触发时机按 action 分：
   * - `inspect`：点击时弹（和 `text` 一起，文字进线索栏、图弹出来）
   * - `use`：**操作成功后**才弹（海报那种「翻开之后才看得清」的场景）
   * - `pickup`：拾取时弹（第 2 关的碎片）
   * - `submit`：**答题通关后**当完结图弹（第 5 关的结算成功画面）
   *
   * 不填就是没有特写图，行为和以前完全一样。图找不到时只打日志、不弹，
   * 原有的文字和面板照常 —— 免得 A/B 漏交一张图就把关卡卡住。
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
   * 需要背包里有该道具才可点。**写数组 = 这几件都得有**（第 2 关拼合要三块齐）。
   *
   * 和 `acceptedItems` 的区别要分清：
   * - `acceptedItems` 是「**用哪一件**」——玩家得先在背包里选中一件，系统再判对不对
   * - `requiresItem` 是「**手上有这个才能点**」——不涉及选择，齐了点下去就成
   */
  requiresItem?: string | string[];
  /**
   * 缺 `requiresItem` 时说的那句话。**不填就走通用的「还差点东西，先去找找。」**
   *
   * 为什么需要：通用那句对「已经收集完了、只是缺最后一步」的玩家等于没说 ——
   * 第 2 关的岔路要的是**同伴拼好的路线图**，玩家手里攥着三张碎片，
   * 只会觉得游戏坏了。这里把「缺什么、要谁去做」讲清楚。
   */
  requireText?: string;
  /** 点击后揭示另一个 nodeId，通常在另一视角 */
  revealsNode?: string;
  /** 初始不可见，被 revealsNode 揭示后才出现 */
  hiddenByDefault?: boolean;
  /**
   * 这个热点属于哪个**场景**。
   *
   * **只在写了 `scenes` 的视角里有意义**：写了就只在该场景出现、也只有那时能点；
   * 不写 = 不管在哪个场景都出现（单场景视角不用写）。
   * 第 2 关的 A 视角靠它把「岔路 1 的两条路」和「岔路 2 的两条路」分开。
   */
  scene?: string;
  /**
   * 点了切到哪个场景（必须是**本视角**里存在的场景 id）。三种动作支持：
   * - `goto`：点一下就过去。导航用 —— 不拿道具、不给文字、不消耗次数，失败了也没有代价。
   *   （第 2 关的「点这条路」「往前走」「点错的那一侧」）
   * - `use`：操作成功后顺便过去（第 2 关 B 拼合完，背景换成新地图）
   * - `pickup`：拿走东西后顺便过去（第 3 关从打开的密码箱取走灯 → 取走后的右侧场景）
   */
  gotoScene?: string;

  /**
   * 以下是 action 为 'use' 时用的。配方写在热点自己身上，不用跑到别处对照。
   *
   * 玩家点这个热点 → 弹出背包让他挑一件道具 → 挑中的在 acceptedItems 里才算对。
   * 「挑错」是**软拒绝**（不当答错扣次数）：翻物件本来就是探索，
   * 罚得太重玩家就不敢点了。设计稿里「红圆章是辨析项」靠的就是这一步 ——
   * 挑红圆章会被拒，玩家得先拿到 B 的排除线索才知道该用蓝的。
   */
  /** 认可的道具。玩家挑中其中一件才算对 */
  acceptedItems?: string[];
  /**
   * 固定的几个选项，玩家选一个。和 acceptedItems 的区别是：
   * 这里的选项**不来自背包**，是现场摆着的几样东西（三条岔路、三张通知）。
   *
   * 三个输入门任选其一（也可以都不给，那就得靠 code 或 acceptedItems）：
   * code → 数字键盘 / acceptedItems → 背包列表 / choices → 选项列表
   */
  choices?: string[];
  /** choices 里哪个对。**必须出现在 choices 里**，否则玩家选遍所有选项也过不去（校验层会拦） */
  correctChoice?: string;
  /** 点击图片内选项时直接提交该值，不另弹选项框。 */
  clickChoice?: string;
  /**
   * 要输的密码（有序，逐位比对）。给了它就**不弹道具列表、改弹数字键盘**。
   *
   * 这样一关可以有**多个**密码门：`puzzle` 只管最后那一下，
   * 中间的工具盒 / 保险柜各自带自己的 `code`。
   * 默认输错是**软拒绝**（只回一句 `rejectText`，不计数、不罚）；
   * 要罚就配 `wrongCooldownSec`（见下）。
   */
  code?: string[];
  /** 关内多字段选择表单，不作为最终成绩提交。 */
  form?: { answer: Record<string, string>; fieldOptions: Record<string, string[]> };
  /**
   * 输错 `code` 之后罚站多少秒。**不填 = 完全不罚**，行为和以前一模一样。
   *
   * 罚站期间这台装置点不开、也不收密码，屏幕左上角显示「⏳ N 秒」倒着走。
   * 和 `puzzle.wrongCooldownSec` 共用同一个冷却计时器 —— 那个管最后那次提交，
   * 这个管中途的密码门（第 1 关的工具盒）。每次输错都罚，不封顶。
   */
  wrongCooldownSec?: number;
  /** 用成功后要消耗掉的道具。**不填 = 什么都不消耗**（磁吸杆那种可重复用的） */
  consumes?: string[];
  /** 用成功后产出的新道具。写数组就一次产出多件（工具盒同时给印章和磁吸杆） */
  produces?: string | string[];
  /** 用成功后这关就通了。**一关的通关条件要么是 puzzle，要么是这个** */
  completes?: boolean;
  /**
   * 打开输入面板时显示的那句话。
   *
   * **不填会出问题**：B 点地图上的空缺时，面板只说「选哪个？」，玩家根本不知道
   * 这是哪一块空缺。场景里几个装置长得像的时候，这句提示是唯一的区分。
   */
  prompt?: string;
  /** 用成功后说一句话，让玩家知道发生了什么 */
  successText?: string;
  /** 挑错道具 / 输错密码时说什么 */
  rejectText?: string;
}

/**
 * 视角内的一个场景：一张背景图 + 一个可选的「返回」出口。
 *
 * **为什么需要**：一个视角只有一张图的关卡（绝大多数）用 `ViewConfig.assetKey` 就够了；
 * 第 2 关的 A 视角有 7 张图（3 个岔路各左右两张 + 终点），玩家走哪条路就换哪张图 ——
 * 那是「一个视角多张图」，用 `scenes` 表达。**两种写法二选一，同一视角不能都写。**
 */
export interface SceneConfig {
  /** 获得进度标记后，此场景永久由新版场景替代。 */
  redirectWhen?: { itemId: string; sceneId: string };
  /** A/B 按这个命名出图，如 bg/L02_A_1 */
  assetKey: string;
  /**
   * 「返回」回到哪个场景。**不写 = 这个场景没有返回出口**（岔路场景就不写）。
   *
   * 专门给「进去看一眼还得退出来」的侧路场景用（第 2 关的左右岔路图）。
   * 返回是**界面层的固定按钮**（左下角），不占原图坐标 —— A/B 不用为它量位置。
   */
  backScene?: string;
}

/**
 * 一件道具在配置里的样子。
 *
 * **只在要图标 / 说明 / 「不进背包」时才写成对象** —— 只给名字的话直接写字符串
 * 更省事，老配置也全是那种写法。
 */
export interface ItemConfig {
  /** 翻面时读取，不作为背包说明。 */
  backText?: string;
  backIconKey?: string;
  /** 玩家看得见的名字 */
  name: string;
  /** 一句话说明。背包里选中它时显示在名字下面。不填就只有名字 */
  desc?: string;
  /**
   * 图标 key（`assets/resources/` 下的路径，不带扩展名），如 `details/frag_1`。
   * 不填就只显示名字 —— A/B 一件道具图都还没交，这条降级是必须的。
   */
  iconKey?: string;
  /** 图标在原图中的局部区域，保留原始素材不另切图。 */
  iconRect?: [number, number, number, number];
  /**
   * **只在程序内部流转，不进背包面板。**
   *
   * 第 2 关的「已归位碎片 1/2/3」就是这种：它们是拼合的原料，
   * 摆出来只会让玩家以为"还得自己动手拼"。拼合改用 `requiresItem` 一次
   * 判齐三块（不涉及选择），所以它们根本不需要出现在背包里。
   */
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

/**
 * 告诉界面「该画什么输入控件」。
 *
 * 刻意只给控件需要的信息，**不含答案**：
 * - digitCount 会暴露密码位数，但这个位数光看几个空格也知道，不算泄露
 * - fields[].options 里混着正确项和干扰项，界面看不出哪个对
 */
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
   * 【必填】提交热点的 nodeId，必须指向一个 action 为 submit 的真实热点。
   * 它的含义随 `input` 而变：
   * - `input` 不写 / 'none'：**点它就直接提交**（用背包顺序比对答案）
   * - `input` 为 'numberpad' / 'form'：**点它打开输入面板**，玩家在面板里输
   *
   * 后者是刻意的：面板常驻会挡住大半个场景（第 5 关那个 6 项表单尤其明显），
   * 玩家看不清该点哪儿。所以面板默认关着，点这个热点才弹出来。
   */
  submitNodeId: string;
  /**
   * 标准答案。**由形状决定怎么判**，不需要额外字段：
   * - `string[]`   → 有序比，逐位相等
   * - `{键: 值}`   → 按键比，顺序无关
   *
   * 之所以不另加一个 answerKind 字段：数组和对象在 JSON 里没有歧义，
   * 少一个字段 A/B 就少一处写错的机会。
   */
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
  /**
   * 答错后锁多少秒不能重交。不填 = 只提示错误，不做任何惩罚。
   *
   * 两种口径都支持是刻意的：第 1 关的红圆章是故意设的辨析项，
   * 答错本身就是玩法的一部分，那种关就不该罚；而密码类的关卡
   * 不加惩罚玩家会一路穷举，所以要能锁。
   */
  wrongCooldownSec?: number;
}

export interface RewardConfig {
  /** 通关解锁的地图节点，E 的地图按这个挂入口 */
  progress: string[];
}

/**
 * 通关后要展示的漫画卡（每关最后那张拼图，不是背包道具）。
 *
 * 播放顺序：先播通关热点自己的 `detailKey`（如果配了 `finishHoldSec`），
 * 再播 `front`，最后播 `back`，然后才交回 E 的结算页。两面各停 `holdSec` 秒。
 *
 * 十张卡的背字连读就是「知行相伴谜站终有答案」—— 所以背面单独给一张图，
 * 不能和正面合成一张（L10 要按背字归位）。
 */
export interface FinishCardConfig {
  /** 卡片正面（插画），放在 `details/` 下 */
  front: string;
  /** 卡片背面（那个字），放在 `details/` 下 */
  back: string;
  /** 正反面各停几秒。默认 1.2 秒；写 0 或负数会被校验层拦掉 */
  holdSec?: number;
}

/**
 * 关卡彩蛋（FR-13）。
 *
 * 彩蛋挂在**某个热点的 nodeId** 上：玩家在这个热点上操作成功（inspect 看一眼、
 * pickup 拿走、use 解开）就算发现。**不参与主线判定** —— 不影响答案、解锁和
 * 双人同步，发现记录只给 E 的图鉴用。
 *
 * **每个玩家自己发现自己的**：彩蛋不广播给对面，也不要求两人都发现。
 */
export interface EggConfig {
  /**
   * 全关唯一、跨版本稳定的 id。不写就按顺序生成 `${levelId}_egg1`。
   *
   * C 的 `library.add` 和 E 的图鉴都按它去重，**上线后别改** ——
   * 改了等于同一枚彩蛋被记成两枚。
   */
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
  /**
   * 是不是只算第一次发现。默认 `true`。
   *
   * 现在一局里无论如何都只记一次（发现集合按 eggId 去重），这个字段是给
   * 「同一枚彩蛋反复触发要不要再提示」留的口子，暂时只透传不改变汇总结果。
   */
  once?: boolean;
  /**
   * 发现时叠在场景上的图（第 2 关点灯就用它）。坐标是**背景原图**坐标；
   * 通常配 `mode: 'sprite'`，把局部图直接摆进 `rect`。
   */
  overlay?: RevealOverlayConfig;
  /**
   * 连点彩蛋（GUIDE 门卫室窗户）：同一场景内连续点击计数，
   * 按次数给不同反馈，到随机阈值后变暗并停止回应。
   *
   * 配了它，正常点击**不会**自动算发现 —— 由界面数到阈值后调 `triggerEgg`。
   */
  knock?: EggKnockConfig;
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
   * 通关后**把完结图停几秒再交回外层**（E 的结算页）。不填 = 通关即走。
   *
   * 只对「通关热点上配了 `detailKey`」的关卡有意义 —— 那一击会弹出一张完结图
   * （第 1 关是 06 号柜里躺着漫画卡那张，第 5 关是结算成功的结算机画面）。
   * 这里的通关热点包括操作通关（`completes: true`）和答题通关
   * （`puzzle.submitNodeId` 指向的 submit 热点）。
   * 不停一下的话，交回外层那一步会把整关连同这张图一起拆掉，玩家只看到一闪。
   * 配了但本关没有这种热点，就是静默不生效 —— 和 `requiresItem`/`detailKey` 一样，
   * 加载时就拦掉。
   *
   * **这几秒不算进用时**：`LevelRuntime.tick()` 在 `status !== 'playing'` 时直接
   * 返回，通关瞬间计时就冻住了，结算报给 E 的 `elapsedSec` 是通关那一刻的值。
   * 双人时两端各按同一份配置停同样久，所以结算页的用时仍然对得上。
   */
  finishHoldSec?: number;
  /**
   * 通关后的漫画卡（每关最后那张拼图）。配了就在完结图之后播正面、背面，
   * 再交回 E 的结算页；不配 = 这一关没有卡片展示。
   *
   * 和 `finishHoldSec` 是**先后关系**，不是二选一：先停 `finishHoldSec` 看场景
   * 完结图，再正反面各停 `holdSec`。总延时由 `LevelView.finishTotalHoldSec()` 算。
   */
  finishCard?: FinishCardConfig;
  views: Record<ViewId, ViewConfig>;
  /**
   * 通关条件之一：**回答一个问题**（点热点提交，或用数字键盘/表单输入）。
   *
   * 可以整个不写 —— 那种关卡靠一个标了 `completes: true` 的 use 热点通关，
   * 比如第 1 关的最后一步是「把凭证插进 06 号柜」，那是操作，不是答题。
   * 两者至少要有一个。
   */
  puzzle?: PuzzleConfig;
  /**
   * 道具 id → 玩家看得见的东西。**写字符串 = 只给个名字**（老配置不用改）；
   * 要图标 / 说明 / 「不进背包」就写成对象。
   *
   * **不填的后果**：背包和道具列表会直接显示 `frag_sign`、`stamp_blue`
   * 这种技术 id，玩家根本不知道那是什么。
   * id 是给配置和存档用的，名字才是给玩家看的。
   */
  items?: Record<string, string | ItemConfig>;
  /** 提示梯度，按顺序解锁 */
  hints: string[];
  /** 沿用 hints 的顺序，在无操作或连续答错时给出下一条。 */
  autoHint?: { idleSec: number; wrongCount: number };
  rewards: RewardConfig;
  /**
   * 本关的彩蛋。不写 = 本关暂未配置（E 的地图和图鉴显示「暂无」，不是 0/0）。
   *
   * 发现记录走 `LevelReview.eggs` 汇总；发现瞬间也会发 `egg:found` 事件，
   * 给外层做「不等通关就上报」用（C 的 `library.add`）。
   */
  eggs?: EggConfig[];
}
