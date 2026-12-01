/**
 * 对局规则常量（前端通过 /api/bootstrap 同步读取，保证两端一致）
 */
export const RULES = {
  capital: 100000,          // 双方初始资金（跨关滚存）
  fee: 0.00075,             // 单边手续费 0.075%（双边 0.15%）
  step: 0.10,               // 最小调仓单位 10%
  horizon: 15,              // T+15 收盘结算
  decisionDays: 15,         // 决策点 T0 ~ T+14
  legacyWeight: 0.70,       // 高位逃顶局的老仓开局比例
  aiMinTradeDelta: 0.20,    // AI 防毛刺：目标仓位差 >= 20pp 才调仓
  aiClearScore: 65,         // AI 防毛刺：胜算分跌破 65 分清仓线
  matchLevels: 4,           // 闯关模式一局 4 关（4 大核心课题全覆盖、正反混排）
};

export const MOTIF_ORDER = [
  'breakout_follow',
  'ema20_pullback',
  'wedge_climax_low',
  'climax_wedge_top',
];

export const SKILL_META = [
  {
    key: 'cycle_read',
    cn: '周期与位置辨识',
    desc: '分清趋势通道与震荡区间，不在低胜率位置盲目梭哈',
    targetMotif: 'wedge_climax_low',
  },
  {
    key: 'follow_add',
    cn: '右侧跟随执行',
    desc: '出现有效跟随确认棒或 H2 信号时，敢于顺势推高仓位拿住波段',
    targetMotif: 'ema20_pullback',
  },
  {
    key: 'invalid_cut',
    cn: '前提证伪止损',
    desc: '跌回箱体或跌破信号棒低点时，1~2 根内果断砍仓绝不死扛',
    targetMotif: 'breakout_follow',
  },
  {
    key: 'climax_protect',
    cn: '高潮派发锁利',
    desc: '高位抢购高潮破位时及时兑现利润，强势窄旗形时不盲目清仓',
    targetMotif: 'climax_wedge_top',
  },
];
