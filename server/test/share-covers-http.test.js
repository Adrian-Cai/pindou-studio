const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const test = require("node:test");
const { resolve } = require("node:path");
const { AppError } = require("../dist/shared/app-error.js");
const { serveShareCover } = require("../dist/http/share-covers.js");

const shareCoverFiles = [
  "share-home.jpg",
  "share-create.jpg",
  "share-projects.jpg",
  "share-profile.jpg",
  "share-result.jpg",
];

function createResponse() {
  const headers = new Map();
  return {
    statusCode: 0,
    body: undefined,
    headers,
    setHeader(name, value) { headers.set(name, value); },
    end(body) { this.body = body; },
  };
}

test("whitelisted share covers are served with JPEG headers and exact bytes", () => {
  for (const fileName of shareCoverFiles) {
    const expected = readFileSync(resolve(__dirname, "../assets/share", fileName));
    const response = createResponse();
    const url = new URL(`/api/media/share/${fileName}`, "https://api.pindou.wiac.xyz");

    assert.equal(serveShareCover({ method: "GET" }, response, url), true, fileName);
    assert.equal(response.statusCode, 200, fileName);
    assert.equal(response.headers.get("content-type"), "image/jpeg", fileName);
    assert.equal(response.headers.get("x-content-type-options"), "nosniff", fileName);
    assert.equal(response.headers.get("cache-control"), "public, max-age=86400", fileName);
    assert.deepEqual(response.body, expected, fileName);
  }
});

test("unknown files, path traversal, and non-GET requests return false", () => {
  const rejectedRequests = [
    { method: "GET", path: "/api/media/share/unknown.jpg" },
    { method: "GET", path: "/api/media/share/../package.json" },
    { method: "GET", path: "/api/media/share/sub/share-home.jpg" },
    { method: "POST", path: "/api/media/share/share-home.jpg" },
  ];

  for (const { method, path } of rejectedRequests) {
    const response = createResponse();
    const url = new URL(path, "https://api.pindou.wiac.xyz");
    assert.equal(serveShareCover({ method }, response, url), false, `${method} ${path}`);
  }
});

test("query parameters on share cover URLs throw AppError 400 INVALID_ARGUMENT", () => {
  const response = createResponse();
  const url = new URL("/api/media/share/share-home.jpg?v=1", "https://api.pindou.wiac.xyz");

  assert.throws(
    () => serveShareCover({ method: "GET" }, response, url),
    (error) => error instanceof AppError && error.statusCode === 400 && error.code === "INVALID_ARGUMENT",
  );
});
