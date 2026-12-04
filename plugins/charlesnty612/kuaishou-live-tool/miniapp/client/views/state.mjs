// 前端：状态一律以服务端接口为准，本地只做展示与「已选中」这类临时交互状态。
//
// 三处刻意的做法：
//   1) 扫码授权是长请求（最长等待 180 秒），期间用 SSE 推来的 auth.phase 更新进度，
//      并始终给出「取消」入口——用户可能不想扫了，不能让他只能关窗口；
//   2) 删除账号/清空本地库必须二次确认，且把「不可撤销」讲清楚；
//   3) 选品的筛选分两层：平台侧（搜索时下发）与本机侧（本地筛选，不重新请求）。
//      界面必须让人看得出这两者的差别，否则「我改了条件怎么没变」会被当成故障。
const REQUEST_HEADER = 'x-miniapp-request';

const $ = (id) => document.getElementById(id);

const state = {
  data: null,
  pulledAt: 0,
  logAccount: '',
  authRunning: false,
  busy: false,
};

const catalog = {
  account: '',
  view: null,
  results: [],
  picked: new Set(),      // 搜索结果里勾选的 relItemId
  localPicked: new Set(), // 本地库勾选
  fixedPicked: new Set(), // 固定区勾选
  params: null,           // 本次搜索用的参数（加载更多要复用）
  hasMore: false,
  cursor: 0,
  // 是否已经搜过（本机侧筛选的"有没有可筛的数据"看它，不看当前可见行数）：
  // 把结果筛到 0 条之后仍然要能放宽条件重新筛，否则一旦筛空就再也回不来。
  searchedKeyword: '',
};

const STATUS_TEXT = {
  online: '在线',
  offline: '离线',
  expired: '已失效',
  checking: '校验中',
  unknown: '未校验',
};

const SHELF_TEXT = {
  auth: '待手动授权',
  on: '已上货架',
  pending: '待上货架',
};

