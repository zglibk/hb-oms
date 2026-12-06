-- 已删除的未录数取消单仍计入停产批次的三个应结台账。
SET @sql := IF(EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = DATABASE()
  AND table_name = 't_stocktake_shutdown' AND column_name = 'deleted_task_count'), 'SELECT 1',
  'ALTER TABLE t_stocktake_shutdown ADD deleted_task_count TINYINT UNSIGNED NOT NULL DEFAULT 0
   COMMENT ''已删除的未录数取消单数量（张）'' AFTER closed_by_name');
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;
