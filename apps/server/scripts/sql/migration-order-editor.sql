-- 存量库默认不指定账号。超级管理员可额外指定一名订单维护人员。
SET @has_column := (SELECT COUNT(*) FROM information_schema.columns
  WHERE table_schema = DATABASE() AND table_name = 't_system_config' AND column_name = 'order_editor_user_id');
SET @sql := IF(@has_column = 0,
  'ALTER TABLE t_system_config ADD COLUMN order_editor_user_id INT NULL COMMENT ''指定的订单维护账号ID，NULL 表示未指定'' AFTER order_edit_roles',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- 订单编辑与删除按账号身份和订单归属判定，清理旧角色按钮权限。
DELETE rp FROM t_role_permission rp JOIN t_permission p ON p.id = rp.permission_id
WHERE p.perm_code IN ('order:update', 'order:delete');
DELETE FROM t_permission WHERE perm_code IN ('order:update', 'order:delete');
