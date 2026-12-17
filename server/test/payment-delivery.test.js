const {
  assert,
  test,
  PostgresPaymentService,
  NOW,
  SECRET,
  OPENID,
  fakeVirtualGateway,
  fakeLegacyGateway,
  deliveryPool,
  deliveryInput,
  captureConsole
} = require("./payment-test-helpers.js");

test("delivery grants quota once and a duplicate notification does not grant twice", async () => {
  const pool = deliveryPool();
  const service = new PostgresPaymentService(pool, fakeVirtualGateway(), fakeLegacyGateway(), SECRET, () => NOW);

  const first = await service.handleDelivery(deliveryInput());
  assert.equal(first.duplicate, false);
  assert.equal(pool.updates.length, 1);
  assert.equal(pool.updates[0][0], "order_test");
  assert.equal(pool.inserts.length, 1);
  assert.equal(pool.inserts[0][3], 30);

  // 第二次：订单已是 paid，应当识别为重复且不再写入流水
  const second = await service.handleDelivery(deliveryInput());
  assert.equal(second.duplicate, true);
  assert.equal(pool.inserts.length, 1);
});

test("a late verified virtual payment can settle an order closed locally after expiry", async () => {
  const pool = deliveryPool({ status: "closed" });
  const gateway = fakeVirtualGateway({
    async queryOrder() {
      return {
        paid: true,
        state: "PAID",
        mchOrderNo: "mch_order_1",
        transactionId: "transaction_late",
        paidTimeSeconds: Math.floor(NOW.getTime() / 1000),
        actualPriceFen: 990,
      };
    },
  });
  const service = new PostgresPaymentService(pool, gateway, fakeLegacyGateway(), SECRET, () => NOW);

  const outcome = await service.handleDelivery(deliveryInput());

  assert.equal(outcome.duplicate, false);
  assert.equal(pool.orderRow.status, "paid");
  assert.equal(pool.inserts.length, 1);
});

test("delivery refuses to grant when the server-side query does not confirm payment", async () => {
  const pool = deliveryPool();
  const gateway = fakeVirtualGateway({
    async queryOrder() {
      return { paid: false, mchOrderNo: null, transactionId: null, paidTimeSeconds: null, actualPriceFen: null };
    },
  });
  const service = new PostgresPaymentService(pool, gateway, fakeLegacyGateway(), SECRET, () => NOW);

  // 返回 duplicate=true 而非抛错：让平台停止重试，避免同一笔未付款被重试 15 次
  assert.deepEqual(await service.handleDelivery(deliveryInput()), { duplicate: true });
  assert.equal(pool.inserts.length, 0);
});

test("delivery rejects a forged payer that does not own the order", async () => {
  const pool = deliveryPool();
  const service = new PostgresPaymentService(pool, fakeVirtualGateway(), fakeLegacyGateway(), SECRET, () => NOW);
  await assert.rejects(
    () => service.handleDelivery(deliveryInput({ openId: "attacker-openid" })),
    /付款人与订单归属不一致/,
  );
  assert.equal(pool.inserts.length, 0);
});

test("delivery rejects a mismatch between paid amount and order snapshot", async () => {
  const pool = deliveryPool();
  const gateway = fakeVirtualGateway({
    async queryOrder() {
      return {
        paid: true,
        mchOrderNo: "mch_order_1",
        transactionId: "transaction_1",
        paidTimeSeconds: Math.floor(NOW.getTime() / 1000),
        // 用户实际只付了 1 分却想领 990 分的套餐
        actualPriceFen: 1,
      };
    },
  });
  const service = new PostgresPaymentService(pool, gateway, fakeLegacyGateway(), SECRET, () => NOW);
  await assert.rejects(() => service.handleDelivery(deliveryInput()), /支付金额与订单不符/);
  assert.equal(pool.inserts.length, 0);
});

test("delivery without order identifier is rejected before any query", async () => {
  const pool = deliveryPool();
  let queried = false;
  const gateway = fakeVirtualGateway({
    async queryOrder() { queried = true; return { paid: true }; },
  });
  const service = new PostgresPaymentService(pool, gateway, fakeLegacyGateway(), SECRET, () => NOW);
  await assert.rejects(
    () => service.handleDelivery(deliveryInput({ outTradeNo: "  " })),
    /缺少 openid 或订单号/,
  );
  assert.equal(queried, false);
});

