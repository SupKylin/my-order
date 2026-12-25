# 首页每日统计与店铺汇总

## 业务问题数据分析报告（本地完成，待发布）

店铺汇总的“业务问题金额”区域提供“下载数据分析报告”按钮，按当前已查询的日期、站点、所属账号及店铺分组生成 Excel。报告包含分析摘要、问题分类、问题与平台状态交叉分析、原因维度和问题订单明细五个工作表。

报告以商品明细为基本单位，同时按店铺＋订单号去重订单数。不可分配、采购失败、人工亏损、平台取消和平台已退款可以交叉出现；交叉表按组合统计，金额不把各分类相加当作净损失。金额缺失会保留缺失数量并显示“—”，平台取消与退款同时存在时单独归入“已取消且已退款”。下载接口为登录用户只读接口 `GET /api/home/business-issues/report`，复用店铺汇总的 PST 日期和权限筛选，不写入数据库。

## 加拿大退款双条件统计（2026-12-22，本地待部署）

用户最新要求加拿大不等待财报导入，按系统字段过滤：采购状态为“采购成功（未出跟踪号）”“采购成功（已出跟踪号）”“采购成功（已发货无单号）”任一项，且**同一订单商品对应的官方退款明细状态为“已退款”**，两项同时成立才计入。沿用采购成功规范化函数兼容空格/中英文括号，不把“采购成功（砍单）”、采购失败、采购中或其他未知状态当成功。

统计金额取已关联 `returnInfo.lines[].amount`，必须为CAD、有效非负值；CAD按USD 1:1展示，不再乘数量，不用订单面额、采购成本或采购售后退款代替。订单多条退款只累计已退款的明细，同一退货单/退货行/PO/SKU去重，冲突金额排除并提示。采购成功之外的订单，即使退款已完成也不纳入。按当前采购状态即时重算，状态改变后刷新生效，不修改原订单、工单或采购数据。

加拿大月卡、逐店列和连续12个月图独立取已同步关联的退款数据，按已保存的 `completedAt` 转PST完成月份归属，独立于订单日期范围；默认仍11月起连续12个月。加拿大图仅一组“采购成功且已退款”，不伪造每月两期财报；点击显示逐店该月订单数、退款明细数及金额。美国仍按财务报表出具月、两期/其他期堆叠，算法不变。

缺金额、币种不符、重复冲突、身份或完成时间异常均排除并提示；完成月份不明的记录在各月提示待核实，不任意分摊。全部有效金额未知时显示横杠；仅当已同步本地记录内没有匹配退款时为0，这不表示平台全量采集已完成。未来月份不展示0。页面明确为“已同步记录”，未请求新接口，未扩大历史退货同步范围；手动关闭订单的退款字段仍遵循原同步冻结规则。

实现复用首页现有500条分页扫描，并在下单日期过滤之前单独聚合加拿大退款，遵守店铺权限、站点及自有三方分组；无新表/列/依赖/轮询。新增聚合只下发月份金额和计数，不泄露订单号或退款原文。123项相关单元/前端测试、13项隔离MySQL集成测试及生产构建通过；模拟API宽屏/手机检查覆盖站点切换、过滤说明和月份详情。未推送/打包/部署。

## 加拿大财务接口核实（2026-12-22）

已直接读取官方公开页面（HTTP 200），确认加拿大**有财务文件**，但当前公开财务API范围仅美国站。不是断言加拿大没有报表，也未用单个店铺鉴权失败来推断平台能力。

- 官方 Payments Reports：`https://developer.walmart.com/global-marketplace/docs/payments-report`，明示 `Market availability: US only`。
- 官方报表目录：`https://developer.walmart.com/global-marketplace/reference/getavailablev1reconreportdates-1`，`/v3/report/reconreport/availableReconFiles?reportVersion=v1` 标注US only，WM_MARKET允许值只有us。
- 官方Recon JSON：`https://developer.walmart.com/global-marketplace/reference/getavailablev1reconreportasjson-1`，`/v3/report/reconreport/reconFileJson` 同样US only、WM_MARKET只有us。
- 官方WFS Settlement报告指南：`https://developer.walmart.com/global-marketplace/docs/request-a-settlement-report` 也为US only，不能当作加拿大替代端点。
- 加拿大卖家指南（2026-01-12更新）：`https://marketplacelearn.walmart.com/ca/guides/Walmart%20Fulfillment%20Services%20%28WFS%29/Reports/wfs-reports---marketplace-and-wfs-payments`，说明Seller Center → Reports → Payments and fees按结算日期下载Marketplace and WFS Payments，包含账期、Currency、Transaction Type=Refund、Amount、Amount Type等字段。

商品库现有Walmart客户端未找到财务接入。已将页面和加拿大财务状态改为“公开财务API仅美国支持，加拿大可下载财报”；不伪造CA端点，不修改原认证。不自动采集美国报表作为加拿大数据。当前尚无财报文件导入功能，未请求实际店铺财务接口。用户随后改为加拿大“采购成功且官方已退款”的本地已同步记录统计，见最上方规则；此业务统计不等于财报API接入。

## 平台退款改为12个月财务报表（2026-12-22，本地待部署）

