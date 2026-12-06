-- 复工可以早于结案。旧批次的解冻操作同时完成了这两件事。
SET @add_shutdown_close := NOT EXISTS (SELECT 1 FROM information_schema.columns
  WHERE table_schema = DATABASE() AND table_name = 't_stocktake_shutdown' AND column_name = 'closed_at');
SET @sql := IF(@add_shutdown_close, 'ALTER TABLE t_stocktake_shutdown
  ADD resumed_by_name VARCHAR(64) NULL COMMENT ''复工经办人姓名快照'' AFTER resumed_by,
  ADD closed_at DATETIME(6) NULL COMMENT ''停产盘点批次结案时间'' AFTER resumed_by_name,
  ADD closed_by INT NULL COMMENT ''结案经办人 ID'' AFTER closed_at,
  ADD closed_by_name VARCHAR(64) NULL COMMENT ''结案经办人姓名快照'' AFTER closed_by', 'SELECT 1');
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

SET @legacy_slot := EXISTS (SELECT 1 FROM information_schema.columns
  WHERE table_schema = DATABASE() AND table_name = 't_stocktake_shutdown'
    AND column_name = 'active_slot' AND generation_expression NOT LIKE '%closed_at%');
UPDATE t_stocktake_shutdown SET closed_at = resumed_at, closed_by = resumed_by
WHERE @legacy_slot AND resumed_at IS NOT NULL AND closed_at IS NULL;
SET @sql := IF(@legacy_slot, 'ALTER TABLE t_stocktake_shutdown MODIFY active_slot TINYINT
  GENERATED ALWAYS AS (IF(closed_at IS NULL, 1, NULL)) STORED COMMENT ''未结案批次唯一占位''', 'SELECT 1');
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;
