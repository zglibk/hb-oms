-- 停产盘点将三个台账的盘点单关联为一个冻结会话。
CREATE TABLE IF NOT EXISTS t_stocktake_shutdown (
  id INT NOT NULL AUTO_INCREMENT PRIMARY KEY COMMENT '停产盘点批次 ID',
  reason VARCHAR(255) NOT NULL COMMENT '停产盘点原因',
  started_at DATETIME(6) NOT NULL COMMENT '统一记录账面库存及冻结时间',
  started_by INT NOT NULL COMMENT '发起人 ID',
  started_by_name VARCHAR(64) NOT NULL COMMENT '发起人姓名快照',
  resumed_at DATETIME(6) NULL COMMENT '统一解冻时间',
  resumed_by INT NULL COMMENT '解冻人 ID',
  active_slot TINYINT GENERATED ALWAYS AS (IF(resumed_at IS NULL, 1, NULL)) STORED,
  UNIQUE KEY uk_stocktake_shutdown_active (active_slot)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='停产盘点批次';

SET @stocktake_shutdown_column := (SELECT COUNT(*) FROM information_schema.columns
  WHERE table_schema = DATABASE() AND table_name = 't_stocktake' AND column_name = 'shutdown_id');
SET @stocktake_shutdown_sql := IF(@stocktake_shutdown_column = 0,
  'ALTER TABLE t_stocktake ADD COLUMN shutdown_id INT NULL COMMENT ''停产盘点批次 ID''', 'SELECT 1');
PREPARE stocktake_shutdown_stmt FROM @stocktake_shutdown_sql;
EXECUTE stocktake_shutdown_stmt;
DEALLOCATE PREPARE stocktake_shutdown_stmt;

SET @stocktake_shutdown_index := (SELECT COUNT(*) FROM information_schema.statistics
  WHERE table_schema = DATABASE() AND table_name = 't_stocktake' AND index_name = 'uk_stocktake_shutdown_ledger');
SET @stocktake_shutdown_sql := IF(@stocktake_shutdown_index = 0,
  'ALTER TABLE t_stocktake ADD UNIQUE KEY uk_stocktake_shutdown_ledger (shutdown_id, ledger)', 'SELECT 1');
PREPARE stocktake_shutdown_stmt FROM @stocktake_shutdown_sql;
EXECUTE stocktake_shutdown_stmt;
DEALLOCATE PREPARE stocktake_shutdown_stmt;

INSERT IGNORE INTO t_stocktake_guard (ledger) VALUES ('assembly');