用户要求以沃尔玛财务报表退款为准，连续12个月而不是自然年，默认从11月报表开始。当前默认窗口为2026-11至2027-10；页面新增独立“退款报表起始月”，查询后连续展示12个月。默认采用最近一个已开始的11月周期（系统最早支持2026-11），也可选择2026-11至当前PST月之间的其他起点。此窗口独立于上方订单日期筛选，仍遵守账号、站点、店铺及自有/三方分组。

- 平台退款卡改为“当月已出报表退款金额”，逐店列同口径；来源从 `monthlyReturns` 切换至现有 `reconciliation` 财务报表缓存，**按目录中的报表出具日期归月**，不是账期结束月、退款完成月或下单月。例如11月3日报表即使覆盖10月20日至11月2日，整份退款仍计入11月报表柱。
- 复用既有财务解析：只汇总Transaction Type=Refund的商品款、运费、商品税、运费税，负向退款转为正向展示、退款冲正抵减；佣金返还、代扣税、平台资助及其他结算调整不计入客户退款金额。不是 `Total Payable`，不是采购退款或卖家净扣款。不同口径的旧Returns金额可能与新图不同，不混用也不回退。
- 每月一根柱子，各店按报表日期排序分第1期、第2期并汇总堆叠；第三期及以后计入“其他期”，不丢弃。正负方向分别堆叠，合计保留净额。点击/键盘选择月份打开各店报表日期、账期、金额和获取状态。图表本身允许手机横向滚动。
- 未出具/未取得/异常/未来月份不冒充0；完整报告明确无退款时才可展示0。少于两期显示待补齐，已取得两期仅表示当前目录已知数据，不承诺最终完整。目录失败时显示已取得历史报表并提示；同日期别名只计一次，金额冲突或不同日期对应完全相同账期则标记异常暂不累加，避免猜测重发/补充报表导致重复。
- 新接口响应只增加已授权店铺的逐报表合计、报表日期、账期和状态，不返回订单号、交易明细或原始财务JSON。切换密钥后旧来源不可见。加拿大无已核实等效财务报表接口，明确不可用，不使用美国站/Returns数据替代。
- 首页平台采集停止为该汇总额请求Returns，不再以其版本/错误触发额外采集；原订单退货同步、日统计退款、订单利润/卖家净扣款、上期支付及其他统计逻辑不变。财务采集沿用现有目录、分页和完整历史缓存，无新增外部接口、依赖、数据库列或迁移。新图可直接读已有有效财务缓存。

验证：117项相关单元/前端测试、12项隔离MySQL集成测试通过；覆盖报表月跨账期归属、跨年12月窗口、两期/第三期、正负冲正、缺一期、零额/缺失、重复日期/账期、目录失败、权限/站点/店铺筛选、旧Returns不混用、原统计保留。生产构建通过；模拟API Chrome宽屏/手机检查了图形、账期弹窗及切换起点，未读取真实财务账户或操作正式服。本轮未打包、推送或部署。

## 业务问题金额与占比（2026-12-22，本地待部署）

原有店铺数、期间订单/销售额、昨日订单/销售额、待结算、上期支付、订单统计列、八项绩效、周/月利润及每日店铺统计全部保留；原当月退款卡移至分析区；随后按用户最新要求改用财务报表口径（见上节），其他原统计保留，已加组件回归验证。

店铺汇总在自有/三方概况中新增独立分析区和逐店明细列：不可分配订单金额、采购失败订单金额、平台取消订单金额、人工标记亏损订单金额；平台当月退款金额单独展示。当前权限、站点、所属账号和店铺筛选沿用原接口，金额跨全部分页汇总。每次进入/刷新实时读取订单与采购数据，不新建数据库字段，不另加轮询或外部请求。

- 四类订单问题按所选PST下单日期及明细的**当前状态/标记**统计，不表示问题发生在该日期。不可分配只认 `purchase.allocatable=否`；采购失败只认 `purchaseStatus=采购失败`，不从未审核或无采购渠道推断；平台取消只计商品行所有平台状态均为Cancelled；人工亏损只认 `isLoss=true`。
- 各类金额只累计命中商品明细的 `orderAmount`（商品金额与运费，不含税），不将同订单正常SKU一起纳入；含仍有该标记的已取消/手动关闭订单。订单数每店按客户订单号去重，跨店同号分别计数；明细数单独显示。
- 订单占比＝该类去重订单数÷期间全部去重订单数；金额占比＝该类明细金额÷期间全部明细金额（**含取消订单**，不同于排除取消行的期间销售额）。跨店先汇总分子分母，再计算百分比，不平均各店百分比。加拿大继续按USD 1:1，无汇率改动。
- 分类可能重叠，不相加为总损失。人工标记亏损金额是订单面额，不是扣除成本后的净亏损。无订单/零金额分母显示“—”；金额缺失显示已知金额和缺失条数，相关金额占比不可用；全部金额缺失显示“—”。缺少平台下单时间的明细不猜测归属，显示未参与期间统计数量。
- 平台当月退款按最新要求改为财务报表出具月份退款（见上节）。与所选订单期间口径不同，不计算退款订单/金额占比，不套用其他分母。

验证：71项相关单元/前端测试、11项隔离MySQL集成测试通过，无跳过；覆盖超过500条查询分批、权限/站点/自有三方隔离、PST边界、重叠订单、取消及闭单、缺失值、跨页汇总、占比和刷新。原首页集成测试补齐模拟财务快照的当前退款版本，避免把本来需要补采的旧快照当作完整快照。生产构建通过；模拟API的Chrome宽屏和手机（收起导航）检查通过，未操作正式服。

