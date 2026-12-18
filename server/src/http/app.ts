import type { IncomingMessage, ServerResponse } from "node:http";
import { serveDomainVerificationFile } from "./domain-verification";
import { serveShareCover } from "./share-covers";
import { TEXT_IMAGE_SIZES } from '../modules/ai/text-image-options';
import { getLegalDocument } from "../modules/legal/legal-document-service";
import { handleVirtualPayNotifyRoute } from "./virtual-pay-notify-route";
import { validatePersistedPattern } from "../modules/works/pattern";
import { aiPublicFailure, aiPublicHttpStatus } from "../modules/ai/error-contract";
import { AppError, invalidArgument, unauthorized } from "../shared/app-error";
import { parseBearerToken } from "../modules/auth/authenticator";
import { readJsonObject, readRawJsonObject, readSingleUploadedFile } from "./request-body";
import {
  idempotencyKey,
  validateContentSecurityTextBody,
  validateCreateAiGenerationBody,
  validateCreateTextImageGenerationBody,
  validateCreateTextImageWorkBody,
  validateCreatePaymentBody,
  validateCreateShareLinkBody,
  validateDownloadBody,
  validateFavoriteBody,
  validateLoginBody,
  validateNicknameBody,
  validatePrivacyPatch,
  validateQueryShareLinkBody,
  validateWorkBody,
  validateWorkUpdateBody,
} from "./request-validation";
import {
  uploadCurrentUserAvatar,
  aiGenerationId,
  textImageGenerationId,
  textImageWorkId,
  textImageWorkListOptions,
  textImageGenerationConsumeId,
  downloadListOptions,
  errorPayload,
  favoriteListOptions,
  favoriteWorkId,
  hasRequestBody,
  listOptions,
  orderListOptions,
  paymentOrderAction,
  positiveQueryInteger,
  requestId,
  requireContentSecurity,
  requireWeChatUrlLinks,
  sendImage,
  sendJson,
  sendNoContent,
  sendText,
  wechatPaymentHeaders,
  workId,
} from "./app-helpers";
import type { HttpApplication, HttpApplicationDependencies } from "./app-helpers";
export type { HttpApplication, HttpApplicationDependencies } from "./app-helpers";

const SERVICE_NAME = "pindou-studio-server";

