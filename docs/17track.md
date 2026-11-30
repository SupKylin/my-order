# 17TRACK 内部物流追踪

2026-11-30，用户确认测试站的 17TRACK 内部运单追踪已测通。17:09:26（北京时间），含物流追踪滚动和窄屏分页修复的提交 `a01cf11` 发布到正式站，版本 `20261130090909278-ae0fce`。公网物流页面脚本和样式均与发布构建哈希一致。

## 使用方式

采购字段 `trackingNumber` 是唯一单号来源，Walmart 的 `platformTrackingNumber` 不参与。订单列表的物流单号列及侧边栏“物流追踪”页均可打开轨迹弹窗。列表支持按单号、订单号、店铺和 Walmart SKU 检索；列表本身只读本地数据库，不批量注册或查询外部接口。

“物流公司”按内部运单号保存。注册响应的 `accepted[].carrier` 对照官方承运商目录显示名称，`origin=3` 标为“推测”；查询轨迹时按 `track_info.tracking.providers[].provider` 展示并去重多家承运商。尚无本地识别记录时显示“待识别”；已有注册记录的历史运单可在打开轨迹后补齐。不根据 Walmart 订单号或单号前缀猜测。正式发布迁移会创建 `tracking_carriers` 表。中文名称来自 2026-11-30 官方编码目录快照，新增编码优先使用响应名称，只有编码时显示编码。

物流追踪页可纵向滚动到底部分页，每页可选 20 或 50 条，翻页后回到列表顶部。窄屏可横向滑动表格查看其余列，右侧保留“查看轨迹”入口。

弹窗先查询详情，只有 17TRACK 明确返回“未注册”（-18019902）时显示“注册追踪”。注册默认自动识别承运商，也可填写正整数承运商编码；无法自动识别时保留注册框并提示补充编码。重复注册（-18019901）视为已经注册，继续查询。注册后可能需等待数分钟，再手动刷新。暂无轨迹、额度不足、需要补充资料等分别提示，不自动重试消耗额度。单号须为5至50位字母、数字或连字符；不擅自拆分或改写单号。

展示 17TRACK 的九种状态（暂无信息、已收到信息、运输中、查询过期、待取件、派送中、派送失败、已签收、异常），合并多承运商轨迹并按时间倒序排列，每条轨迹标明承运商。最多返回200条事件。只返回当前单号的状态、承运商、事件时间、描述与地点，不返回供应商的收件地址、电话、客户标签等字段。

## 接口与配置

官方文档：<https://api.17track.net/en/doc>，2026-11-30核对当前v2.4。承运商编码：<https://res.17track.net/asset/carrier/info/apicarrier.all.json>。

- 注册：`POST https://api.17track.net/track/v2.4/register`
- 查询：`POST https://api.17track.net/track/v2.4/gettrackinfo`
- 认证头：`17token`；JSON请求体：`[{"number":"当前内部物流单号"}]`，仅注册时可另传`carrier`。
- 正常环境：`SEVENTEENTRACK_API_KEY`。
- 测试环境：`SEVENTEENTRACK_STAGING_API_KEY`，不会回退使用正式密钥。

密钥写入服务器运行配置，权限600，不进入浏览器或Git。没有密钥时返回424并提示配置。请求超时15秒；同时检查HTTP、顶层`code`、`data.errors`及单号级`rejected`，供应商错误仅转换为本地提示，不泄露原始响应。注册/查询不发送电话、邮编、邮箱等额外资料；个别承运商要求此类资料时，需在17TRACK控制台补充。没有启用推送Webhook、翻译付费服务或实时付费查询接口。

系统内部路径继续使用 `/api/orders/:id/tracking`（GET）、`/api/orders/:id/tracking/register`（POST）及 `/api/orders/tracking-items`（GET）。服务端重新读取当前订单和店铺权限，不信任客户端传入单号；注册要求登录、正确来源及CSRF。运营只能访问本人店铺；查询不会回写订单或采购状态，也不会取消旧供应商的云端订阅。

管理员的“接口文档”页展示17TRACK官方文档链接和本次使用的两项接口。原Track123文档MCP已移除；没有把官方文档链接称作17TRACK MCP服务。

## 验证

`backend/test/seventeen-track.test.js` 覆盖官方请求结构、错误信封、隐私字段裁剪、多承运商事件、空数据与重复/拒绝提示；`staging.test.js`覆盖环境隔离。

`backend/test/seventeen-track-integration.test.js` 只接受 `my_order_17track_test_数字` 隔离库，创建后销毁；覆盖登录、店铺权限、CSRF、列表搜索、伪造单号忽略、订单单号变更、承运商校验、重复注册、未注册/无轨迹区分及旧文档接口404。

2026-11-30真实密钥已通过getquota认证，剩余200/已用0；未注册真实运单。注册查询测试使用官方结构模拟响应，后续在线部署后再验证实际运单。

本轮结果：8项单测、4项隔离MySQL集成全部通过；前端生产构建、13项部署工具回归通过。Playwright独立浏览器使用模拟接口验证列表搜索、官方文档、注册参数校验/失败重试、签收轨迹、缺密钥提示、运营无文档入口及390px弹窗，无页面异常。截图保存在本地`releases/17track-tracking-desktop.png`和`releases/17track-tracking-mobile.png`，图中为模拟单号。

## 手动部署包

本地 `releases/17track-staging-update-20261130.tar.gz` 是私密交付包，包含测试密钥文件（600）、应用版本`20261130030346953-0d1341`及固定测试目标的更新脚本。上传到服务器`/www/backup/`后执行：

```sh
umask 077 && tar -xzf /www/backup/17track-staging-update-20261130.tar.gz -C /www/backup && python3 /www/backup/17track-staging-update-20261130/staging-update.py
```

脚本先验证测试容器数据库/端口/挂载及17TRACK服务器出口认证，再构建、备份测试库、增量迁移、切换测试容器和验证前端文件。保持1CPU/1GB/pids256限制，正式及旧测试容器只读检查。备份及日志`/www/backup/my-order-staging/releases/`，成功记录`/www/wwwroot/my-order-staging/setup/17track-update.json`。失败会尝试恢复原测试容器；不要重复执行，先读取本次state.json和日志。该私密交付包不应放网站目录或提交Git；应用发布包自身不含密钥。
