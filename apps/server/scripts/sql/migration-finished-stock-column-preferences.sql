-- 成品出入库显示列偏好按账号保存。NULL 表示尚未设置，空数组表示显示全部可选列。
SET @c := (SELECT COUNT(*) FROM information_schema.columns
  WHERE table_schema = DATABASE() AND table_name = 't_user' AND column_name = 'finished_stock_hidden_columns');
SET @s := IF(@c = 0,
  'ALTER TABLE t_user ADD COLUMN finished_stock_hidden_columns JSON NULL COMMENT ''成品出入库隐藏列偏好，NULL 表示尚未设置'' AFTER changelog_seen_id',
  'SELECT 1');
PREPARE stmt FROM @s;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;