首页路由 `/home`，登录后的默认入口，按日期倒序展示按美西标准时间 PST（固定 UTC−8）的最近 30 天（含今天）的全部授权店铺汇总。“每日订单汇总”只在首页展示。菜单 `/store-summary` 直接展示店铺概况与绩效，支持页面纵向滚动：顶部一套全局日期、所属账号、店铺多选筛选；中部分别展示自有、三方店铺的概况卡片和店铺列表，包含在线 SKU、待结算金额、上期平台已支付金额、当月退款额及八项绩效；下方增加周／月利润统计及所选期间的“日期＋店铺”订单统计。各表独立分页，默认近 30 天（含今天），查询和刷新统一读取一次结果。

## 权限与展示

- 管理员、主管、采购可查看全部已维护店铺及金额；运营只能查看当前账号所属店铺。
- 所属关系每次读取重新校验，不接受客户端传入账号扩大范围。接口不返回密钥或付款账户信息。
- 店铺汇总全局日期、所属账号、店铺多选筛选同时作用于自有/三方概况、汇总卡片、周／月利润和每日店铺统计。点击查询才生效，翻页不请求、刷新沿用已查询条件，重新查询和重置将各列表返回第1页。日期按固定 PST、包含起止当天；可选自2026-10-01至今天，默认近30天含今天。概况中的订单数、销售额及订单状态计数改为“所选期间”口径；昨日指标仅包含所选期间内的PST昨日。首页的30天每日订单汇总保持原口径。
- 账号下拉支持按姓名或登录账号搜索；店铺多选为并集，与所属账号条件取交集。选项始终来自当前账号有权限的全部店铺，筛选为空结果不回退全部；运营不能通过参数扩大店铺范围。
- 店铺新增/编辑提供“三方店铺”开关，现有及新店默认自有；不改变店铺名称、订单匹配键、密钥或数据权限。标记在店铺管理、订单列表/编辑、店铺汇总、店铺下拉和同步弹框中展示。按当前标记将全部所选店铺分为自有/三方两组，每组跨分页汇总金额与订单指标，绩效继续逐店展示，不平均合并百分比。标记改变后下次查询立即生效，不重写订单。
- 全局日期仅改变订单指标；在线SKU、绩效及财务数据保留平台自身周期和来源日期。绩效30/60天、待结算金额、上期已支付及当月退款不冒充为所选订单日期区间的数据；账号和店铺筛选仍控制它们的展示与分组汇总。
- 进入页面或点击“刷新统计”时，按数据库最新订单和采购信息重新计算，不直接请求 Walmart，也不自动轮询。在线 SKU、绩效及财务数据仍读取每日平台快照；平台快照缺失或过期不影响订单实时统计。
- 概况页顶部“待结算金额汇总（USD）”跨分页汇总当前账号有权限且符合已查询条件的全部店铺。未获取金额不按零计入，并显示未获取店铺数；沿用历史快照或接口失败后保留的金额时显示历史金额店铺数。全部未获取时显示“—”。金额按美元分精确累加，保留负余额。
- “上期平台已支付金额（USD）”取最近已结束报表的 PaymentSummary / `Total Payable`，不再验证 `Transaction Description`，也不要求 `Deposited in account`。展示账期起止及报表日期，不代表银行到账。金额缺失或非USD仍明确提示；更晚报表获取失败时不拿更早账期冒充上期。相同支付汇总记录去重。
- 加拿大店铺的在线 SKU 使用 Global `GET /v3/items/count?status=PUBLISHED`，读取 `PUBLISHED` 响应字段。加拿大当月退款按 Global Returns 创建时间范围查询，分别覆盖自营与 WFS，并按 `REFUND_COMPLETED` 事件落月；金额币种必须为 CAD。官方文档把 Payment Statement、Recon/Available Recon Reports 和 Seller Performance APIs 标注为 US only；加拿大结算、上期支付及绩效显示不可用，不套用美国 USD 解析器。

## 周／月利润统计（2026-11-09）

- 店铺汇总增加“利润统计”区域，可切换按周／按月；与概况和每日表共用顶部已查询的日期、所属账号、店铺多选及数据权限。自有、三方分组，每组逐店逐周期展示并给出全量合计，分别分页。
- 按官方原下单日期、固定 PST（UTC−8）归组；周一至周日、自然月，周期倒序。同一周期按店铺名排序。仅统计所选日期范围的订单，截取了部分周/月时明确显示“所选”日期，不扩展到筛选外订单。
- 仅累计未取消、已结算且保存了佣金费率、采购成本及应填退款金额的商品明细；利润＝订单金额－佣金金额－采购成本－Walmart退款金额（卖家净扣款）＋采购退款金额＋争议成功金额，与订单列表、完整导出共用十进制公式。佣金使用订单结算时固定的费率，不读取当前店铺费率回算历史；采购成本沿用已保存快照。
- Walmart退款金额统一使用卖家净扣款：只采用完整关联的官方Recon交易净额，禁止手工修改及Excel覆盖；没有已退款记录按0，已有退款但官方净额未知、覆盖不完整或有冲突则未计算。客户含税退款不直接扣利润。采购退款使用工单已保存金额，处理中也计入；无工单按0，有工单但金额空则未计算。争议成功金额空值按0。退款和争议金额在利润统计中归原订单日期，不按退款或修改时间归组；原“当月退款额”仍独立按实际退款发生日期统计。
- 销售额、佣金金额、采购成本、Walmart退款金额、采购退款金额、争议成功金额和利润均只累计已计算明细；周/月表及自有/三方组各增加三项金额合计，另展示已计算、未计算及取消排除条数。存在有效订单但全部缺数据时金额为“—”，不伪装成0；真正无订单时为0。部分可计算时显示该部分合计及未计算数量，页面明确提示统计范围。
- 进入、查询或刷新时复用现有订单分批读取，同一次扫描生成周/月结果；切换周期和翻页不发送新请求，不新增 Walmart 请求、外部组件或定时任务。现有SKU、绩效和财务快照周期不变。

