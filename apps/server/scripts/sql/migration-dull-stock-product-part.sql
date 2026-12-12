-- 呆滞品档案增加可选产品部件，兼容整品与独立部件批次。

SET @c := (
  SELECT COUNT(*)
    FROM information_schema.columns
   WHERE table_schema = DATABASE()
     AND table_name = 't_dull_stock'
     AND column_name = 'product_part'
);
SET @s := IF(
  @c = 0,
  'ALTER TABLE t_dull_stock ADD COLUMN product_part VARCHAR(32) NOT NULL DEFAULT '''' COMMENT ''产品部件：whole整品 inner内轨 middle中轨 outer外轨 outer_middle外中轨 outer_inner外内轨；可为空'' AFTER customer_name',
  'SELECT 1'
);
PREPARE stmt FROM @s; EXECUTE stmt; DEALLOCATE PREPARE stmt;
