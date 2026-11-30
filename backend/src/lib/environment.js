/** 测试环境在创建数据库连接前校验，覆盖启动、迁移和维护脚本。 */
export function runtimeEnvironment(env) {
  const name = env.APP_ENV || 'production';
  if (!['production', 'development', 'staging'].includes(name))
    throw new Error('APP_ENV 仅支持 production、development 或 staging');
  const staging = name === 'staging';
  if (staging) {
    const testName = /(?:^|[_-])(?:test|staging)(?:$|[_-])/i;
    if (!env.DB_NAME || !testName.test(env.DB_NAME))
      throw new Error('测试环境必须显式配置包含 test 或 staging 的独立 DB_NAME');
    if (!env.DB_USER || !testName.test(env.DB_USER))
      throw new Error('测试环境必须使用包含 test 或 staging 的专用 DB_USER');
    if (!env.DB_PASSWORD) throw new Error('测试环境必须配置专用数据库密码');
  }
  return {
    name,
    staging,
    cookieName: staging ? 'order.staging.sid' : 'order.sid',
  };
}
