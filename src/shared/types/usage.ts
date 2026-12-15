/**
 * Usage shared types — server 用量路由（usage_events 聚合）与 web usage
 * service 共用的响应契约。此前七字段两侧逐字手抄（连 H2 注释同文案），
 * 收敛后本文件即正本。
 */

/** 用量汇总（服务端从 usage_events 成本账本聚合；?projectId= 过滤为项目口径）。 */
export type UsageTotals = {
  inputTokens: number
  outputTokens: number
  cacheRead: number
  cost: number
  /** 价格未知、按 $0 计入的调用数（H2：UI 需提示成本可能低估）。 */
  unknownCostCalls: number
  calls: number
}

export type UsageSummary = {
  totals: UsageTotals
  /** 价目版本（H3：估算可能随价格变动过期）：打包模型目录的数据源 + 生成日期
   *  （scripts/gen-models.mjs 生成；未手配价目时的成本兜底）。 */
  priceCatalogVersion: string
  /** P1-4：服务端权威「本月」聚合（key + 统计），客户端不再自行按时区计算。 */
  currentMonth: { key: string } & UsageTotals
  /** P1-3：未归属任何项目的调用聚合（仅全局视图下发）。 */
  unassigned?: UsageTotals
  byMonth: Array<{ month: string } & UsageTotals>
  byModel: Array<{ model: string } & UsageTotals>
}
