const {
  assert,
  test,
  PostgresPaymentService,
  NOW,
  SECRET,
  fakeVirtualGateway,
  fakeLegacyGateway,
  deliveryPool,
  deliveryInput,
} = require("./payment-test-helpers.js");

/**
 * 「放款强制验真」的协议守卫。
 *
 * 断言刻意用「某查询根本没执行 / 执行了几次」这种计数形式，而不是只检查最终有没有放款：
 * 把 handleDelivery 里的 queryOrder 换成硬编码的 PAID，放款结果依然正常，
 * 只有 queryCount 才能把这种「看起来全绿、实际上跳过了验真」的变异体杀掉。
 */

const PAID_QUERY = {
  paid: true,
  state: "PAID",
  mchOrderNo: "mch_order_1",
  transactionId: "transaction_1",
  paidTimeSeconds: Math.floor(NOW.getTime() / 1_000),
  actualPriceFen: 990,
};

test("handleDelivery 必须在写入额度流水前向微信查单一次", async () => {
  const pool = deliveryPool();
  let queryCount = 0;
  const gateway = fakeVirtualGateway({
    async queryOrder() {
      queryCount += 1;
      return PAID_QUERY;
    },
  });
  const service = new PostgresPaymentService(pool, gateway, fakeLegacyGateway(), SECRET, () => NOW);

  const outcome = await service.handleDelivery(deliveryInput());

  assert.equal(outcome.duplicate, false);
  assert.equal(queryCount, 1);
  assert.equal(pool.inserts.length, 1);
});

test("渠道查单抛错时不发放额度，也不修改订单状态", async () => {
  const pool = deliveryPool();
  let queryCount = 0;
  const gateway = fakeVirtualGateway({
    async queryOrder() {
      queryCount += 1;
      throw new Error("provider unavailable");
    },
  });
  const service = new PostgresPaymentService(pool, gateway, fakeLegacyGateway(), SECRET, () => NOW);

  await assert.rejects(() => service.handleDelivery(deliveryInput()), /provider unavailable/);
  assert.equal(queryCount, 1);
  assert.equal(pool.inserts.length, 0);
  assert.equal(pool.calls.some((call) => call.sql.includes("UPDATE pindou_orders")), false);
});

test("旧 APIv3 通道用平台证书验签结果放款，不需要再查虚拟支付", async () => {
  const pool = deliveryPool();
  let queryCount = 0;
  const gateway = fakeVirtualGateway({
    async queryOrder() {
      queryCount += 1;
      throw new Error("legacy channel must not query xpay");
    },
  });
  const service = new PostgresPaymentService(pool, gateway, fakeLegacyGateway(), SECRET, () => NOW);

  // fakeLegacyGateway 的 verifyNotification 代表「已通过 RSA 验签 + AES-GCM 解密」的可信事实。
  const result = await service.handleNotification({ rawBody: "{}", headers: {} });

  assert.equal(result.duplicate, false);
  assert.equal(queryCount, 0);
  assert.equal(pool.inserts.length, 1);
});
