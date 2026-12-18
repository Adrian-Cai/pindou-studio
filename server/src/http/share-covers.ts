import { readFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { resolve } from "node:path";
import { invalidArgument } from "../shared/app-error";
import { sendImage } from "./app-helpers";

const SHARE_COVER_ROUTE_PREFIX = "/api/media/share/";
const SHARE_COVER_FILES = [
  "share-home.jpg",
  "share-create.jpg",
  "share-projects.jpg",
  "share-profile.jpg",
  "share-result.jpg",
] as const;

const SHARE_COVERS: ReadonlyMap<string, Buffer> = new Map(
  SHARE_COVER_FILES.map((fileName) => [
    fileName,
    readFileSync(resolve(__dirname, "../../assets/share", fileName)),
  ]),
);

/**
 * 提供小程序各页面分享卡片所需的静态 JPEG 封面。
 *
 * 仅允许命中白名单的 5 张封面文件且不接受查询参数，避免任意文件读取或缓存键污染。
 */
export function serveShareCover(
  request: IncomingMessage,
  response: ServerResponse,
  url: URL,
): boolean {
  if (request.method !== "GET" || !url.pathname.startsWith(SHARE_COVER_ROUTE_PREFIX)) {
    return false;
  }
  if (url.searchParams.size > 0) {
    throw invalidArgument("分享封面地址不接受查询参数");
  }

  const fileName = url.pathname.slice(SHARE_COVER_ROUTE_PREFIX.length);
  const buffer = SHARE_COVERS.get(fileName);
  if (!buffer) return false;

  sendImage(response, { buffer, contentType: "image/jpeg" }, "public, max-age=86400");
  return true;
}
