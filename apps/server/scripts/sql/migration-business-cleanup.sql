-- 试单清理按订单创建时间定位并加锁，同时补授存量内置管理员。
SET @has_order_created_at_index := (
  SELECT COUNT(*) FROM information_schema.STATISTICS
   WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 't_order'
     AND INDEX_NAME = 'idx_order_created_at'
);
SET @add_order_created_at_index := IF(
  @has_order_created_at_index = 0,
  'ALTER TABLE t_order ADD KEY idx_order_created_at (created_at, id)',
  'SELECT 1'
);
PREPARE stmt FROM @add_order_created_at_index;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

INSERT IGNORE INTO t_permission
  (perm_code, perm_name, perm_type, parent_id, sort, status, access_type, creator_name, updater_name)
SELECT 'config:cleanup', '清理业务测试数据', 2, p.id, 3, 1, 0, '系统同步', '系统同步'
  FROM t_permission p WHERE p.perm_code = 'system:config';

INSERT IGNORE INTO t_role_permission (role_id, permission_id)
SELECT r.id, p.id
  FROM t_role r
  JOIN t_permission p ON p.perm_code = 'config:cleanup'
 WHERE r.role_code IN ('SYS_OPR', 'admin') AND r.is_builtin = 1;