test("delivery locates the order by the merchant trade number, which is no longer the order id", async () => {
  const pool = deliveryPool();
  let queried = null;
  const gateway = fakeVirtualGateway({
    async queryOrder(input) {
      queried = input.outTradeNo;
      return {
        paid: true,
        mchOrderNo: "mch_order_1",
        transactionId: "transaction_1",
        paidTimeSeconds: Math.floor(NOW.getTime() / 1000),
        actualPriceFen: 990,
      };
    },
  });
  const service = new PostgresPaymentService(pool, gateway, fakeLegacyGateway(), SECRET, () => NOW);
  const result = await service.handleDelivery(deliveryInput({ outTradeNo: "vpay_existingtradeno00001" }));

  assert.equal(result.duplicate, false);
  // 查单必须带上商户单号：订单号在微信侧压根不存在
  assert.equal(queried, "vpay_existingtradeno00001");
  // 但发放必须落在订单号上
  assert.equal(pool.updates[0][0], "order_test");
  assert.equal(pool.inserts.length, 1);
});

test("delivery for an unknown merchant trade number is rejected without a grant", async () => {
  const pool = deliveryPool();
  const service = new PostgresPaymentService(pool, fakeVirtualGateway(), fakeLegacyGateway(), SECRET, () => NOW);
  await assert.rejects(
    () => service.handleDelivery(deliveryInput({ outTradeNo: "vpay_notissuedatall0001" })),
    /支付订单不存在/,
  );
  assert.equal(pool.inserts.length, 0);
  assert.equal(pool.calls.some((call) => call.sql.includes("UPDATE pindou_orders")), false);
});

test("legacy notification still settles in-flight orders from the previous channel", async () => {
  const pool = deliveryPool();
  const service = new PostgresPaymentService(pool, fakeVirtualGateway(), fakeLegacyGateway(), SECRET, () => NOW);
  const result = await service.handleNotification({ rawBody: "{}", headers: {} });
  assert.equal(result.duplicate, false);
  assert.equal(pool.inserts.length, 1);
});

test("an existing grant ledger row settles the order instead of rolling the whole transaction back", async () => {
  // 脏数据：订单还停在 pending，但 purchase_grant 流水已经存在（历史重复发放 / 人工修复）。
  const pool = deliveryPool({}, null, { existingGrants: ["order_test"] });
  const capture = captureConsole();
  try {
    const service = new PostgresPaymentService(pool, fakeVirtualGateway(), fakeLegacyGateway(), SECRET, () => NOW);
    const outcome = await service.handleDelivery(deliveryInput());
    assert.equal(outcome.duplicate, true);
    assert.equal(pool.inserts.length, 0);
    assert.equal(pool.conflicts, 1);
    // status='paid' 与 INSERT 在同一事务里：命中唯一索引时不能整体回滚，
    // 否则会留下「额度已发、订单还 pending」，下一轮补单还会再来一次。
    assert.equal(pool.orderRow.status, "paid");
    assert.equal(capture.warnings.filter((entry) => entry.event === "payment_grant_conflict").length, 1);
  } finally {
    capture.restore();
  }
});

test("delivery withholds the grant when the verified order has no paid amount", async () => {
  const pool = deliveryPool();
  const gateway = fakeVirtualGateway({
    async queryOrder() {
      return {
        paid: true,
        state: "PAID",
        mchOrderNo: "mch_order_1",
        transactionId: "transaction_1",
        paidTimeSeconds: Math.floor(NOW.getTime() / 1000),
        // 微信偶发不回 paid_fee / order_fee：不能按订单快照记账，也不能抛错让平台重试 15 次
        actualPriceFen: null,
      };
    },
  });
  const capture = captureConsole();
  try {
    const service = new PostgresPaymentService(pool, gateway, fakeLegacyGateway(), SECRET, () => NOW);
    assert.deepEqual(await service.handleDelivery(deliveryInput()), { duplicate: true });
    assert.equal(pool.inserts.length, 0);
    assert.equal(pool.calls.some((call) => call.sql.includes("UPDATE pindou_orders")), false);
    // attempt 必须标成 UNKNOWN，否则 5 分钟补单轮询的候选筛选扫不到，延迟到账会变成永久丢单
    assert.equal(
      pool.calls.some((call) => call.sql.includes("UPDATE pindou_payment_attempts") && call.parameters[1] === "UNKNOWN"),
      true,
    );
    assert.equal(capture.errors.filter((entry) => entry.event === "virtual_payment_price_missing").length, 1);
  } finally {
    capture.restore();
  }
});

/** 补单轮询的调度参数：静默期 3 分钟、兜底告警窗口 30 分钟；订单到期即按微信结果关单。 */