## 每日统计口径

上述退款利润调整已于2026-11-09随 `20261109033018068-61205e` 发布；线上四角色周/月统计查询及字段校验通过，沿用店铺权限和原有统计周期。

按 Walmart 原始 `orderDate` 转换为美西标准时间 PST（固定 UTC−8）日期分组，与订单管理的出单日期一致；每次读取实时生成含今天的最近 30 天统计，今天从 PST 00:00 计至本次读取时刻。状态取数据库当前值，不是历史状态变化次数；排除本次读取时刻以后的异常下单时间。无订单日期仍展示一行零值。每日店铺统计先按日期倒序，同一天按销售额数值倒序，金额相同按店铺名、店铺 ID 排序，缺失金额排在该日期末尾；先排序，再筛选与分页。

| 指标             | 口径                                                   |
| ---------------- | ------------------------------------------------------ |
| 总销售额         | 商品金额＋运费，不重复乘数量、不含税，排除已取消商品行 |
| 总订单数         | 按店铺＋客户订单号去重，包含已取消订单                 |
| WFS 订单数       | 履约方为 WFS / WFSFulfilled，按店铺＋客户订单号去重    |
| 已审核           | 审核状态为“已审核”的商品明细数                         |
| 不可分配         | 是否可分配为“否”的商品明细数                           |
| 采购中、采购失败 | 分别精确匹配对应采购状态的商品明细数                   |
| 虚拟单号发货     | 运营订单状态精确等于“已发货，虚拟单号发货”的商品明细数 |

## 当月退款额与上期已支付（2026-11-03）

- 每日订单汇总、每日店铺订单统计移除退款列。店铺概况新增“当月退款额（USD）”列和顶部汇总，按已查询且有权限的店铺跨分页汇总。
- 当月退款改从 `GET /v3/returns` 取得，按固定 PST 本月1日至采集时刻的 `REFUND_COMPLETED` 事件时间归集，不用退货创建日期、订单下单日期或财务入账日期。包含旧订单、旧退货在本月完成的退款，不要求订单已在本系统。
- 本月修改时间分7天窗口查询，同时传起止时间，每页50条；按官方 nextCursor 取完，校验总条数，单店单轮最多100页。跨页/窗口按退货单号去重，同订单多个退货单分别处理；相同记录采集期间变化则本轮失败，避免混合金额。
- 当前状态为 `REFUND_COMPLETED` 且完成时间在本月的明细，直接累计接口含税 `lineTotal`，不重复乘数量，不再验证退款数量与商品数量或整单 `totalRefundAmount` 是否一致。同月多个完成事件只累计一次行金额；跨月分次完成而缺少本月独立金额时跳过并提示。
- `NOT_REFUNDED`、`REFUND_INITIATED`、`REFUND_PENDING`、`CANCELLED`及退款取消状态不计入，即使有旧完成事件、`refundedQty`大于0或退货状态为`COMPLETED`。缺少有效金额、完成时间或状态未知的行单独跳过，并提示数量及原因；同退货单的其他有效行照常显示。全部候选行均无有效金额时不伪装为0；完整获取且没有已完成退款时显示0。
- 此口径是接口确认的完成退款金额，含税，不再是报表含冲正的财务净额。不能据当前单店样本保证所有无退货退款场景均被接口覆盖。完整取回且无当月完成退款时为0；请求失败仅保留同月上次成功金额并标记历史值，跨月不带入上月金额。
- 页面展示来源、统计范围及采集截至时间；退款仍每日 PST 00:00 采集，刷新页面读取快照，不直接请求平台。当前没有财务报表覆盖当月时，也可展示退货退款接口确认的金额。
- “上期平台已支付金额（USD）”取最近已结束报表的 PaymentSummary / `Total Payable`，不再验证 `Transaction Description`，也不要求 `Deposited in account`。展示账期起止及报表日期，不代表银行到账。金额缺失或非USD仍明确提示；更晚报表获取失败时不拿更早账期冒充上期。相同支付汇总记录去重。
- 所有金额保留USD验证和精确小数累计；未知费用和分页异常继续报错，不伪造0。统计只返回聚合结果，不返回报表原文和客户身份信息。

## 店铺概况统计口径

统计现有数据库内 Walmart 原始下单时间不早于 `2026-10-01T00:00:00-08:00` 的订单，范围与订单接入起点一致，不主动补拉历史订单。下单时间取 `OrderItem.walmart.orderDate`，而不是按美西日期存储的 `orderDate` 列。

