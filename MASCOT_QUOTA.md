# 看板娘限流与成本保护运维说明

本功能由三层组成：

1. **进程内限流**：访客/IP 分钟计数、访客/IP/全局并发租约（`usage-limiter.ts`）。
2. **PostgreSQL 每日额度**：访客聊天次数、IP 聊天次数、TTS 字符数、每日/每月预算预留与结算（`usage-store.ts`）。
3. **身份与 IP 防护**：`mascot_visitor` Cookie 使用 HMAC 签名，IP 只存 HMAC 哈希（`visitor.ts`）。

每日规则统一按 **Asia/Shanghai** 自然日计算。

> 当前按单个 Node.js 常驻进程设计。分钟计数、并发租约与全局并发保存在进程内存中；
> 如果以后使用 PM2 Cluster、多实例或多副本部署，需要把这几项迁移到 Redis 等共享存储。
> PostgreSQL 中的每日额度、TTS 字符额度和预算多实例共享。

## 部署步骤

```bash
# 1. 生成新的身份签名密钥（生产环境必做）
openssl rand -base64 32

# 2. 配置 .env.prod（参考 .env.prod.example）
#    MASCOT_IDENTITY_SECRET=上一步生成的值
#    如启用成本预算，再填写价格与预算

# 3. 执行数据库迁移（在能访问生产数据库的环境）
#    若旧库是 db push 创建的、没有迁移历史，先把已存在的旧迁移标记为已应用：
#    DATABASE_URL=... SHADOW_DATABASE_URL=... npx prisma migrate resolve --applied 20260822000000_add_contact_messages
DATABASE_URL=postgresql://... \
SHADOW_DATABASE_URL=postgresql://.../template1?sslmode=disable \
npx prisma migrate deploy

# 4. 重新构建并启动
docker compose -f compose.prod.yml --env-file .env.prod up -d --build
```

> 迁移文件：`prisma/migrations/20261123000000_add_mascot_quota/migration.sql`。
> 如果生产库此前是用 `prisma db push` 创建的，请先确认迁移历史状态再执行
> `prisma migrate deploy`，避免历史迁移被重复执行。

## 关键环境变量

| 变量                                                          |                  默认 | 说明                                                                   |
| ------------------------------------------------------------- | --------------------: | ---------------------------------------------------------------------- |
| `MASCOT_IDENTITY_SECRET`                                      | 回退 `SESSION_SECRET` | Cookie 签名和 IP 哈希密钥，改动会使所有访客身份重置                    |
| `MASCOT_TRUST_PROXY_HEADERS`                                  |               `false` | 只有确认应用在可信代理后面时才设为 `true`；Compose 部署默认透传 `true` |
| `MASCOT_REQUESTS_PER_MINUTE`                                  |                     8 | 每访客每分钟聊天次数                                                   |
| `MASCOT_IP_REQUESTS_PER_MINUTE`                               |                    12 | 每 IP 每分钟聊天次数                                                   |
| `MASCOT_DAILY_REQUEST_LIMIT`                                  |                    30 | 每访客每日聊天次数                                                     |
| `MASCOT_IP_DAILY_REQUEST_LIMIT`                               |                   100 | 每 IP 每日聊天次数，降低换 Cookie 绕过效果                             |
| `MASCOT_MAX_CONCURRENT_PER_VISITOR`                           |                     1 | 每访客同时进行中的聊天                                                 |
| `MASCOT_MAX_CONCURRENT_PER_IP`                                |                     2 | 每 IP 同时进行中的聊天                                                 |
| `MASCOT_GLOBAL_MAX_CONCURRENT`                                |                     5 | 全站同时进行中的聊天                                                   |
| `MASCOT_MAX_INPUT_TOKENS`                                     |                  4000 | 单次请求输入上下文估算上限                                             |
| `MASCOT_MAX_INPUT_CHARS`                                      |                   600 | 单条用户消息字符上限                                                   |
| `MASCOT_HISTORY_TURNS`                                        |                     4 | 历史对话轮数上限                                                       |
| `MASCOT_MAX_HISTORY_CHARS`                                    |                  1600 | 历史对话字符上限                                                       |
| `AI_MAX_OUTPUT_TOKENS` / `MASCOT_MAX_OUTPUT_TOKENS`           |                   384 | 服务端强制输出 Token 上限；新变量优先                                  |
| `MASCOT_TTS_DAILY_CHAR_LIMIT` / `MASCOT_DAILY_TTS_CHAR_LIMIT` |                  5000 | 每访客每日 TTS 字符上限；新变量优先                                    |
| `MASCOT_INPUT_PRICE_PER_MILLION`                              |                     0 | 输入价格：每百万 Token 的货币单位，例如 `15`                           |
| `MASCOT_OUTPUT_PRICE_PER_MILLION`                             |                     0 | 输出价格：每百万 Token 的货币单位                                      |
| `MASCOT_TTS_PRICE_PER_MILLION_CHARS`                          |                     0 | TTS 价格：每百万字符的货币单位                                         |
| `MASCOT_DAILY_BUDGET`                                         |                     0 | 每日成本预算，例如 `1.5`；0 表示不启用                                 |
| `MASCOT_MONTHLY_BUDGET`                                       |                     0 | 每月成本预算，例如 `30`；0 表示不启用                                  |

价格与预算必须使用同一种货币。应用按“最大可能消耗”预留预算，请求结束后按 Provider 返回的实际 Token 结算并释放差额。

