# 订单系统服务器迁移交接

## 已启用入口

- 业务地址：http://8.153.77.160:8080
- 查询接口：GET http://8.153.77.160:8080/api/integration/orders
- 写入接口：PATCH http://8.153.77.160:8080/api/integration/orders/purchases
- 原账号、密码、API Key、接口路径和参数保持；对接调用方需要更新服务器地址。
- 旧入口47.102.186.54保持维护503，三个旧订单容器均已正常停止并关闭自动重启。

## 运行与发布

- 正式容器my-order；迁移时镜像为my-order:release-20261223095217640-352850，与旧服镜像ID一致。迁移后已发布数据保留功能，当前镜像my-order:release-20261225102230302-3ea81b，见[数据保留策略](data-retention.md)。
- 应用仅监听127.0.0.1:3100，Nginx独立监听8080。
- 项目/www/wwwroot/my-order，正式环境配置backend/.env（受限权限）。
- 新服现有MySQL 5.7.40，正式库my_order，独立本机账号order_app；预发布my_order_staging/order_staging、测试my-order-test/order_test。
- 发布工具/www/wwwroot/my-order/deploy/release.py，原check/publish/rollback流程保留；仅docker build增加--network host，防火墙规则不交由Docker修改。
- Docker开机启动，正式容器unless-stopped。预发布和测试资料已迁入但不启用后台任务。
- 新服原有80/443/3355/8443站点与服务保留。

## 数据与验证

最终停写后恢复三库，按主键逐行规范化字段并计算SHA256：68张表、167468行全部一致。正式152753行、预发布12560行、测试2155行。MySQL CHECKSUM TABLE部分结果不一致，但规范化字段内容全量比对无差异，不据内部存储校验值误判数据丢失。

初次迁移37581份上传文件逐份SHA256一致；停写后又同步186份新文件、共197份变化文件约23MB，三环境存储再次rsync checksum核对无差异。正式与测试/预发布运行镜像ID一致，历史镜像归档2.09GB校验一致，历史发布备份7.51GB与Git目录及额外归档checksum均一致。

最终查询：订单7356条、外部待采购4447条、采购售后501条、渠道变更190条；完整Excel导出、订单详情、图片、sharp处理及原API Key查询87条均通过。缺Key/未登录401、空批次写入400符合预期，未试写真实订单或发送测试群消息。新服正式启动后实际服务再次验证通过，公网健康及入口资源正常，后台同步已开始。

## 备份与回退

- 最终切换备份：/www/backup/order-migration-from-47.102.186.54/cutover-1798190487/
- 首次完整备份：/www/backup/order-migration-from-47.102.186.54/precopy-1798169400/
- 原发布备份：/www/backup/my-order/
- 零散历史资料：/www/backup/order-migration-related-archives/
- 原Git项目：/opt/my-order-git，HEAD 225d016ae414d949118898f6dc57a027536a8741。
- 旧服原始业务库和存储保留。

新服已经运行后台同步并开放业务，已有新写入。若要回退，必须先停止新服写入与后台任务、备份并反向同步新数据，再恢复旧入口；不得直接启动旧库。

## 交接后操作

员工使用新入口重新登录；对接同事把基础地址改为http://8.153.77.160:8080，密钥无需更换。旧链接保持维护，不自动转发带凭据的请求。宝塔浏览器窗口保持打开。

迁移临时SSH授权、传输私钥及临时管理凭据已清理，正式应用配置保留，切换后公网复查通过。
