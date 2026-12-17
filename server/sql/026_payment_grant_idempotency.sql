-- 把「购买发放/退款扣回各订单只能有一条额度流水」从契约声明落成版本化 DDL。
--
-- 为什么用部分唯一索引而不是整表 (order_id, type) 唯一：同一订单允许有退款或人工调整流水，
-- 两条索引必须分开建，合并成 WHERE type IN ('purchase_grant','refund') 会让退款流水被购买流水挡掉。
--
-- 为什么用 CONCURRENTLY：额度流水是热表，普通建索引拿 ACCESS EXCLUSIVE 会阻塞放款 INSERT。
-- 沿用 021 的写法，本文件刻意不含 BEGIN/COMMIT（CONCURRENTLY 不能在事务块内执行）；
-- deploy/migrate.sh 用 psql -v ON_ERROR_STOP=1 -f（autocommit），失败不会写入迁移记录，可安全重跑。
--
-- 上线前必须先只读核查生产库：SELECT indexdef FROM pg_indexes WHERE tablename='pindou_quota_transactions';
-- 以及按 order_id 分组查 type='purchase_grant' / 'refund' 的重复行。存在重复时先备份并删除多余行，
-- 否则建索引会失败并留下 indisvalid=false 的 INVALID 索引（需 DROP INDEX CONCURRENTLY 后重跑）。
CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS uq_pindou_quota_transactions_purchase_grant
  ON pindou_quota_transactions (order_id)
  WHERE type = 'purchase_grant';

CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS uq_pindou_quota_transactions_refund
  ON pindou_quota_transactions (order_id)
  WHERE type = 'refund';
