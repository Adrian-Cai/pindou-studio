/**
 * 职责：处理 /api/payments/virtual-notify 的 GET 握手与 POST 事件推送。
 * 边界：只认这一个路径，GET/POST 之外的 method 交回主路由返回 404；
 *       响应走微信 xpay 协议（ErrCode XML / iOS 退款 JSON），不套公共错误包装。
 * 调用方：createHttpApplication，在原支付路由链中按原顺序调用。
 * 关键点：GET 必须原样回显 echostr，否则 MP 后台连回调 URL 都存不进去；
 *         POST 必带查询参数，只验签不拒绝；验签失败回 200 + ErrCode=1 防止 15 次重试；
 *         iOS 退款问询 3 秒内必须应答，异常也要回 result_code=0 不主张拒退。
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import { AppError } from "../shared/app-error";
import {
  decryptPushBody,
  extractPushCiphertext,
  verifyPushFreshness,
  verifyPushRequest,
  verifyPushSignature,
} from "../modules/payments/virtual-pay-push";
import { pushReplayKey } from "../modules/payments/virtual-pay-replay-guard";
import { readRawBody } from "./request-body";
import {
  DELIVERY_EVENT,
  IOS_REFUND_QUERY_EVENT,
  REFUND_EVENT,
  parseDeliveryNotification,
  parseEventName,
  parseIosRefundQuery,
  parseRefundNotification,
  sendJson,
  sendRaw,
  sendText,
} from "./app-helpers";
import type { HttpApplicationDependencies } from "./app-helpers";

/** 处理虚拟支付推送；返回 true 表示响应已写出，调用方直接 return。 */
export async function handleVirtualPayNotifyRoute(
  request: IncomingMessage,
  response: ServerResponse,
  url: URL,
  dependencies: HttpApplicationDependencies,
  requestId: string,
): Promise<boolean> {
  if (url.pathname !== "/api/payments/virtual-notify") return false;

  /**
   * GET 不是业务请求，而是 MP 后台的 URL 握手：点「保存」或「模拟推送」时微信会带
   * signature / timestamp / nonce / echostr 打过来，校验通过后必须**原样回显 echostr**，
   * 否则后台直接判定 URL 不可用 —— 连配置都存不进去，后面一条推送都收不到。
   */
  if (request.method === "GET") {
    const push = dependencies.virtualPayPush;
    if (!push?.token) {
      throw new AppError(503, "VIRTUAL_PAY_PUSH_NOT_CONFIGURED", "虚拟支付推送尚未配置 Token");
    }
    if (!verifyPushSignature(push.token, {
      signature: url.searchParams.get("signature") ?? undefined,
      timestamp: url.searchParams.get("timestamp") ?? undefined,
      nonce: url.searchParams.get("nonce") ?? undefined,
    })) {
      throw new AppError(403, "INVALID_CALLBACK_SIGNATURE", "微信回调校验失败");
    }
    sendText(response, url.searchParams.get("echostr") ?? "success");
    return true;
  }

  if (request.method === "POST") {
    const push = dependencies.virtualPayPush;
    /**
     * 这里曾经拒绝一切带查询参数的请求，等于把全部推送都 400 掉 —— 微信 POST 时
     * 一定带 signature / timestamp / nonce（安全模式还带 msg_signature、encrypt_type）。
     * 现在改成「校验而不是拒绝」。
     */
    const query = {
      signature: url.searchParams.get("signature") ?? undefined,
      msgSignature: url.searchParams.get("msg_signature") ?? undefined,
      timestamp: url.searchParams.get("timestamp") ?? undefined,
      nonce: url.searchParams.get("nonce") ?? undefined,
    };
    const received = await readRawBody(request);
    let rawBody = received;
    try {
      if (!push?.token) {
        throw new AppError(503, "VIRTUAL_PAY_PUSH_NOT_CONFIGURED", "虚拟支付推送未配置验签 Token");
      }
      // 没配 EncodingAESKey 就说明后台选的是明文模式，硬解只会把明文当密文炸掉
      const ciphertext = push?.encodingAesKey ? extractPushCiphertext(received) : null;
      if (!verifyPushRequest(push, query, ciphertext)) {
        throw new AppError(403, "INVALID_CALLBACK_SIGNATURE", "虚拟支付推送签名校验失败");
      }
      /**
       * 明文模式的 signature 只覆盖 token/timestamp/nonce，不含报文体，也没有新鲜度。
       * 验签通过后再补两道本地检查：签名必须是最近生成的，且同一份请求只能投递一次。
       * 放在 try 内是为了复用下面的统一失败分支（200 + ErrCode=1、不发货），
       * 不引入新的响应形态；GET 握手不发货，刻意不加这两道检查。
       */
      const replay = dependencies.virtualPayPushReplay;
      if (replay?.enabled) {
        const nowMs = Date.now();
        const fresh = verifyPushFreshness(query.timestamp, Math.floor(nowMs / 1_000), replay.toleranceSeconds);
        const key = pushReplayKey(query.nonce, query.timestamp, received);
        if (!fresh || !replay.guard.consume(key, replay.toleranceSeconds, nowMs)) {
          throw new AppError(403, "INVALID_CALLBACK_SIGNATURE", "虚拟支付推送已过期或重放");
        }
      }
      if (ciphertext && push?.encodingAesKey) {
        rawBody = decryptPushBody(ciphertext, push.encodingAesKey, push.appId);
      }
    } catch (error: unknown) {
      /**
       * 验签 / 解密失败一律回 ErrCode=1 而不是 4xx：这类故障的根因在配置，
       * 重试多少次结果都一样，回 4xx 会被平台当成网络失败重试 15 次，
       * 把真正需要人看的告警淹没在噪音里。
       */
      console.error(JSON.stringify({
        event: "virtual_payment_push_rejected",
        requestId,
        errorCode: error instanceof AppError ? error.code : "UNKNOWN",
      }));
      sendRaw(
        response,
        200,
        "application/xml",
        "<xml><ErrCode>1</ErrCode><ErrMsg><![CDATA[处理失败]]></ErrMsg></xml>",
      );
      return true;
    }
    const eventName = parseEventName(rawBody);

    /**
     * iOS 退款问询走**完全独立的应答协议**：回的是 result_code / result_info / evidence，
     * 不是 ErrCode。而且它有时限 —— 3 秒内不答，平台就向 Apple 回「不确定」。
     * 所以异常分支也必须答，宁可放过（result_code=0）也不能不答：
     * 不答等于放弃举证、把退款决定权整个交给 Apple。
     */
    if (eventName === IOS_REFUND_QUERY_EVENT) {
      try {
        const answer = await dependencies.payments.answerIosRefundQuery(parseIosRefundQuery(rawBody));
        sendJson(response, 200, {
          result_code: answer.resultCode,
          result_info: answer.resultInfo,
          evidence: answer.evidence,
        });
      } catch {
        console.error(JSON.stringify({
          event: "virtual_payment_ios_refund_query_failed",
          requestId,
        }));
        sendJson(response, 200, {
          result_code: 0,
          result_info: "处理异常，不主张拒绝退款",
          evidence: "服务端未能完成举证",
        });
      }
      return true;
    }

    const handler = eventName === REFUND_EVENT
      ? async () => {
        await dependencies.payments.handleRefund(parseRefundNotification(rawBody));
      }
      : eventName === DELIVERY_EVENT
        ? async () => {
          // 已按事件名确认过是发货推送，这里的 null 分支只可能是解析层的防御性返回
          const delivery = parseDeliveryNotification(rawBody);
          if (delivery) await dependencies.payments.handleDelivery(delivery);
        }
        : null;

    /**
     * 其余 xpay_* 事件（退款/投诉/风控/代币支付）一律回成功让平台停止重试，
     * 但**必须留下事件名**。此前这里是静默吞掉的：商户被管控、用户发起投诉
     * 这种事发生时我们连一行日志都没有。
     */
    if (handler === null) {
      console.warn(JSON.stringify({
        event: "virtual_payment_event_ignored",
        requestId,
        eventName,
      }));
      sendRaw(
        response,
        200,
        "application/xml",
        "<xml><ErrCode>0</ErrCode><ErrMsg><![CDATA[success]]></ErrMsg></xml>",
      );
      return true;
    }

    try {
      await handler();
      sendRaw(
        response,
        200,
        "application/xml",
        "<xml><ErrCode>0</ErrCode><ErrMsg><![CDATA[success]]></ErrMsg></xml>",
      );
    } catch (error: unknown) {
      if (error instanceof AppError) {
        console.warn(JSON.stringify({
          event: "virtual_payment_callback_rejected",
          requestId,
          eventName,
          errorCode: error.code,
        }));
      } else {
        console.error(JSON.stringify({
          event: "virtual_payment_callback_failed",
          requestId,
          eventName,
        }));
      }
      // 必须返回 200 + ErrCode≠0：平台只在 HTTP 层成功时才读 ErrCode 决定是否重试，
      // 直接回 4xx/5xx 会被当作网络失败，导致同样的错误被重试 15 次。
      sendRaw(
        response,
        200,
        "application/xml",
        "<xml><ErrCode>1</ErrCode><ErrMsg><![CDATA[处理失败]]></ErrMsg></xml>",
      );
    }
    return true;
  }

  return false;
}
