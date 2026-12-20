// 门面名表：服务名 -> 挂在 domain 上的公开方法名（空格分隔）。
// 独立成模块，供 domain.mjs 挂门面、tests/facade-guard.test.mjs 做
// 「表 <-> 服务实例」双向一致性校验：服务改名/删方法、或新增方法忘了登记，
// 都会在测试里变红而不是等到调用时才崩。这里只是数据，不 import 任何服务。
export const FACADE = {
  accounts: 'init find sessionInvalidList snapshot accountView runExclusive openBackend authorize importCookies cancelAuthorize checkAccount checkAll removeAccount ensureLiveId registerAbort stopAccount',
  logs: 'exportLogs recentLogs logAccounts accountStats startRound recordCartAdded recordExplained',
  catalog: 'searchCatalog refineCatalog addToLocal importIds addFixedOne listCatalog deleteLocal clearLocal deleteFixed retryAuth markAuthBlocked',
  cart: 'probeLive clearLive shelveItems readCart addToCart removeFromCart explainItem readExplaining settleCart shelfOwnerView',
  rotation: 'rotationView startRotation pauseRotation resumeRotation stopRotation rotationTick',
  collection: 'collectionView collectionMeta listKeywords addKeywords removeKeyword startCollection pauseCollection resumeCollection stopCollection collectionTick',
  backlog: 'backlogView backlogMeta startBacklog pauseBacklog resumeBacklog stopBacklog backlogTick',
  rebatch: 'rebatchView rebatchMeta startRebatch pauseRebatch resumeRebatch stopRebatch rebatchTick',
  stock: 'stockView stockMeta startStock pauseStock resumeStock stopStock stockTick',
  follow: 'listKeywordReplies addKeywordReply importKeywordReplies updateKeywordReply deleteKeywordReply toggleKeywordReply listFieldMsgs saveFieldMsgs sendManualReply fieldControlView startFieldControl pauseFieldControl resumeFieldControl stopFieldControl fieldControlTick',
  danmaku: 'danmakuView startDanmaku pauseDanmaku resumeDanmaku stopDanmaku',
  ai: 'aiSnapshot aiSetConfig aiStart aiStop aiConfirm aiReject aiModels',
  jobs: 'jobViews jobView suspendJobs',
  lifecycle: 'dispose',
};