> 预算保护只有在对应价格（每百万 Token / 每百万字符）配置为大于 0 时才真正生效；
> 价格留空时费用按 0 计算，预算不会耗尽。
> 当前实现按一个聊天模型和一个 TTS 模型计价；切换 `AI_CHAT_MODEL` 或 TTS 模型时需同步更新价格。

聊天结算依赖 Provider 在流式响应中返回 `usage.inputTokens / usage.outputTokens`
（Provider 配置已开启 `includeUsage`）。若 Provider 不支持或未返回用量，成功请求
也会被标记为 `UNKNOWN` 并保留整笔预算预留，日志会输出告警；
请先确认 Provider 支持流式 usage 再启用预算保护。

## 数据库表

- `mascot_usage`：按 `(scope, identity, day)` 记录聊天次数、TTS 字符和实际 Token。
- `mascot_budgets`：按 `(period_type, period_key)` 记录每日/每月预算、实际费用和预留费用。
- `mascot_cost_reservations`：每次请求一条预留记录，状态为 `RESERVED / SETTLED / RELEASED / UNKNOWN`。

结算与退款均以 `request_id` 加 `FOR UPDATE` 行锁保证幂等；同一个请求重复回调不会重复扣费。

## 未知用量的处理

上游可能已经计费但 Web 服务拿不到实际 Token（如流式中断、Provider 异常）。此时预留记录会标记为 `UNKNOWN`，预算保持占用，不做退款。

定期检查：

```sql
SELECT request_id, kind, model, day_key, reserved_micros, created_at
FROM mascot_cost_reservations
WHERE status = 'UNKNOWN'
ORDER BY created_at DESC;
```

确认某条请求没有产生费用后，需要在事务中同时释放预算占用并更新预留记录。
不要只修改 `mascot_cost_reservations.status`，否则 `mascot_budgets.reserved_micros`
会一直被占用。生产环境建议先备份并核对 Provider 账单，再通过维护脚本或人工事务处理。

## 反向代理与 CDN

- Nginx 必须覆盖客户端传入的地址头：

  ```nginx
  proxy_set_header X-Real-IP $remote_addr;
  proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
  ```

- 如果 Nginx 前面还有 Cloudflare 等 CDN，`$remote_addr` 会是 CDN 节点地址。需要在 Nginx 配置可信 CDN 网段并启用 `real_ip`，否则 IP 额度会按 CDN 节点计算。
- 应用端口不要直接暴露公网；如果必须暴露，设置 `MASCOT_TRUST_PROXY_HEADERS=false`。

## 自动化回归

无需数据库的核心回归（也会在生产构建前执行）：

```bash
npm run mascot:check-quota
```

数据库回归必须先准备隔离的 PostgreSQL 测试库并执行迁移。脚本会拒绝在未显式
设置 `MASCOT_QUOTA_TEST_DATABASE=1` 时运行：

```bash
DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:5432/quota_test \
MASCOT_QUOTA_TEST_DATABASE=1 \
npm run mascot:check-quota-db
```

数据库测试覆盖访客/IP 原子扣减与回滚、TTS 字符、并发每日额度和预算、实际结算、
退款、UNKNOWN 与幂等；测试数据使用 2040 年的独立周期，结束后自动清理。

> 如果测试库或生产库使用 PgBouncer（事务池），必须在连接串加 `pgbouncer=true`，
> 否则 Prisma 的命名 prepared statement 会在同一后端会话复用时报 `42P05`
> （`prepared statement "s0" already exists`）。本项目的 `prisma dev` 本地库就是
> 通过 PgBouncer 暴露的。当前生产 Compose 直连 `postgres:16-alpine`，无需该参数。

## 验收清单

1. 同一访客连续请求超过分钟额度返回 429，且 `Retry-After` 正确。
2. 同一 IP 更换 Cookie 后仍受 IP 每日额度限制。
3. 同一访客并发请求只有一个进入 AI 处理。
4. 并发请求不会突破每日次数和预算。
5. 重启 Node.js 后 `mascot_usage` 中的每日计数保持。
6. 修改服务器时区不影响 Asia/Shanghai 日期。
7. 达到预算后新请求返回 429 `budget`，不调用 AI Provider。
8. 上游正常返回后 `mascot_cost_reservations` 状态为 `SETTLED`，预算预留释放、实际费用增加。
9. 流式中断且无用量时状态为 `UNKNOWN`，预算不被错误释放。
10. 重复结算/释放同一 `request_id` 不会重复修改预算。

## Provider 侧的第二道保险

应用内预算不能完全等同于 Provider 账单。建议为看板娘使用独立的 API Key，并在 Provider 控制台开启：

- 每日/每月消费上限；
- 用量告警；
- 异常调用监控。

这样即使应用层预算配置错误或结算延迟，Provider 侧仍能兜底。

## 数据保留

`mascot_usage` 与 `mascot_cost_reservations` 会随访问增长。建议定期归档或删除过期数据：

```sql
DELETE FROM mascot_usage
WHERE "day" < to_char((now() AT TIME ZONE 'Asia/Shanghai') - interval '180 days', 'YYYY-MM-DD');

DELETE FROM mascot_cost_reservations
WHERE status <> 'RESERVED'
  AND created_at < now() - interval '180 days';
```

删除前请确认没有依赖这些历史数据的对账需求。

## 前端额度接口

```http
GET /api/mascot/quota
```

返回今日剩余聊天次数、TTS 剩余字符、重置时间和全局预算是否耗尽。
聊天与 TTS 响应也会带：

```http
X-Mascot-Quota-Remaining
X-Mascot-Quota-Reset
X-Mascot-TTS-Remaining-Chars
```
