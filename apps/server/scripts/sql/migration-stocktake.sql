CREATE TABLE IF NOT EXISTS t_stocktake_settings (
  id TINYINT NOT NULL PRIMARY KEY COMMENT '配置行，固定为 1',
  movement_policy VARCHAR(16) NOT NULL DEFAULT 'freeze' COMMENT '收发方式：freeze冻结 recount变动重盘 cutoff截止对账',
  separate_recount TINYINT NOT NULL DEFAULT 0 COMMENT '复盘规则：0允许同人 1要求换人'
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='库存盘点设置';

INSERT IGNORE INTO t_stocktake_settings (id) VALUES (1);

CREATE TABLE IF NOT EXISTS t_stocktake_guard (
  ledger VARCHAR(12) NOT NULL PRIMARY KEY COMMENT '台账：finished成品 part部件 dull呆滞品 unassigned无订单成品'
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='盘点范围与普通库存写入的事务锁';

INSERT IGNORE INTO t_stocktake_guard (ledger) VALUES ('finished'), ('part'), ('dull'), ('unassigned');

CREATE TABLE IF NOT EXISTS t_stocktake (
  id INT NOT NULL AUTO_INCREMENT PRIMARY KEY COMMENT '盘点单 ID',
  doc_no VARCHAR(32) NOT NULL COMMENT '盘点单号',
  ledger VARCHAR(12) NOT NULL COMMENT '台账：finished成品 part部件 dull呆滞品',
  state VARCHAR(16) NOT NULL DEFAULT 'draft' COMMENT '状态：draft草稿 count初盘 review差异处理 posted已完成 cancelled已取消',
  full_scope TINYINT NOT NULL DEFAULT 0 COMMENT '范围：0抽盘 1全盘',
  movement_policy VARCHAR(16) NULL COMMENT '底账使用的策略：freeze冻结 recount变动重盘 cutoff截止对账',
  separate_recount TINYINT NULL COMMENT '底账使用的规则：0允许同人 1要求换人',
  cutoff_at DATETIME(6) NULL COMMENT '底账截止北京时间',
  posted_at DATETIME(6) NULL COMMENT '库存调整确认时间（北京时间）',
  posted_by INT NULL COMMENT '库存调整确认人 ID',
  remark VARCHAR(255) NOT NULL DEFAULT '' COMMENT '盘点说明',
  creator_id INT NOT NULL COMMENT '建单人 ID',
  creator_name VARCHAR(64) NOT NULL COMMENT '建单人姓名快照',
  created_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6) COMMENT '建单北京时间',
  UNIQUE KEY uk_stocktake_doc_no (doc_no),
  KEY idx_stocktake_scope (ledger, state, full_scope)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='库存盘点单';

CREATE TABLE IF NOT EXISTS t_stocktake_line (
  id INT NOT NULL AUTO_INCREMENT PRIMARY KEY COMMENT '盘点行 ID',
  stocktake_id INT NOT NULL COMMENT '盘点单 ID',
  stock_key CHAR(64) NOT NULL COMMENT '本台账库存身份摘要或账外行身份',
  source_id INT NULL COMMENT '原库存行 ID，账外行为空',
  source_snapshot JSON NOT NULL COMMENT '认货及定位字段快照',
  unit VARCHAR(8) NOT NULL COMMENT '实盘单位：piece支 set套',
  book_qty INT NOT NULL COMMENT '原底账数或重盘底账数',
  basis_at DATETIME(6) NULL COMMENT '本行底账北京时间',
  basis_event_id BIGINT NOT NULL DEFAULT 0 COMMENT '生成此行底账时已提交的最后库存事件',
  version INT NOT NULL DEFAULT 1 COMMENT '编辑与确认并发版本',
  round_no INT NOT NULL DEFAULT 1 COMMENT '计数轮次，重取底账时递增',
  reason VARCHAR(255) NULL COMMENT '复盘差异原因',
  disposition VARCHAR(16) NULL COMMENT '账外处理：pending待归属 dull呆滞品 unassigned无订单成品 linked并入关联行 registered关联无订单批次',
  linked_line_id INT NULL COMMENT '关联原待归属行或同任务归属行',
  final_delta INT NULL COMMENT '确认库存调整时记录的带符号差额',
  posted_book_qty INT NULL COMMENT '确认库存调整时折算后的账面数',
  posted_actual_qty INT NULL COMMENT '确认库存调整时折算后的实盘数',
  UNIQUE KEY uk_stocktake_line_key (stocktake_id, stock_key),
  KEY idx_stocktake_line_key (stock_key, stocktake_id),
  KEY idx_stocktake_link (linked_line_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='盘点底账与差异行';

CREATE TABLE IF NOT EXISTS t_stocktake_count (
  id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY COMMENT '计数记录 ID',
  line_id INT NOT NULL COMMENT '盘点行 ID',
  round_no INT NOT NULL COMMENT '盘点行底账轮次',
  stage VARCHAR(8) NOT NULL COMMENT '计数阶段：initial初盘 recount复盘',
  location VARCHAR(96) NOT NULL COMMENT '现场位置名称',
  qty INT NOT NULL COMMENT '该位置实盘数，零为已核实',
  counted_at DATETIME(6) NOT NULL COMMENT '实点北京时间',
  operator_id INT NOT NULL COMMENT '计数账号 ID',
  operator_name VARCHAR(64) NOT NULL COMMENT '计数账号姓名快照',
  created_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6) COMMENT '计数录入北京时间',
  KEY idx_stocktake_count (line_id, round_no, stage, location, id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='盘点分位置计数历史';

CREATE TABLE IF NOT EXISTS t_stocktake_posting (
  id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY COMMENT '库存调整凭证关联 ID',
  line_id INT NOT NULL COMMENT '盘点行 ID',
  action VARCHAR(16) NOT NULL COMMENT '动作：post库存调整 reverse冲销 correct补单更正',
  event_ref VARCHAR(96) NOT NULL COMMENT '来源操作身份，用于幂等',
  ledger VARCHAR(12) NOT NULL COMMENT '目标台账',
  source_ref VARCHAR(96) NOT NULL COMMENT '目标凭证及明细',
  delta INT NOT NULL COMMENT '按目标台账单位记录的调整净额',
  posting_date DATE NOT NULL COMMENT '北京时间确认日期',
  operator_id INT NOT NULL COMMENT '确认人 ID',
  created_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6) COMMENT '确认北京时间',
  UNIQUE KEY uk_stocktake_posting (line_id, action, event_ref),
  KEY idx_stocktake_posting_source (ledger, source_ref)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='库存盘点调整、冲销与更正凭证关联';

CREATE TABLE IF NOT EXISTS t_inventory_event (
  id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY COMMENT '库存事件序号',
  ledger VARCHAR(12) NOT NULL COMMENT '台账：finished成品 part部件 dull呆滞品 unassigned无订单成品',
  stock_key CHAR(64) NOT NULL COMMENT '库存身份摘要',
  source_ref VARCHAR(96) NOT NULL COMMENT '唯一业务来源及明细',
  unit VARCHAR(8) NOT NULL COMMENT '账面单位：piece支 set套',
  book_delta INT NOT NULL COMMENT '账面数量变化',
  physical_delta INT NOT NULL COMMENT '真实实物数量变化或其修正',
  effective_at DATETIME(6) NOT NULL COMMENT '账面变化归属北京时间',
  occurred_at DATETIME(6) NULL COMMENT '真实实物移动北京时间，无实物移动为空',
  posted_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6) COMMENT '系统记录北京时间',
  UNIQUE KEY uk_inventory_event_source (ledger, source_ref),
  KEY idx_inventory_event_stock (ledger, stock_key, id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='各台账的可追溯库存变动事件';

CREATE TABLE IF NOT EXISTS t_unassigned_finished_stock (
  id INT NOT NULL AUTO_INCREMENT PRIMARY KEY COMMENT '无订单成品批次 ID',
  origin_line_id INT NOT NULL COMMENT '来源盘点行 ID',
  stock_snapshot JSON NOT NULL COMMENT '产品、规格、边别、批次、来源与位置快照',
  balance_qty INT NOT NULL COMMENT '当前结存支数',
  created_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6) COMMENT '建档北京时间',
  UNIQUE KEY uk_unassigned_finished_origin (origin_line_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='无订单成品库存';
