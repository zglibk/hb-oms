-- 存量库默认不指定账号。订单维护权由超级管理员按实际人员设置。
SET @has_column := (SELECT COUNT(*) FROM information_schema.columns
  WHERE table_schema = DATABASE() AND table_name = 't_system_config' AND column_name = 'order_editor_user_id');
SET @sql := IF(@has_column = 0,
  'ALTER TABLE t_system_config ADD COLUMN order_editor_user_id INT NULL COMMENT ''唯一指定的订单维护账号ID；NULL 表示仅内置超级管理员可修改或删除订单'' AFTER order_edit_roles',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- 清理已由指定账号规则接管的角色按钮权限。
DELETE rp FROM t_role_permission rp JOIN t_permission p ON p.id = rp.permission_id
WHERE p.perm_code IN ('order:update', 'order:delete');
DELETE FROM t_permission WHERE perm_code IN ('order:update', 'order:delete');