export function createHttpApplication(dependencies: HttpApplicationDependencies): HttpApplication {
  return (request, response) => {
    const id = requestId();
    response.setHeader("x-request-id", id);

    void (async () => {
      const url = new URL(request.url ?? "/", "http://localhost");
      if (serveDomainVerificationFile(request, response, url)) return;

      if (request.method === "GET" && url.pathname === "/health") {
        try {
          const databaseHealth = await dependencies.database.check();
          sendJson(response, 200, {
            status: "ok",
            service: SERVICE_NAME,
            timestamp: new Date().toISOString(),
            database: databaseHealth,
            capabilities: dependencies.capabilities ?? {
              wechatPay: false,
              aiGeneration: false,
              persistentStorage: false,
              httpsPublicUrls: false,
              monitoringAlerts: false,
            },
          });
        } catch {
          sendJson(response, 503, {
            status: "degraded",
            service: SERVICE_NAME,
            timestamp: new Date().toISOString(),
            database: { status: "down" },
          });
        }
        return;
      }

      if (request.method === "GET" && url.pathname.startsWith("/api/media/avatars/")) {
        if (url.searchParams.size > 0) throw invalidArgument("头像地址不接受查询参数");
        const avatar = await dependencies.avatars.read(url.pathname);
        if (avatar) {
          sendImage(response, avatar);
          return;
        }
      }

      if (request.method === "GET" && url.pathname.startsWith("/api/media/covers/")) {
        if (url.searchParams.size > 0) throw invalidArgument("封面地址不接受查询参数");
        const cover = await dependencies.covers.read(url.pathname);
        if (cover) {
          sendImage(response, cover);
          return;
        }
      }

      if (serveShareCover(request, response, url)) return;

      if (request.method === "POST" && url.pathname === "/api/auth/login") {
        const body = await readJsonObject(request);
        const login = validateLoginBody(body);
        const result = await dependencies.auth.login(login.code, login.provider, login.linkCode);
        sendJson(response, 200, result);
        return;
      }

      if (request.method === "POST" && url.pathname === "/api/auth/qq/link") {
        if (url.searchParams.size > 0) throw invalidArgument("QQ 绑定接口不接受查询参数");
        if (hasRequestBody(request)) throw invalidArgument("QQ 绑定码申请接口不接受请求体");
        const currentUser = await dependencies.authenticator.authenticate(request.headers.authorization);
        if (currentUser.provider !== "wechat") {
          throw new AppError(403, "WECHAT_SESSION_REQUIRED", "请使用微信账号登录后生成 QQ 绑定码");
        }
        sendJson(response, 200, await dependencies.auth.createQqLinkCode(currentUser.id));
        return;
      }

      if (request.method === "DELETE" && url.pathname === "/api/auth/session") {
        if (url.searchParams.size > 0) throw invalidArgument("登出接口不接受查询参数");
        if (hasRequestBody(request)) throw invalidArgument("登出接口不接受请求体");
        await dependencies.authenticator.authenticate(request.headers.authorization);
        const token = parseBearerToken(request.headers.authorization);
        if (!token) throw unauthorized();
        await dependencies.auth.revokeSession(token);
        sendNoContent(response);
        return;
      }

      if (request.method === "DELETE" && url.pathname === "/api/auth/sessions") {
        if (url.searchParams.size > 0) throw invalidArgument("登出接口不接受查询参数");
        if (hasRequestBody(request)) throw invalidArgument("登出接口不接受请求体");
        const currentUser = await dependencies.authenticator.authenticate(request.headers.authorization);
        await dependencies.auth.revokeUserSessions(currentUser.id);
        sendNoContent(response);
        return;
      }

      if (request.method === "GET" && url.pathname.startsWith("/api/media/ai/")) {
        if (url.searchParams.size > 0) throw invalidArgument("AI 文件地址不接受查询参数");
        const file = await dependencies.aiFiles.read(url.pathname);
        if (file) {
          sendImage(response, file, "private, no-store");
          return;
        }
      }

      if (request.method === "POST" && url.pathname === "/api/files/upload") {
        if (url.searchParams.size > 0) throw invalidArgument("文件上传接口不接受查询参数");
        const currentUser = await dependencies.authenticator.authenticate(request.headers.authorization);
        const upload = await readSingleUploadedFile(
          request,
          "file",
          Math.max(
            dependencies.coverMaximumBytes,
            dependencies.aiFileMaximumBytes ?? dependencies.coverMaximumBytes,
          ),
          ["type", "securityCheckId"],
          "图片文件",
        );
        const type = upload.fields.type;
        const securityCheckId = upload.fields.securityCheckId;
        const fieldCount = Object.keys(upload.fields).length;
        if (
          (type !== "cover" && type !== "ai_input")
          || (type === "cover" && fieldCount !== 1)
          || (type === "ai_input" && fieldCount !== (securityCheckId ? 2 : 1))
        ) {
          throw invalidArgument("文件上传的 type 只能是 cover 或 ai_input");
        }
        const maximumBytes = type === "cover"
          ? dependencies.coverMaximumBytes
          : dependencies.aiFileMaximumBytes;
        if (upload.buffer.length > maximumBytes) {
          throw new AppError(413, "PAYLOAD_TOO_LARGE", "图片文件超过大小限制");
        }
        if (type === "ai_input") {
          dependencies.aiRateLimiter?.check(`${currentUser.id}:upload`);
          const contentSecurity = requireContentSecurity(dependencies);
          if (securityCheckId) {
            await contentSecurity.assertMediaCheck(currentUser.id, securityCheckId, upload.buffer);
          } else {
            await contentSecurity.checkMedia(currentUser.id, {
              buffer: upload.buffer,
              filename: upload.filename,
              contentType: upload.declaredContentType,
            });
          }
        }
        sendJson(response, 201, {
          file: await dependencies.files.upload(currentUser.id, {
            type,
            buffer: upload.buffer,
            filename: upload.filename,
            declaredContentType: upload.declaredContentType,
          }),
        });
        return;
      }

      const legalDocumentMatch = url.pathname.match(/^\/api\/legal-documents\/([^/]+)$/u);
      if (legalDocumentMatch && request.method === "GET") {
        if (url.searchParams.size > 0) throw invalidArgument("法律文档接口不接受查询参数");
        const key = legalDocumentMatch[1];
        if (!key) throw invalidArgument("法律文档 key 无效");
        sendJson(response, 200, { document: getLegalDocument(key) });
        return;
      }

      if (url.pathname.startsWith("/api/content-security/media/")) {
        if (request.method !== "GET" || url.searchParams.size > 0 || !dependencies.contentSecurity) {
          throw invalidArgument("内容安全媒体地址无效");
        }
        const media = await dependencies.contentSecurity.readMedia(url.pathname);
        if (media) {
          sendImage(response, media, "private, no-store");
          return;
        }
      }

      if (request.method === "GET" && url.pathname === "/api/wechat/content-security/callback") {
        if (!dependencies.contentSecurity?.verifyCallback(
          url.searchParams.get("signature") ?? undefined,
          url.searchParams.get("timestamp") ?? undefined,
          url.searchParams.get("nonce") ?? undefined,
        )) {
          throw new AppError(403, "INVALID_CALLBACK_SIGNATURE", "微信回调校验失败");
        }
        sendText(response, url.searchParams.get("echostr") ?? "success");
        return;
      }

      if (request.method === "POST" && url.pathname === "/api/wechat/content-security/callback") {
        if (!dependencies.contentSecurity?.verifyCallback(
          url.searchParams.get("signature") ?? undefined,
          url.searchParams.get("timestamp") ?? undefined,
          url.searchParams.get("nonce") ?? undefined,
        )) {
          throw new AppError(403, "INVALID_CALLBACK_SIGNATURE", "微信回调校验失败");
        }
        await dependencies.contentSecurity.handleCallback(await readJsonObject(request));
        sendText(response, "success");
        return;
      }

      if (request.method === "POST" && url.pathname === "/api/content-security/text") {
        if (url.searchParams.size > 0) throw new AppError(503, "CONTENT_SECURITY_NOT_CONFIGURED", "内容安全服务尚未配置");
        const contentSecurity = requireContentSecurity(dependencies);
        const currentUser = await dependencies.authenticator.authenticate(request.headers.authorization);
        const trace = await contentSecurity.checkText(
          currentUser.id,
          validateContentSecurityTextBody(await readJsonObject(request)),
        );
        sendJson(response, 200, trace);
        return;
      }

      if (request.method === "POST" && url.pathname === "/api/content-security/media") {
        if (!dependencies.contentSecurity || url.searchParams.size > 0) {
          throw new AppError(503, "CONTENT_SECURITY_NOT_CONFIGURED", "内容安全服务尚未配置");
        }
        const currentUser = await dependencies.authenticator.authenticate(request.headers.authorization);
        const upload = await readSingleUploadedFile(
          request,
          "file",
          dependencies.contentSecurityMediaMaximumBytes ?? 10 * 1_024 * 1_024,
          [],
          "待审核图片",
        );
        sendJson(response, 201, {
          check: await dependencies.contentSecurity.checkMedia(currentUser.id, {
            buffer: upload.buffer,
            filename: upload.filename,
            contentType: upload.declaredContentType,
          }),
        });
        return;
      }

      if (request.method === "POST" && url.pathname === "/api/works") {
        if (url.searchParams.size > 0) throw invalidArgument("作品保存接口不接受查询参数");
        const currentUser = await dependencies.authenticator.authenticate(request.headers.authorization);
        const validated = validateWorkBody(await readJsonObject(request, 2 * 1024 * 1024));
        await requireContentSecurity(dependencies).checkText(currentUser.id, validated.title);
        if (validated.sourcePrompt) await requireContentSecurity(dependencies).checkText(currentUser.id, validated.sourcePrompt);
        sendJson(response, 201, await dependencies.works.create({
          userId: currentUser.id,
          idempotencyKey: idempotencyKey(request),
          title: validated.title,
          coverFileId: validated.coverFileId,
          status: validated.status,
          creationSource: validated.creationSource,
          sourcePrompt: validated.sourcePrompt,
          validatedPattern: validatePersistedPattern(validated.pattern),
        }));
        return;
      }

      if (request.method === "POST" && url.pathname === "/api/works/text-images") {
        if (url.searchParams.size > 0) throw invalidArgument("文生图作品保存接口不接受查询参数");
        if (!dependencies.textImageWorks) throw new AppError(503, "AI_SERVICE_UNAVAILABLE", "文生图作品服务暂未开放");
        const currentUser = await dependencies.authenticator.authenticate(request.headers.authorization);
        const body = validateCreateTextImageWorkBody(await readJsonObject(request));
        sendJson(response, 201, await dependencies.textImageWorks.create(currentUser.id, body.sourceJobId));
        return;
      }

      if (request.method === "GET" && url.pathname === "/api/works/text-images") {
        if (!dependencies.textImageWorks) throw new AppError(503, "AI_SERVICE_UNAVAILABLE", "文生图作品服务暂未开放");
        const currentUser = await dependencies.authenticator.authenticate(request.headers.authorization);
        sendJson(response, 200, await dependencies.textImageWorks.list(textImageWorkListOptions(url, currentUser.id)));
        return;
      }

      const requestedTextImageWorkId = textImageWorkId(url.pathname);
      if (requestedTextImageWorkId && (request.method === "GET" || request.method === "DELETE")) {
        if (url.searchParams.size > 0) throw invalidArgument("文生图作品操作接口不接受查询参数");
        if (!dependencies.textImageWorks) throw new AppError(503, "AI_SERVICE_UNAVAILABLE", "文生图作品服务暂未开放");
        const currentUser = await dependencies.authenticator.authenticate(request.headers.authorization);
        if (request.method === "GET") {
          sendJson(response, 200, await dependencies.textImageWorks.get(currentUser.id, requestedTextImageWorkId));
        } else {
          await dependencies.textImageWorks.delete(currentUser.id, requestedTextImageWorkId);
          sendNoContent(response);
        }
        return;
      }

      if (request.method === "GET" && url.pathname === "/api/works") {
        const currentUser = await dependencies.authenticator.authenticate(request.headers.authorization);
        sendJson(response, 200, await dependencies.works.list(listOptions(url, currentUser.id)));
        return;
      }

      if (request.method === "POST" && url.pathname === "/api/share-links") {
        if (url.searchParams.size > 0) throw invalidArgument("分享链接接口不接受查询参数");
        const page = validateCreateShareLinkBody(await readJsonObject(request));
        sendJson(response, 201, await requireWeChatUrlLinks(dependencies).generate(page));
        return;
      }

      if (request.method === "POST" && url.pathname === "/api/share-links/query") {
        if (url.searchParams.size > 0) throw invalidArgument("分享链接查询接口不接受查询参数");
        const urlLink = validateQueryShareLinkBody(await readJsonObject(request));
        sendJson(response, 200, await requireWeChatUrlLinks(dependencies).query(urlLink));
        return;
      }

      if (request.method === "GET" && url.pathname === "/api/favorites") {
        const currentUser = await dependencies.authenticator.authenticate(request.headers.authorization);
        sendJson(response, 200, await dependencies.works.listFavorites(favoriteListOptions(url, currentUser.id)));
        return;
      }

      if (request.method === "GET" && url.pathname === "/api/quota/me") {
        if (url.searchParams.size > 0) throw invalidArgument("额度接口不接受查询参数");
        const currentUser = await dependencies.authenticator.authenticate(request.headers.authorization);
        sendJson(response, 200, await dependencies.quotaDownloads.getQuota(currentUser.id));
        return;
      }

      if (request.method === "GET" && url.pathname === "/api/downloads") {
        const currentUser = await dependencies.authenticator.authenticate(request.headers.authorization);
        sendJson(response, 200, await dependencies.quotaDownloads.listDownloads(downloadListOptions(url, currentUser.id)));
        return;
      }

      if (request.method === "POST" && url.pathname === "/api/downloads") {
        if (url.searchParams.size > 0) throw invalidArgument("下载记录接口不接受查询参数");
        const currentUser = await dependencies.authenticator.authenticate(request.headers.authorization);
        const body = validateDownloadBody(await readJsonObject(request));
        sendJson(response, 201, await dependencies.quotaDownloads.createDownload({
          userId: currentUser.id,
          idempotencyKey: idempotencyKey(request),
          workId: body.workId,
          fileType: body.fileType,
        }));
        return;
      }

      if (request.method === "POST" && url.pathname === "/api/ai/generations") {
        if (url.searchParams.size > 0) throw invalidArgument("AI 生成接口不接受查询参数");
        const currentUser = await dependencies.authenticator.authenticate(request.headers.authorization);
        const body = validateCreateAiGenerationBody(await readJsonObject(request));
        dependencies.aiRateLimiter?.check(`${currentUser.id}:generation`);
        sendJson(response, 201, await dependencies.aiGenerations.create({
          userId: currentUser.id,
          requestId: id,
          idempotencyKey: idempotencyKey(request),
          ...body,
        }));
        return;
      }

      if (request.method === 'GET' && url.pathname === '/api/ai/text-generation-options') {
        if (url.searchParams.size > 0) throw invalidArgument('尺寸配置不接受查询参数');
        sendJson(response, 200, { sizes: TEXT_IMAGE_SIZES, defaultSize: '1024x1024', cost: 1 });
        return;
      }

      if (request.method === 'GET' && url.pathname === '/api/ai/text-inspirations') {
        if (url.searchParams.size > 0) throw invalidArgument('灵感接口不接受查询参数');
        if (!dependencies.textGenerations) throw new AppError(503, 'AI_SERVICE_UNAVAILABLE', 'AI 灵感暂未开放');
        const currentUser = await dependencies.authenticator.authenticate(request.headers.authorization);
        dependencies.aiRateLimiter?.check(`${currentUser.id}:text-inspiration`);
        const items = await dependencies.textGenerations.inspirations();
        for (const item of items) await requireContentSecurity(dependencies).checkText(currentUser.id, `${item.title} ${item.prompt}`);
        sendJson(response, 200, { items });
        return;
      }

      if (request.method === "POST" && url.pathname === "/api/ai/text-generations") {
        if (url.searchParams.size > 0) throw invalidArgument("文生图接口不接受查询参数");
        if (!dependencies.textGenerations) throw new AppError(503, "AI_SERVICE_UNAVAILABLE", "文生图服务暂未开放");
        const currentUser = await dependencies.authenticator.authenticate(request.headers.authorization);
        const body = validateCreateTextImageGenerationBody(await readJsonObject(request));
        dependencies.aiRateLimiter?.check(`${currentUser.id}:text-generation`);
        await requireContentSecurity(dependencies).checkText(currentUser.id, body.prompt);
        sendJson(response, 201, await dependencies.textGenerations.create({
          userId: currentUser.id,
          idempotencyKey: idempotencyKey(request),
          prompt: body.prompt,
          size: body.size,
        }));
        return;
      }

      if (request.method === "GET" && url.pathname === "/api/ai/text-generations") {
        if (url.searchParams.size !== 1 || url.searchParams.getAll("active").length !== 1 || url.searchParams.get("active") !== "true") {
          throw invalidArgument("文生图任务列表只支持 active=true");
        }
        if (!dependencies.textGenerations) throw new AppError(503, "AI_SERVICE_UNAVAILABLE", "文生图服务暂未开放");
        const currentUser = await dependencies.authenticator.authenticate(request.headers.authorization);
        sendJson(response, 200, { items: await dependencies.textGenerations.listRecoverable(currentUser.id) });
        return;
      }

      const textGenerationConsumeId = textImageGenerationConsumeId(url.pathname);
      if (request.method === "POST" && textGenerationConsumeId) {
        if (url.searchParams.size > 0) throw invalidArgument("文生图任务操作不接受查询参数");
        if (!dependencies.textGenerations) throw new AppError(503, "AI_SERVICE_UNAVAILABLE", "文生图服务暂未开放");
        const currentUser = await dependencies.authenticator.authenticate(request.headers.authorization);
        await dependencies.textGenerations.consume(currentUser.id, textGenerationConsumeId);
        sendNoContent(response);
        return;
      }

      const requestedTextGenerationId = textImageGenerationId(url.pathname);
      if (request.method === "DELETE" && requestedTextGenerationId) {
        if (url.searchParams.size > 0) throw invalidArgument("文生图任务接口不接受查询参数");
        if (!dependencies.textGenerations) throw new AppError(503, "AI_SERVICE_UNAVAILABLE", "文生图服务暂未开放");
        const currentUser = await dependencies.authenticator.authenticate(request.headers.authorization);
        await dependencies.textGenerations.deleteFailed(currentUser.id, requestedTextGenerationId);
        sendNoContent(response);
        return;
      }
      if (request.method === "GET" && requestedTextGenerationId) {
        if (url.searchParams.size > 0) throw invalidArgument("文生图任务接口不接受查询参数");
        if (!dependencies.textGenerations) throw new AppError(503, "AI_SERVICE_UNAVAILABLE", "文生图服务暂未开放");
        const currentUser = await dependencies.authenticator.authenticate(request.headers.authorization);
        sendJson(response, 200, await dependencies.textGenerations.get(currentUser.id, requestedTextGenerationId));
        return;
      }

      const requestedAiGenerationId = aiGenerationId(url.pathname);
      if (requestedAiGenerationId && request.method === "GET") {
        if (url.searchParams.size > 0) throw invalidArgument("AI 生成任务接口不接受查询参数");
        const currentUser = await dependencies.authenticator.authenticate(request.headers.authorization);
        sendJson(response, 200, await dependencies.aiGenerations.get(currentUser.id, requestedAiGenerationId));
        return;
      }

      if (request.method === "GET" && url.pathname === "/api/packages") {
        if (url.searchParams.size > 0) throw invalidArgument("套餐接口不接受查询参数");
        sendJson(response, 200, await dependencies.payments.listPackages());
        return;
      }

      if (request.method === "GET" && url.pathname === "/api/orders") {
        const currentUser = await dependencies.authenticator.authenticate(request.headers.authorization);
        sendJson(response, 200, await dependencies.payments.listOrders(orderListOptions(url, currentUser.id)));
        return;
      }

      if (request.method === "POST" && url.pathname === "/api/payments/create") {
        if (url.searchParams.size > 0) throw invalidArgument("支付创建接口不接受查询参数");
        const currentUser = await dependencies.authenticator.authenticate(request.headers.authorization);
        assertWechatPaymentSession(currentUser.provider);
        const packageId = validateCreatePaymentBody(await readJsonObject(request));
        sendJson(response, 201, await dependencies.payments.createPayment({
          userId: currentUser.id,
          packageId,
          idempotencyKey: idempotencyKey(request),
        }));
        return;
      }

      // 订单页的两个支付订单操作：继续支付（复用原订单重新拉起）与主动取消。
      // 都要求登录；orderId 在服务端做归属校验，路径里带什么都拿不到别人的订单。
      const paymentOrderActionRoute = paymentOrderAction(url.pathname);
      if (request.method === "POST" && paymentOrderActionRoute) {
        if (url.searchParams.size > 0) throw invalidArgument("支付订单操作接口不接受查询参数");
        const currentUser = await dependencies.authenticator.authenticate(request.headers.authorization);
        assertWechatPaymentSession(currentUser.provider);
        if (paymentOrderActionRoute.action === "continue") {
          sendJson(response, 200, await dependencies.payments.continuePayment({
            userId: currentUser.id,
            orderId: paymentOrderActionRoute.orderId,
          }));
        } else {
          sendJson(response, 200, await dependencies.payments.cancelOrder({
            userId: currentUser.id,
            orderId: paymentOrderActionRoute.orderId,
          }));
        }
        return;
      }

      // 虚拟支付推送与旧 notify 是两套独立协议（XML ErrCode / iOS 退款 JSON），
      // 在原支付路由链位置处理，保持顺序不变。
      if (await handleVirtualPayNotifyRoute(request, response, url, dependencies, id)) return;

      if (request.method === "POST" && url.pathname === "/api/payments/notify") {
        if (url.searchParams.size > 0) throw invalidArgument("微信支付回调接口不接受查询参数");
        try {
          const notification = await readRawJsonObject(request);
          await dependencies.payments.handleNotification({
            rawBody: notification.rawBody,
            headers: wechatPaymentHeaders(request),
          });
          sendJson(response, 200, { code: "SUCCESS", message: "成功" });
        } catch (error: unknown) {
          if (error instanceof AppError) {
            console.warn(JSON.stringify({
              event: "wechat_payment_notification_rejected",
              requestId: id,
              errorCode: error.code,
            }));
            sendJson(response, error.statusCode, { code: "FAIL", message: error.message });
          } else {
            console.error(JSON.stringify({ event: "wechat_payment_notification_failed", requestId: id }));
            sendJson(response, 500, { code: "FAIL", message: "服务内部错误" });
          }
        }
        return;
      }

      const requestedFavoriteWorkId = favoriteWorkId(url.pathname);
      if (requestedFavoriteWorkId && request.method === "PATCH") {
        if (url.searchParams.size > 0) throw invalidArgument("收藏操作接口不接受查询参数");
        const currentUser = await dependencies.authenticator.authenticate(request.headers.authorization);
        const favorite = validateFavoriteBody(await readJsonObject(request));
        sendJson(response, 200, await dependencies.works.setFavorite(currentUser.id, requestedFavoriteWorkId, favorite));
        return;
      }

      const requestedWorkId = workId(url.pathname);
      if (requestedWorkId && (request.method === "GET" || request.method === "DELETE" || request.method === "PATCH" || request.method === "PUT")) {
        if (url.searchParams.size > 0) throw invalidArgument("作品详情接口不接受查询参数");
        const currentUser = await dependencies.authenticator.authenticate(request.headers.authorization);
        if (request.method === "GET") {
          sendJson(response, 200, await dependencies.works.get(currentUser.id, requestedWorkId));
        } else if (request.method === "DELETE") {
          await dependencies.works.delete(currentUser.id, requestedWorkId);
          sendNoContent(response);
        } else {
          const update = validateWorkUpdateBody(await readJsonObject(request, 2 * 1024 * 1024));
          if (update.title !== undefined) {
            await requireContentSecurity(dependencies).checkText(currentUser.id, update.title);
          }
          if (update.sourcePrompt) await requireContentSecurity(dependencies).checkText(currentUser.id, update.sourcePrompt);
          sendJson(response, 200, await dependencies.works.update({
            userId: currentUser.id,
            workId: requestedWorkId,
            ...update,
          }));
        }
        return;
      }

      if (request.method === "GET" && url.pathname === "/api/users/me") {
        if (url.searchParams.size > 0) throw invalidArgument("当前用户接口不接受查询参数");
        const currentUser = await dependencies.authenticator.authenticate(
          request.headers.authorization,
        );
        sendJson(response, 200, await dependencies.users.getCurrentUser(currentUser.id));
        return;
      }

      if (request.method === "GET" && url.pathname === "/api/users/me/privacy") {
        if (url.searchParams.size > 0) throw invalidArgument("隐私偏好接口不接受查询参数");
        const currentUser = await dependencies.authenticator.authenticate(
          request.headers.authorization,
        );
        sendJson(response, 200, { privacy: await dependencies.users.getPrivacyPreferences(currentUser.id) });
        return;
      }

      if (request.method === "PATCH" && url.pathname === "/api/users/me/privacy") {
        if (url.searchParams.size > 0) throw invalidArgument("隐私偏好接口不接受查询参数");
        const currentUser = await dependencies.authenticator.authenticate(
          request.headers.authorization,
        );
        const privacy = await dependencies.users.updatePrivacyPreferences(
          currentUser.id,
          validatePrivacyPatch(await readJsonObject(request)),
        );
        sendJson(response, 200, { privacy });
        return;
      }

      if (request.method === "DELETE" && url.pathname === "/api/users/me") {
        if (url.searchParams.size > 0) throw invalidArgument("账号注销接口不接受查询参数");
        const currentUser = await dependencies.authenticator.authenticate(
          request.headers.authorization,
        );
        await dependencies.users.deleteAccount(currentUser.id);
        sendNoContent(response);
        return;
      }


      if ((request.method === "PATCH" || request.method === "PUT") && url.pathname === "/api/users/me") {
        if (url.searchParams.size > 0) throw invalidArgument("当前用户接口不接受查询参数");
        const currentUser = await dependencies.authenticator.authenticate(
          request.headers.authorization,
        );
        const nickname = validateNicknameBody(await readJsonObject(request));
        sendJson(response, 200, { user: await dependencies.users.updateNickname(currentUser.id, nickname) });
        return;
      }

      if (request.method === "POST" && url.pathname === "/api/users/me/avatar") {
        await uploadCurrentUserAvatar(request, response, url, dependencies);
        return;
      }

      sendJson(response, 404, errorPayload("NOT_FOUND", "接口不存在", id));
    })().catch((error: unknown) => {
      if (!response.headersSent) {
        if (error instanceof AppError) {
          const failure = aiPublicFailure(error.code);
          sendJson(
            response,
            failure ? aiPublicHttpStatus(error.code, error.statusCode) : error.statusCode,
            errorPayload(
              failure?.code ?? error.code,
              failure?.message ?? error.message,
              id,
              publicErrorDetails(error),
              failure,
            ),
          );
        } else {
          console.error(JSON.stringify({
            event: "request_failed",
            requestId: id,
            method: request.method,
            pathname: new URL(request.url ?? "/", "http://localhost").pathname,
          }));
          sendJson(response, 500, errorPayload("INTERNAL_ERROR", "服务内部错误", id));
        }
      } else {
        response.destroy();
      }
    });
  };
}

function assertWechatPaymentSession(provider: "wechat" | "qq"): void {
  if (provider === "qq") {
    throw new AppError(403, "QQ_PAYMENT_UNAVAILABLE", "QQ 端暂不支持支付操作");
  }
}

function publicErrorDetails(error: AppError): Readonly<Record<string, unknown>> {
  if (error.code === "ORDER_ALREADY_PAID") {
    const orderId = error.details.orderId;
    return typeof orderId === "string" && /^order_[A-Za-z0-9_-]{1,26}$/.test(orderId)
      ? { orderId }
      : {};
  }
  if (error.code !== "RATE_LIMITED") return {};
  const retryAfterSeconds = error.details.retryAfterSeconds;
  return typeof retryAfterSeconds === "number" && Number.isSafeInteger(retryAfterSeconds)
    ? { retryAfterSeconds }
    : {};
}