| 指标               | 口径                                                                 |
| ------------------ | -------------------------------------------------------------------- |
| 总订单量           | 每家店铺按客户订单号去重，包含已取消订单                             |
| 总销售额           | 商品明细的商品金额＋运费相加，不重复乘数量，不含税；排除已取消商品行 |
| 昨日订单量、销售额 | 接口原始下单时间位于 PST 前一日 `[00:00, 次日00:00)`，其他口径同总计 |
| 未发货订单         | 存在 Created 或 Acknowledged 商品行的客户订单，去重计数              |
| 待确认数           | 存在 Created 商品行的客户订单，去重计数                              |
| 取消订单数         | 存在 Cancelled 商品行的客户订单，去重计数，包含部分取消订单          |
| 待采购数           | 审核状态为空的商品明细数                                             |
| 采购成功数         | 采购成功未出跟踪号、采购成功已出跟踪号的商品明细数，兼容括号与空格   |

同一客户订单可包含不同状态商品，因此未发货、取消等指标不是互斥分类。缺失接口原始下单时间的数据不猜测日期、不计入以上指标，表格提示缺失明细数。金额用 20 位定点整数累加，最终展示两位小数。

## Walmart 指标

2026-12-11 官方文档核实：[SKU 状态计数（Global）](https://developer.walmart.com/global-marketplace/reference/getcountbystatus)、[付款报表（US only）](https://developer.walmart.com/global-marketplace/reference/getpartnerstatement-1)、[Recon（US only）](https://developer.walmart.com/global-marketplace/docs/recon-report)、[Seller Performance API（US only）](https://developer.walmart.com/global-marketplace/docs/seller-performance-api-endpoints)。请求头枚举包含 `ca` 不代表每个端点均支持加拿大，须以端点的 Market availability 为准。本次未完成真实加拿大账号联调，本地 MySQL 连接被拒绝；模拟测试不能证明店铺实际权限和响应。

全部使用已有店铺密钥和服务端 Walmart 客户端，只调用只读接口，不调用确认订单或修改商品接口。加拿大站在线 SKU 使用与商品库一致的 Global 商品列表分页接口，退款按 Walmart Canada 创建时间查询并单独覆盖 WFS；加拿大财务报表仍无已核实的等效接口；加拿大绩效改用下述独立 Pro Seller 数据源。

### 加拿大在线 SKU 与订单兼容修复（本地待发布）

2026-12-11 用户页面显示 SKU HTTP 400；后续诊断确认实际失败于 `/v3/token`，错误 `INVALID_REQUEST_HEADER.GMP_GATEWAY_API`，资源接口尚未调用，不能据此认定计数端点不可用。以下商品列表兼容改动并不解决 token 请求头拒绝。加拿大在线 SKU 改为 `GET /v3/items?nextCursor=*&limit=50`，沿用商品库实现，分页按 SKU 去重后只统计 `publishedStatus=PUBLISHED`，不将 `totalItems` 当在线数量。重复滚动游标有新 SKU 时继续；总数变化、分页提前结束、缺少发布状态或无新数据则失败并保留历史值。仅缓存数量，不保存商品原文；最多 2000 页。加拿大快照版本 `global-performance-items-v2`，旧结果上线后重新采集；美国仍用状态计数。

加拿大订单查询对齐商品库的秒级 UTC 时间格式；支持 `?cursor=...`、`cursor=...&offset=...` 以及不透明游标，始终保留原日期/履约渠道。HTTP 错误只附加官方错误码和已知参数名，不保存响应描述、凭据或原始错误正文。62 项相关离线测试通过；真实店铺已运行 `releases/check-canada-api.sh`，确认 token 请求失败；进一步诊断显示市场头正确，`error.field=Authorization` / `Incorrect Authorization header`；应先核对店铺绑定的同一组原始 ID/Secret，再验证资源接口。新错误提示明确令牌认证失败，尚未部署，不声称资源接口已验证。

### 加拿大 Pro Seller 适配（本地待发布）

加拿大站单独调用 `GET /v3/insights/sellerIncentives`，请求头为 `WM_MARKET: ca` 和 `WM_GLOBAL_VERSION: 3.1`。接口明确支持 CA；返回 `payload.currentTier`、`eligibleTier`、`nextRefreshDate`、`criteriaMetadata`、`criteriaTier` 和 `rewards`。页面展示独立八项计划指标，不映射为美国的八项卖家责任率。一次请求读取全部指标，不逐项请求。

| 加拿大字段           | 显示指标与周期                     |
| -------------------- | ---------------------------------- |
| `onTimeDeliveryRate` | 准时送达率，90 天，原值百分数      |
| `promiseAccuracy`    | 实际与承诺配送差，90 天，原值天数  |
| `cancellationRate`   | 取消率，90 天，原值百分数          |
| `sellerResponseRate` | 48 小时内回复率，30 天，原值百分数 |
| `contentScore`       | 已发布商品的内容评分               |
| `priceMbScore`       | 价格竞争力，30 天                  |
| `orders`             | 完成订单数，滚动 90 天             |
| `activeDays`         | 活跃天数                           |

这些指标均来自接口，不从本地订单推算。计划等级、各项达标等级、奖励启用状态和下次等级刷新日期保留平台值，不硬编码等级或门槛。缺失或非法数值显示不可用，其余有效项仍展示；整体标记 partial 并在当日有限重试。请求失败保留本市场历史值和原采集时间并标明更新失败。加拿大快照来源版本独立更新，上线后旧加拿大快照失效并重新采集，美国快照不变。无新增数据库表或依赖。

核验来源：[Global Pro Seller API](https://developer.walmart.com/global-marketplace/reference/getsellerincentivesinfo)、[接口指南](https://developer.walmart.com/global-marketplace/docs/get-sellers-pro-seller-tier-status-and-reward-details)、[加拿大 Pro Seller 规则（2026-10-20 更新）](https://marketplacelearn.walmart.com/ca/guides/pro-seller-overview?locale=en-CA)、[官方市场映射说明](https://developer.walmart.com/ca-marketplace/docs/market-specific-to-global-api-mapping)。文档存在版本差异：API 介绍仍称加拿大单一等级，而最新加拿大业务页已列多等级；`criteriaMetadata` 父节点与子字段市场标注也不一致。因此解析实际返回字段，不假定 CA 一定返回全部八项，不将示例当成真实账号联调结果。

加拿大待结算金额、上期支付和财务净退款仍不可用；Pro Seller 的奖励字段不是结算金额。加拿大金额按 1 CAD = 1 USD 统一展示和计算，订单、日销售、月退款、利润汇总不使用旧汇率快照；原始接口响应仍按 CAD 校验。本地 59 项相关模拟测试和前端构建已通过；真实加拿大账号响应尚未联调。

### 美国 Seller Performance 和财务接口

| 指标                      | 接口及返回字段                                                                                                                                                  |
| ------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 在线 SKU                  | `GET /v3/items/count?status=PUBLISHED` → `PUBLISHED`                                                                                                            |
| 待结算金额（USD）         | `GET /v3/report/payment/statement` → `payload.accountSummary.closingBalance`                                                                                    |
| 上期平台已支付金额（USD） | 最近已结束对账报表 PaymentSummary → `Total Payable`，校验实际支付描述，不使用当前 `paidToYou`                                                                   |
| 退款报表目录              | `GET /v3/report/reconreport/availableReconFiles?reportVersion=v1` → `availableApReportDates`                                                                    |
| 退款报表明细              | `GET /v3/report/reconreport/reconFileJson?reportDate=MMDDYYYY&offset=0&noOfRecords=1000` → `reportData`；分页使用返回的字节偏移 `nextOffset`，`-1` 表示完整结束 |
| 准时送达率                | `GET /v3/insights/performance/otd/summary?reportDuration=30&shippingMethod=ALL_METHODS` → `payload.sellerAccountableRate`                                       |
| 有效追踪率                | `GET /v3/insights/performance/vtr/summary?reportDuration=30&shippingMethod=ALL_METHODS` → `payload.cumulativeRate`                                              |
| 取消率                    | `GET /v3/insights/performance/cancellations/summary?reportDuration=30` → `payload.cumulativeRate`                                                               |
| 回复率                    | `GET /v3/insights/performance/srr/summary?reportDuration=30` → `payload.cumulativeRate`                                                                         |
| 差评率（60 天）           | `GET /v3/insights/performance/negativeFeedback/summary?reportDuration=60` → `payload.cumulativeRate`                                                            |
| 退货率（60 天）           | `GET /v3/insights/performance/returns/summary?reportDuration=60&conditionType=ALL` → `payload.cumulativeRate`                                                   |
| 未收到商品率（60 天）     | `GET /v3/insights/performance/itemNotReceived/summary?reportDuration=60` → `payload.cumulativeRate`                                                             |
| 货运延误率（30 天）       | `GET /v3/insights/performance/lateShipment/summary?reportDuration=30&shippingMethod=ALL_METHODS` → `payload.cumulativeRate`                                     |

美国八项绩效主值均为卖家责任口径：优先读取 `sellerAccountableRate`；没有独立责任率且没有 `overallRate` 时，读取单一 `cumulativeRate`。返回整体率但未返回可区分的卖家责任率时，提示数据不可用，不拿整体率或 0 替代。`lateShipment` 按官方比例示例乘 100 转为百分数，其他接口保留百分数值；不按数值是否小于 1 猜单位。每列标注各自的统计周期。

首页、店铺汇总内的统计时间和接口获取时间按 PST 显示；平台只返回日期时保留原日期，不自行变换平台报表周期。绩效悬停显示平台标准、风险评估、平台报表时间和本系统获取时间；不自行改写平台给出的风险等级。待结算金额展示 `lastUpdatedDate` 和 `scheduledSettlementDate`；上期支付展示实际账期起止和报表日期，非银行到账确认。

平台报表有自身更新时间，因此系统零点刷新不代表平台当时已经生成新报表。接口无权限、空数据或失败不伪装成 0；同一家店铺有历史成功值时保留，绩效明确显示“历史值 · 更新失败”，付款指标显示“最近可用报表 · 历史金额”，保留实际平台报表日期及原获取时间，悬停查看原因。付款 statement 官方接口只支持当前周期，未提供历史日期参数，因此缺失时回退本系统最近成功缓存；没有缓存时保持不可用。官方有效零值仍展示 0，不用上一期非零值替换。更换密钥或系统店铺名后旧平台快照隐藏，下次任务重新采集；订单仍按当前授权店铺即时统计。

官方参考：

- [Item count by status](https://developer.walmart.com/us-marketplace/reference/getcountbystatus)
- [Seller Performance API](https://developer.walmart.com/us-marketplace/docs/seller-performance-api-overview)
- [Negative feedback summary](https://developer.walmart.com/us-marketplace/docs/retrieve-negative-feedback-performance-summary)
- [Returns summary](https://developer.walmart.com/global-marketplace/docs/retrieve-returns-performance-summary)
- [Item not received summary](https://developer.walmart.com/us-marketplace/docs/retrieve-item-not-received-performance-summary)
- [Late shipment summary](https://developer.walmart.com/global-marketplace/docs/retrieve-late-shipment-summary)
- [Payment statement](https://developer.walmart.com/us-marketplace/reference/getpartnerstatement-1)
- [Available reconciliation report dates](https://developer.walmart.com/us-marketplace/docs/available-recon-report-dates)
- [Reconciliation report JSON](https://developer.walmart.com/us-marketplace/docs/recon-report-json)
- [Get available v1 reconciliation report as JSON](https://developer.walmart.com/us-marketplace/reference/getavailablev1reconreportasjson-1)
- [Returns API：修改时间筛选、WFS与分页](https://developer.walmart.com/us-marketplace/reference/getreturns)
- [Return orders：退款完成状态、时间及金额结构](https://developer.walmart.com/us-marketplace/docs/retrieve-return-orders)

## 调度与性能

`startHomeScheduler` 负责在线 SKU、绩效及财务数据的每日采集，随后端启动，每分钟检查 PST 日期；每天 PST 00:00（北京时间 16:00）进入新一轮（最多约一分钟调度偏差），首次启动或停机后自动补做当前日期。每轮最多并行两家，同店铺远端请求串行复用令牌。待结算金额继续取付款报表，上期付款取财务对账报表；当月退款独立取退货退款列表，不新增逐订单请求。失败或待核实指标间隔至少15分钟重试，当天最多采集三轮，成功指标不重复请求。

平台采集使用独立 MySQL 命名锁覆盖多进程运行；同一数据库同时只有一个平台采集任务。每次 `GET /api/home` 在一次一致性读中读取授权店铺、平台快照和当前订单，按每批500条游标分页批量聚合所有授权店铺，不逐店发起订单查询。平台退款读取 `remote.reconciliation` 的逐报表退款合计；前端只收到日期、账期、金额和状态，不收到交易原文或客户信息。接口禁止 HTTP 缓存；店铺汇总两个列表同时进入时合并同一账号的在途请求，完成后不缓存，下一次刷新重新计算。

财务对账首次获取接入起点之后的报表，完整账期缓存到 `store_snapshots.remote.reconciliation`；仅保留账期、按客户订单归集的兼容退款缓存、按交易日期聚合的净退款及已支付汇总，不保存姓名、地址或报表原文。每日查询目录，仅下载新增或失败账期，完整历史账期复用缓存；限制目录最多 100 个账期、每报表最多 1000 页。校验不完整的报表不入缓存；可回退已验证的历史报表小计，但不声称为完整结果。退款缓存仅服务端使用，响应只返回指标白名单和退款统计，客户订单号缓存不下发浏览器。

`store_snapshots` 每家店铺只保留最新一条平台快照。`metrics` 列为兼容数据库结构保留，新平台快照写为空对象，旧订单快照不再用于页面展示。30 天订单统计只存在于当前接口响应中，实时聚合不会写回数据库。删除店铺时级联清理快照，不删除订单。快照更新不写操作日志。当前规模不需要 Redis、消息队列或新增 npm 依赖。此次时区调整仅限首页和店铺汇总；订单列表底部“今日采购渠道分配汇总”继续按北京时间统计。

## 升级与验证

`npm run db:migrate` 增量创建 `store_snapshots`；不清空、重建或回填订单表。现有 Docker 发布脚本已经执行此迁移入口，无需额外发布步骤。

平台来源版本保持 `seller-performance-finance-pst-v6`，新增 `financeFormat: 2` 识别需补取交易日期和支付信息的旧报表缓存；旧完整报表会重新下载一次，后续复用缓存。采集期间订单统计即时可用。若回退旧版本，其版本校验会使新版平台快照失效，并自动重建旧版所需的订单快照。不修改订单、采购、店铺配置数据，也不新增数据库列。

退货退款 `returnsVersion: 2` 与财务对账 `RECON_VERSION: 2` 标识本次口径变更。旧快照补采一次、重置该轮重试计数；失败也写入版本标识，避免每分钟无限重试。缺失或过月退款快照等待同步，不回退到财务报表退款。旧支付缓存重新获取后按 Total Payable 展示，后续复用缓存。复用JSON列，无表结构、依赖或新增组件。

```powershell
node --test backend/test/home.test.js backend/test/home-daily.test.js backend/test/home-reconciliation.test.js backend/test/home-finance-summary.test.js
node --test backend/test/home-returns.test.js backend/test/home-monthly-finance.test.js
$env:DB_NAME = 'my_order_home_test_' + [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
node --test backend/test/home-integration.test.js
Remove-Item Env:DB_NAME
npm run build
```

集成测试只在明确命名的一次性库执行，结束后仅删除测试库；覆盖鉴权、跨店铺隔离、跨日统计、重复迁移、快照幂等、密钥切换、多进程锁和删除店铺后订单保留。每日统计测试另覆盖 30 天日期边界、当前日及未来时间边界、新增订单和修改采购信息后即时刷新、平台快照失效不影响订单、28 家店铺 1200 条测试明细的批量查询、跨 SKU 订单去重、WFS 去重、取消行销售额及精确状态匹配。财务测试覆盖退款跨商品行去重、跨店铺隔离、精确累计及冲正、未知费用与币种、目录缺失与账期断档、字节偏移分页、部分失败重试、历史缓存、零退款、付款请求去重，以及两个金额汇总的零值、负数、缺失和跨分页筛选。

财务提示区分：尚未同步显示“等待同步”；无已结束账期显示“待出已结束账期报表”；缺少有效 Total Payable 显示“报表金额暂不可用”，不再要求确认支付描述。当月退款有效行直接展示，异常行显示“已跳过 N 条退款记录”及原因；实际请求失败显示“接口请求失败”，同月历史值保留并标注。

本次已随20261103090235494-fd78cf于2026-11-03 17:28:32（北京时间）发布。2026-11-03 本地验证：57项相关单元测试、10项隔离库集成测试通过。使用正式只读接口补采本地两家快照，再通过 readHome 读取并以 Playwright 渲染真实快照（测试登录），金额、汇总和提示检查通过，无页面错误。MYZ-L-104 上期2440.51、当月退款105.94；MYZ-L-6 上期781.54、当月退款27.81 USD。上期账期2026-10-03至10-17、报表日期10-20；退款截至2026-11-03T08:44:08Z。合计上期3222.05、当月退款133.75 USD。服务器未更改。

## 退货退款接口验证（2026-11-03，本地已接入，未发布）

- 用户授权先选择一家店铺只读核验。使用本地配置的 MYZ-L-104 凭据请求正式 `GET /v3/returns`；未更新业务库、未发布，也未进行退款操作。Node fetch 连接超时；临时验证通过 Windows curl 完成，未改应用网络配置。
- 按退货创建日期 2026-10-01 至 2026-11-03、每页50条查询取得22个不重复退货单，19条明细含 `REFUND_COMPLETED` 状态时间。报表日期2026-10-20缓存中的8笔退款，在该批记录内均有对应已完成退款，金额逐笔一致。对照源为官方报表缓存，尚未人工核对 Seller Center。
- 示例：客户订单200015554633230，退货单176003248433271550，退款122.30 USD（商品85.39＋运费29.99＋税6.92），完成时间2026-10-16T04:33:18Z。订单200015445268668退款107.50 USD，同样与报表一致。
- 查到订单200015570354907于2026-11-02T15:42:27Z完成退款69.86 USD（固定PST为11月2日07:42:27），超出现有报表缓存覆盖期。此为样本金额，不代表已完整核实的当月总额；退货创建时间不能替代退款完成时间。
- 样本包含 `returnExpectedFlag=false` 的已完成记录，但没有多商品、多数量、同订单多退货单样本，不能据此保证全部退款场景。修改时间增量查询曾返回HTTP400，补充结束时间复测时令牌连接超时；普通订单详情亦连接超时。接入前仍需验证增量查询、退款完成事件去重及部分退款金额；不能直接把整单 `totalRefundAmount` 分配给每条完成事件，也不能把未完成申请计入退款。

后续接入验证：新采集函数同时传入本月修改起止时间成功，MYZ-L-104截至2026-11-03T08:07:12.658Z返回2条已完成退款，金额105.94 USD；前次按创建日期只查到69.86 USD，证明需按修改时间取得旧退货本月变化。仅在内存计算、未写业务库，未在Seller Center人工逐笔比对。54项单元测试、10项隔离数据库集成测试、前端构建、Playwright桌面/小屏检查通过；覆盖多明细、多数量一次退款、跨页去重、部分/多次退款拒绝猜算、跨月、权限和密钥失效。生产代码仍使用原Walmart客户端，Windows curl仅用于本机只读验证。

本地页面补采修复（同日后续）：原本MYZ-L-104网络超时、MYZ-L-6的2条未退款/1条取消/1条发起退款被错误判异常。现已修正并通过实际应用客户端采集，持MySQL任务锁，仅更新本地两家快照的`monthlyReturns`：截至08:28:38Z，MYZ-L-104为105.94 USD，MYZ-L-6为27.81 USD，合计133.75 USD。readHome实际读取与前端渲染真实快照均通过；浏览器测试仅模拟登录和接口传输，不模拟退款金额。用户在本地店铺汇总点击刷新即可读取；服务器未发布。

连接处理：GET获取令牌同样纳入最多3次有限重试；Windows内置fetch连接错误可用Node HTTPS IPv4栈备用连接，仅限读取和令牌请求，共用原请求超时且保留证书校验，不使用shell/curl、代理或固定IP。证书错误、HTTP错误及业务写请求不走备用重发，Linux连接栈不变。网络持续故障仍会提示并保留同月历史金额，不能保证网络永久可用。

## 最新上线验证（2026-11-03）

版本20261103090235494-fd78cf完成标准备份、增量迁移及健康/资源校验；未清空订单采购数据。上线后30家店铺已完成新版当月退款采集（均ok），检查时合计2599.05 USD；25家上期回款可展示。MYZ-L-19、20、21、22、23尚无已取得的已结束账期报表，显示待出报表，不是支付描述校验拦截。详情见本地releases发布结果文档。
