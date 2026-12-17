/**
 * 职责：虚拟支付推送的进程内一次性 nonce 防护。
 * 边界：只判断「同一份请求在短时间内是否被重复投递」，不替代签名校验，
 *       也不替代 pindou_payment_events 的 DB 级幂等（跨实例/重启后的重放由后者兜底）。
 * 调用方：handleVirtualPayNotifyRoute，在 verifyPushRequest 验签通过之后、解密与分发之前。
 * 关键点：key 覆盖 nonce、timestamp 与原始请求体；TTL 与时间戳容差一致，
 *       过期条目惰性清理，避免缓存无限增长。进程内实现是为了不给 iOS 退款问询的
 *       3 秒应答窗口再加一次数据库往返。
 */
import { createHash } from "node:crypto";

export interface PushReplayGuard {
  /** 返回 true 表示第一次见到这个 key 并已登记；false 表示命中重放或尚未过期的重复投递。 */
  consume(key: string, ttlSeconds: number, nowMs: number): boolean;
}

export function createPushReplayGuard(): PushReplayGuard {
  const seen = new Map<string, number>();
  return {
    consume(key: string, ttlSeconds: number, nowMs: number): boolean {
      for (const [existing, expiresAt] of seen) {
        if (expiresAt <= nowMs) seen.delete(existing);
      }
      const expiresAt = seen.get(key);
      if (expiresAt !== undefined && expiresAt > nowMs) return false;
      seen.set(key, nowMs + ttlSeconds * 1_000);
      return true;
    },
  };
}

/**
 * 明文模式下微信的 signature 只覆盖 token/timestamp/nonce，不覆盖报文体。
 * 因此本地防重放的 key 必须把原始 body 一起算进来，否则攻击者换掉 body 就能复用同一签名。
 * 安全模式的 msg_signature 本身已覆盖密文，这里再算一次只是保持两种模式同一套判定。
 */
export function pushReplayKey(
  nonce: string | undefined,
  timestamp: string | undefined,
  rawBody: string,
): string {
  return createHash("sha256")
    .update(`${nonce ?? ""}|${timestamp ?? ""}|`, "utf8")
    .update(rawBody, "utf8")
    .digest("hex");
}
