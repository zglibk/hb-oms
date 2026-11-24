-- 默认沿用客户名称。呆滞品仅在明确选定档案客户时保存客户ID。
SET @has_col := (SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 't_system_config' AND COLUMN_NAME = 'customer_name_hidden');
SET @add_col := IF(@has_col = 0,
  'ALTER TABLE t_system_config ADD COLUMN customer_name_hidden TINYINT NOT NULL DEFAULT 0 COMMENT ''不显示客户名称：0按原规则展示 1单客户栏显示客户代码'' AFTER customer_drawing_no_enabled',
  'SELECT 1');
PREPARE stmt FROM @add_col; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @has_col := (SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 't_dull_stock' AND COLUMN_NAME = 'customer_id');
SET @add_col := IF(@has_col = 0,
  'ALTER TABLE t_dull_stock ADD COLUMN customer_id INT NULL COMMENT ''选择客户档案时记录的客户ID，历史或手填客户可为空'' AFTER product_name, MODIFY COLUMN customer_name VARCHAR(128) NOT NULL DEFAULT '''' COMMENT ''客户名称快照，可手填或留空，主数据改名不回写''',
  'SELECT 1');
PREPARE stmt FROM @add_col; EXECUTE stmt; DEALLOCATE PREPARE stmt;
