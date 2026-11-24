-- 按不同归属列追查冲突链，识别冗余归属不一致的历史记录。
SET @has_part_order_index := (
  SELECT COUNT(*) FROM information_schema.STATISTICS
   WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 't_order_part' AND INDEX_NAME = 'idx_order'
);
SET @sql := IF(@has_part_order_index = 0,
  'ALTER TABLE t_order_part ADD KEY idx_order (order_id)', 'SELECT 1');
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

SET @has_outsource_product_index := (
  SELECT COUNT(*) FROM information_schema.STATISTICS
   WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 't_outsource_part' AND INDEX_NAME = 'idx_product'
);
SET @sql := IF(@has_outsource_product_index = 0,
  'ALTER TABLE t_outsource_part ADD KEY idx_product (order_product_id)', 'SELECT 1');
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;
