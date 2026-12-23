-- =============================================================
-- 海宝五金订单跟踪系统（hb-oms）数据库建表脚本
-- MySQL 8.0+ / InnoDB / utf8mb4
-- 字段与状态枚举严格对齐《订单跟踪系统(hb-oms)设计文档》第4章
-- =============================================================

SET NAMES utf8mb4;
SET FOREIGN_KEY_CHECKS = 0;

-- =============================================================
-- 一、系统管理 / RBAC 权限相关表
-- =============================================================

-- 部门表
CREATE TABLE IF NOT EXISTS t_department (
  id          INT AUTO_INCREMENT PRIMARY KEY,
  dept_code   VARCHAR(64)  NOT NULL COMMENT '部门编码',
  dept_name   VARCHAR(64)  NOT NULL COMMENT '部门名称',
  hr_code     VARCHAR(3)   NULL COMMENT '部门人事编码（员工编号第5-7位，如 005）；空=该部门不参与员工编码，建档时会被拒绝',
  parent_id   INT          NOT NULL DEFAULT 0 COMMENT '上级部门ID，0=顶级',
  sort        INT          NOT NULL DEFAULT 0 COMMENT '排序号',
  leader      VARCHAR(64)  NULL COMMENT '负责人',
  phone       VARCHAR(32)  NULL COMMENT '联系电话',
  status      TINYINT      NOT NULL DEFAULT 1 COMMENT '状态：1启用 0停用',
  creator_id  INT          NULL COMMENT '创建人ID',
  creator_name VARCHAR(64) NULL COMMENT '创建人姓名快照',
  updated_by  INT          NULL COMMENT '最后更新人ID',
  updater_name VARCHAR(64) NULL COMMENT '最后更新人姓名快照',
  created_at  DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at  DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uk_dept_code (dept_code),
  UNIQUE KEY uk_dept_hr_code (hr_code),
  KEY idx_parent (parent_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='部门表';

-- 账号表
CREATE TABLE IF NOT EXISTS t_user (
  id              INT AUTO_INCREMENT PRIMARY KEY,
  username        VARCHAR(64)  NOT NULL COMMENT '登录账号',
  password        VARCHAR(128) NOT NULL COMMENT 'bcrypt 哈希(saltRounds=12)',
  real_name       VARCHAR(64)  NOT NULL COMMENT '真实姓名',
  gender          TINYINT      NOT NULL DEFAULT 0 COMMENT '性别：0未知 1男 2女',
  dept_id         INT          NULL COMMENT '所属部门ID',
  phone           VARCHAR(32)  NULL COMMENT '联系电话',
  status          TINYINT      NOT NULL DEFAULT 1 COMMENT '状态：1启用 0停用',
  login_fail_count TINYINT     NOT NULL DEFAULT 0 COMMENT '连续登录失败次数',
  locked_until    DATETIME     NULL COMMENT '锁定截止时间，超过该时间自动解锁',
  must_change_pwd TINYINT      NOT NULL DEFAULT 0 COMMENT '首次登录强制改密：1是 0否',
  last_login_at   DATETIME     NULL COMMENT '最后登录时间',
  token_invalid_before DATETIME(3) NULL COMMENT '会话撤销水位线：签发时间早于此刻的 token 一律失效',
  changelog_seen_id INT NULL COMMENT '更新日志已读水位线：本人已看过的最大 t_changelog.id，NULL=从未看过（首页只弹最新一个版本）',
  finished_stock_hidden_columns JSON NULL COMMENT '成品出入库隐藏列偏好，NULL 表示尚未设置',
  remark          VARCHAR(255) NULL,
  avatar          VARCHAR(255) NULL COMMENT '头像URL',
  creator_id      INT          NULL COMMENT '创建人ID',
  creator_name    VARCHAR(64)  NULL COMMENT '创建人姓名快照',
  updated_by      INT          NULL COMMENT '最后更新人ID；登录计数等系统簿记不写此列',
  updater_name    VARCHAR(64)  NULL COMMENT '最后更新人姓名快照',
  created_at      DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at      DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uk_username (username),
  KEY idx_dept (dept_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='账号表';

-- 角色表（扩展 RBAC + data_scope）
CREATE TABLE IF NOT EXISTS t_role (
  id          INT AUTO_INCREMENT PRIMARY KEY,
  role_code   VARCHAR(64)  NOT NULL COMMENT '角色编码，如 planner、dept_manager_plan',
  role_name   VARCHAR(64)  NOT NULL COMMENT '角色名称',
  data_scope  TINYINT      NOT NULL DEFAULT 4 COMMENT '数据范围：1全部 2本部门 3本部门及下级 4本人 5自定义',
  is_builtin  TINYINT      NOT NULL DEFAULT 0 COMMENT '是否内置：1内置(不可删除) 0自定义',
  status      TINYINT      NOT NULL DEFAULT 1 COMMENT '状态：1启用 0停用',
  sort        INT          NOT NULL DEFAULT 0,
  remark      VARCHAR(255) NULL COMMENT '角色描述',
  creator_id  INT          NULL COMMENT '创建人ID',
  creator_name VARCHAR(64) NULL COMMENT '创建人姓名快照',
  updated_by  INT          NULL COMMENT '最后更新人ID（含分配权限操作）',
  updater_name VARCHAR(64) NULL COMMENT '最后更新人姓名快照',
  created_at  DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at  DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uk_role_code (role_code)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='角色表';

-- 权限表（菜单/按钮/接口三类，perm_type 区分）
CREATE TABLE IF NOT EXISTS t_permission (
  id          INT AUTO_INCREMENT PRIMARY KEY,
  perm_code   VARCHAR(128) NOT NULL COMMENT '权限标识，如 order:create、plan:review:level1',
  perm_name   VARCHAR(64)  NOT NULL COMMENT '权限名称',
  perm_type   TINYINT      NOT NULL COMMENT '权限类型：1菜单 2按钮 3接口',
  parent_id   INT          NOT NULL DEFAULT 0 COMMENT '父权限ID，构建权限树',
  menu_path   VARCHAR(128) NULL COMMENT '菜单类型的前端路由路径',
  component   VARCHAR(128) NULL COMMENT '菜单类型的前端组件路径',
  api_pattern VARCHAR(128) NULL COMMENT '接口类型的请求路径模式，如 POST /api/order',
  icon        VARCHAR(64)  NULL COMMENT '菜单图标',
  sort        INT          NOT NULL DEFAULT 0,
  status      TINYINT      NOT NULL DEFAULT 1 COMMENT '状态：1启用 0停用',
  access_type TINYINT      NOT NULL DEFAULT 0 COMMENT '权限性质：0操作 1查看(只读)',
  creator_id  INT          NULL COMMENT '创建人ID（清单同步的行为空）',
  creator_name VARCHAR(64) NULL COMMENT '创建人姓名快照；清单同步写入记「系统同步」',
  updated_by  INT          NULL COMMENT '最后更新人ID',
  updater_name VARCHAR(64) NULL COMMENT '最后更新人姓名快照',
  created_at  DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at  DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uk_perm_code (perm_code),
  KEY idx_parent (parent_id),
  KEY idx_type (perm_type)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='权限表(菜单/按钮/接口)';

-- 用户-角色关联表（多对多）
CREATE TABLE IF NOT EXISTS t_user_role (
  id       INT AUTO_INCREMENT PRIMARY KEY,
  user_id  INT NOT NULL,
  role_id  INT NOT NULL,
  UNIQUE KEY uk_user_role (user_id, role_id),
  KEY idx_user (user_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='用户-角色关联表';

-- 角色-权限关联表（多对多）
CREATE TABLE IF NOT EXISTS t_role_permission (
  id            INT AUTO_INCREMENT PRIMARY KEY,
  role_id       INT NOT NULL,
  permission_id INT NOT NULL,
  UNIQUE KEY uk_role_perm (role_id, permission_id),
  KEY idx_role (role_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='角色-权限关联表';

-- 角色-部门关联表（data_scope=5 自定义时使用）
CREATE TABLE IF NOT EXISTS t_role_dept (
  id       INT AUTO_INCREMENT PRIMARY KEY,
  role_id  INT NOT NULL,
  dept_id  INT NOT NULL,
  UNIQUE KEY uk_role_dept (role_id, dept_id),
  KEY idx_role (role_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='角色-部门关联表';

-- 数据字典表
CREATE TABLE IF NOT EXISTS t_dict (
  id          INT AUTO_INCREMENT PRIMARY KEY,
  dict_type   VARCHAR(64)  NOT NULL COMMENT '字典类型，如 surface_type、exception_type',
  dict_label  VARCHAR(64)  NOT NULL COMMENT '字典标签(显示值)',
  dict_value  VARCHAR(64)  NOT NULL COMMENT '字典键值',
  sort        INT          NOT NULL DEFAULT 0,
  status      TINYINT      NOT NULL DEFAULT 1 COMMENT '状态：1启用 0停用',
  remark      VARCHAR(255) NULL,
  parent_value VARCHAR(64) NULL COMMENT '上级字典值（级联用，如产线归属车间的 dict_value）',
  creator_id  INT          NULL COMMENT '创建人ID',
  creator_name VARCHAR(64) NULL COMMENT '创建人姓名快照',
  updated_by  INT          NULL COMMENT '最后更新人ID',
  updater_name VARCHAR(64) NULL COMMENT '最后更新人姓名快照',
  created_at  DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at  DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  KEY idx_type (dict_type)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='数据字典表';

-- 操作日志表
CREATE TABLE IF NOT EXISTS t_operation_log (
  id           BIGINT AUTO_INCREMENT PRIMARY KEY,
  user_id      INT          NULL COMMENT '操作人ID',
  user_name    VARCHAR(64)  NULL COMMENT '操作人姓名(冗余)',
  module       VARCHAR(64)  NULL COMMENT '业务模块',
  action       VARCHAR(64)  NULL COMMENT '操作动作',
  description  VARCHAR(255) NULL COMMENT '操作描述',
  method       VARCHAR(16)  NULL COMMENT 'HTTP方法',
  url          VARCHAR(255) NULL COMMENT '请求URL',
  ip           VARCHAR(64)  NULL COMMENT '请求IP',
  params       TEXT         NULL COMMENT '请求参数(脱敏)',
  biz_type     VARCHAR(32)  NULL COMMENT '关联业务类型：order/plan/material/auth 等',
  biz_id       INT          NULL COMMENT '关联业务对象ID',
  result       TINYINT      NULL COMMENT '结果：1成功 0失败',
  created_at   DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY idx_user (user_id),
  KEY idx_created (created_at),
  KEY idx_biz (biz_type, biz_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='操作日志表';

-- 系统更新日志表
CREATE TABLE IF NOT EXISTS t_file (
  id            INT AUTO_INCREMENT PRIMARY KEY,
  file_no       VARCHAR(32)  NOT NULL COMMENT '文件编号 FILEyymmdd-XXXX',
  biz_type      VARCHAR(32)  NULL COMMENT '业务类型 order_front_mark/order_side_mark/order_attachment/editor_image',
  biz_id        INT          NULL COMMENT '关联业务记录ID',
  file_path     VARCHAR(512) NOT NULL COMMENT '相对路径 uploads/2026/06/30/uuid.jpg',
  original_name VARCHAR(255) NULL COMMENT '原始文件名',
  file_size     INT          NULL COMMENT '文件大小(字节)',
  mime_type     VARCHAR(64)  NULL COMMENT 'MIME类型',
  creator_id    INT          NULL COMMENT '上传人ID',
  creator_name  VARCHAR(64)  NULL COMMENT '上传人姓名快照（文件行只增不改，不设更新侧）',
  created_at    DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uk_file_no (file_no),
  KEY idx_biz (biz_type, biz_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='文件附件表';

-- 物料档案表（首期基础，二期完善）
CREATE TABLE IF NOT EXISTS t_material (
  id            INT AUTO_INCREMENT PRIMARY KEY,
  material_code VARCHAR(64)  NOT NULL COMMENT '物料编号',
  item_no       VARCHAR(64)  NULL COMMENT '货号',
  product_name  VARCHAR(128) NULL COMMENT '产品名称',
  material_name VARCHAR(128) NULL COMMENT '物料名称(遗留字段，二期将废弃)',
  spec          VARCHAR(128) NULL COMMENT '规格',
  product_type  VARCHAR(32)  NULL COMMENT '产品类型：standard普通款 buffer缓冲款 socket卡口等',
  rail_section  VARCHAR(32)  NULL COMMENT '默认产品类别：two_section二节轨 three_section三节轨',
  part_type     VARCHAR(32)  NULL COMMENT '部件（字典 part_type）：outer外轨 middle中轨 inner内轨',
  drawing_no    VARCHAR(64)  NULL COMMENT '图号',
  unit          VARCHAR(16)  NULL COMMENT '单位',
  safety_stock  DECIMAL(14,2) NULL COMMENT '安全库存(预留)',
  status        TINYINT      NOT NULL DEFAULT 1 COMMENT '状态：1启用 0停用',
  remark        VARCHAR(255) NULL,
  creator_id    INT          NULL COMMENT '创建人ID',
  creator_name  VARCHAR(64)  NULL COMMENT '创建人姓名快照(审计)',
  updated_by    INT          NULL COMMENT '最后更新人ID(审计)',
  updater_name  VARCHAR(64)  NULL COMMENT '最后更新人姓名快照(审计)',
  created_at    DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP COMMENT '创建时间',
  updated_at    DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP COMMENT '最后更新时间',
  UNIQUE KEY uk_material_code (material_code)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='物料档案表';

-- 系统配置表（单行表，id 固定为 1）
CREATE TABLE IF NOT EXISTS t_no_sequence (
  seq_key  VARCHAR(64) NOT NULL COMMENT '序列键，如 ORD:20260630',
  seq_val  INT         NOT NULL DEFAULT 0 COMMENT '当前序号',
  PRIMARY KEY (seq_key)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='单号采番序列表';

-- =============================================================
-- 三、M2 订单四级结构（订单 → 产品行 → 部件组 → 部件行）
-- =============================================================

CREATE TABLE IF NOT EXISTS t_idempotency_request (
  id BIGINT NOT NULL AUTO_INCREMENT,
  scope VARCHAR(64) NOT NULL COMMENT '业务动作范围',
  request_id VARCHAR(64) NOT NULL COMMENT '客户端为一次用户动作生成的 UUID',
  user_id INT NOT NULL COMMENT '发起用户 ID',
  request_hash CHAR(64) NOT NULL COMMENT '请求体规范化后的 SHA-256',
  result_json TEXT NULL COMMENT '首次成功结果；重试直接复用',
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  completed_at DATETIME NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uk_idempotency_scope_request (scope, request_id),
  KEY idx_idempotency_created_at (created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='写接口幂等请求';

CREATE TABLE IF NOT EXISTS t_order (
  id             INT AUTO_INCREMENT PRIMARY KEY,
  order_no       VARCHAR(32)  NOT NULL COMMENT '系统单号，ORD 采番',
  create_request_id VARCHAR(64) NULL COMMENT '创建订单请求幂等键；同一张新增表单重复提交只创建一次',
  po_no          VARCHAR(64)  NULL COMMENT 'PO#（客户订单文件上的订单编号，手工填写；与 production_no 一对一）',
  production_no  VARCHAR(64)  NULL COMMENT '生产单号（订单级，手工填写；与 po_no 一对一；对应手工台账「订单编号」如 GLI46212-A，台账默认展示此号）',
  customer_id    INT          NULL COMMENT '客户ID（t_customer，可空支持手输客户）',
  customer_name  VARCHAR(128) NOT NULL COMMENT '客户名称快照',
  order_date     DATE         NOT NULL COMMENT '订单日期',
  salesman       VARCHAR(64)  NULL COMMENT '业务员',
  merchandiser   VARCHAR(64)  NULL COMMENT '跟单员',
  order_source   VARCHAR(32)  NULL COMMENT '下单来源：official_doc官方订单文件 verbal口头 phone电话 social社交软件',
  attachment_ids VARCHAR(512) NULL COMMENT '订单原始文件附件URL（JSON数组）',
  status         TINYINT      NOT NULL DEFAULT 1 COMMENT '状态：1进行中 2已完结 9已作废',
  is_opening     TINYINT      NOT NULL DEFAULT 0 COMMENT '期初补录标记：0正常 1期初补录（免非关键必填校验）',
  remark         VARCHAR(255) NULL COMMENT '备注',
  other_req      TEXT         NULL COMMENT '订单备注（图文混排HTML，wangEditor 输出；与 remark 一句话摘要并存）',
  creator_id     INT          NULL COMMENT '创建人ID',
  creator_name   VARCHAR(64)  NULL COMMENT '创建人姓名快照',
  updated_by     INT          NULL COMMENT '最后更新人ID',
  updater_name   VARCHAR(64)  NULL COMMENT '最后更新人姓名快照',
  created_at     DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at     DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uk_order_no (order_no),
  UNIQUE KEY uk_order_create_request_id (create_request_id),
  KEY idx_customer (customer_id),
  KEY idx_status (status),
  KEY idx_production_no (production_no),
  KEY idx_order_date (order_date),
  KEY idx_order_created_at (created_at, id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='订单主表（四级结构第一级）';

CREATE TABLE IF NOT EXISTS t_order_product (
  id               INT AUTO_INCREMENT PRIMARY KEY,
  order_id         INT          NOT NULL COMMENT '所属订单',
  order_type       TINYINT      NOT NULL DEFAULT 1 COMMENT '订单类型：1销售订单 2库存备货',
  is_new_order     TINYINT      NOT NULL DEFAULT 0 COMMENT '是否新单：0否 1是',
  is_export        TINYINT      NOT NULL DEFAULT 0 COMMENT '是否出口：0否 1是',
  export_country   VARCHAR(64)  NULL COMMENT '出口国家',
  material_id      INT          NULL COMMENT '物料主数据ID（可空支持手工行）',
  material_code    VARCHAR(64)  NULL COMMENT '物料代码快照（产品编码）',
  item_no          VARCHAR(64)  NULL COMMENT '货号快照（如 53#）',
  customer_drawing_no VARCHAR(128) NULL COMMENT '客户图号（产品级）：客户来图上的图号；区别于部件组的 drawing_no 生产图号（内部转化的技术图纸）',
  product_name     VARCHAR(128) NULL COMMENT '产品名称',
  product_side     VARCHAR(16)  NOT NULL DEFAULT '' COMMENT '产品自身边别：left左 right右 空串=左右成对/不指定；决定卡口产品允许展开的边',
  product_type     VARCHAR(128) NULL COMMENT '产品类型多选组合（字典序逗号拼接，如 standard,self_lock；含 socket 触发卡口规则）',
  rail_section     VARCHAR(32)  NULL COMMENT '轨道节数：two_section二节轨 three_section三节轨',
  product_requirement VARCHAR(255) NULL COMMENT '产品要求描述（客户对该产品的特殊要求，如测试标准/包装要求；可由业务字段开关全局停用录入与展示）',
  is_split         TINYINT      NOT NULL DEFAULT 0 COMMENT '分体出货：0整品 1分体（该行按部件组构成分体包装出货，不组装成整品；出货形态由组构成推导；分体行同样走装配环节与入库闸门）',
  dimension_mm     INT          NULL COMMENT '规格（mm 统一口径，1英寸=25mm）',
  dimension_raw    VARCHAR(32)  NULL COMMENT '规格原始录入值',
  dimension_unit   VARCHAR(8)   NULL COMMENT '规格录入单位：mm / inch',
  surface_type     VARCHAR(32)  NOT NULL DEFAULT 'none' COMMENT '表面处理（字典 surface_type）：none无 seal_paint封漆 electrophoresis电泳 spray喷涂 smooth_paint平滑漆…；none=不外发',
  color            VARCHAR(64)  NULL COMMENT '颜色',
  sheet_material   VARCHAR(64)  NULL COMMENT '材质（如 Q235）',
  order_qty        INT          NOT NULL COMMENT '订单数量（按 unit 计）',
  unit             VARCHAR(16)  NOT NULL DEFAULT 'piece' COMMENT '单位：set套 piece支（仅此两种，1套=2支）',
  qty_pcs          INT          NOT NULL COMMENT '支数口径（服务端计算冗余）：套→×2，支→原值；台账「订单数」',
  delivery_date    DATE         NULL COMMENT '交货日期',
  delivery_address VARCHAR(255) NULL COMMENT '交货地址',
  remark           VARCHAR(255) NULL COMMENT '备注',
  sort             INT          NOT NULL DEFAULT 0 COMMENT '行序',
  creator_id       INT          NULL COMMENT '创建人ID',
  creator_name     VARCHAR(64)  NULL COMMENT '创建人姓名快照（编辑=整体重建，沿用订单头创建人）',
  updated_by       INT          NULL COMMENT '最后更新人ID',
  updater_name     VARCHAR(64)  NULL COMMENT '最后更新人姓名快照',
  created_at       DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at       DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  KEY idx_order (order_id),
  KEY idx_customer_drawing_no (customer_drawing_no),
  KEY idx_item_no (item_no)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='订单产品行（四级结构第二级；生产单号在订单级，图号/版本/料厚下沉部件组）';

CREATE TABLE IF NOT EXISTS t_order_part_group (
  id                 INT AUTO_INCREMENT PRIMARY KEY,
  order_id           INT          NOT NULL COMMENT '冗余订单ID（直查用）',
  order_product_id   INT          NOT NULL COMMENT '所属产品行',
  group_type         VARCHAR(32)  NOT NULL DEFAULT 'whole' COMMENT '部件组类型（字典 part_group_type）：whole整品 outer_middle外中轨 inner内轨 outer外轨 middle中轨；同产品行内唯一',
  drawing_no         VARCHAR(128) NULL COMMENT '生产图号（组级；按图号匹配工艺信息自动带入）',
  drawing_version    VARCHAR(32)  NULL COMMENT '版本号（组级，文本型小数如 1.1）',
  material_thickness VARCHAR(32)  NULL COMMENT '料厚（组级）：整品 外×中×内、外中轨 外×中、内轨单值',
  qty_pcs            INT          NOT NULL COMMENT '组支数口径，默认=产品行 qty_pcs',
  product_model      VARCHAR(128) NULL COMMENT '产品型号快照 = 货号+产品类型组合+组后缀（如 45#缓冲外中轨）',
  remark             VARCHAR(255) NULL COMMENT '备注',
  sort               INT          NOT NULL DEFAULT 0 COMMENT '组序',
  creator_id         INT          NULL COMMENT '创建人ID',
  creator_name       VARCHAR(64)  NULL COMMENT '创建人姓名快照（编辑=整体重建，沿用订单头创建人）',
  updated_by         INT          NULL COMMENT '最后更新人ID',
  updater_name       VARCHAR(64)  NULL COMMENT '最后更新人姓名快照',
  created_at         DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at         DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uk_product_group (order_product_id, group_type),
  KEY idx_product (order_product_id),
  KEY idx_drawing_no (drawing_no),
  KEY idx_order (order_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='订单部件组（四级结构第三级——跟踪/台账锚点：外发/装配/出入库/台账行锚定本表）';

CREATE TABLE IF NOT EXISTS t_order_part (
  id            INT AUTO_INCREMENT PRIMARY KEY,
  order_id      INT          NOT NULL COMMENT '冗余订单ID',
  product_id    INT          NOT NULL COMMENT '冗余产品行ID',
  part_group_id INT          NOT NULL COMMENT '所属部件组',
  part_type     VARCHAR(32)  NOT NULL COMMENT '部件：outer外轨 middle中轨 inner内轨',
  side          VARCHAR(16)  NOT NULL DEFAULT '' COMMENT '边别：卡口外轨/内轨为left左/right右；中轨及非卡口为空串',
  cycle_code    VARCHAR(64)  NULL COMMENT '产品周期（追溯码）：客户要求压印的追溯日期码，非必填',
  qty           INT          NOT NULL COMMENT '需求数量（支）',
  remark        VARCHAR(255) NULL COMMENT '备注',
  sort          INT          NOT NULL DEFAULT 0 COMMENT '行序',
  KEY idx_order (order_id),
  KEY idx_group (part_group_id),
  KEY idx_product (product_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='订单部件行（四级结构第四级；按组类型+节数+卡口自动展开）';

-- =============================================================
-- 五、系统更新日志与系统配置（移植自 hb-mes，不含审批管理）
-- =============================================================

CREATE TABLE IF NOT EXISTS t_changelog (
  id          INT AUTO_INCREMENT PRIMARY KEY,
  version     VARCHAR(32)  NOT NULL COMMENT '版本号，如 v1.0.0',
  title       VARCHAR(128) NULL COMMENT '版本标题（可选）',
  content     JSON         NOT NULL COMMENT '更新条目数组，每项为字符串',
  released_at DATE         NOT NULL COMMENT '发布日期',
  category    VARCHAR(32)  NULL COMMENT '分类标签文案，如 新功能/问题修复',
  sort        INT          NOT NULL DEFAULT 0 COMMENT '同日版本排序（DESC）',
  status      TINYINT      NOT NULL DEFAULT 1 COMMENT '1=启用 0=停用',
  creator_id  INT          NULL COMMENT '创建人ID',
  creator_name VARCHAR(64) NULL COMMENT '创建人姓名快照',
  updated_by  INT          NULL COMMENT '最后更新人ID',
  updater_name VARCHAR(64) NULL COMMENT '最后更新人姓名快照',
  created_at  DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at  DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  KEY idx_released (released_at, sort),
  KEY idx_status (status)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='系统更新日志';

CREATE TABLE IF NOT EXISTS t_announcement (
  id              INT AUTO_INCREMENT PRIMARY KEY,
  title           VARCHAR(128) NOT NULL COMMENT '公告标题',
  summary         VARCHAR(255) NOT NULL COMMENT '公告摘要',
  content         TEXT         NOT NULL COMMENT '纯文本正文',
  level           VARCHAR(16)  NOT NULL DEFAULT 'normal' COMMENT '级别：normal普通 important重要 urgent紧急',
  requires_reply  TINYINT      NOT NULL DEFAULT 0 COMMENT '是否要求回复：1是 0否',
  status          VARCHAR(16)  NOT NULL DEFAULT 'draft' COMMENT '状态：draft草稿 published已发布 withdrawn已撤回',
  publish_at      DATETIME     NOT NULL COMMENT '计划发布时间',
  expire_at       DATETIME     NULL COMMENT '失效时间；NULL为永久有效',
  activated_at    DATETIME     NULL COMMENT '实际激活并生成首批接收人的时间',
  creator_id      INT          NULL COMMENT '创建人ID',
  creator_name    VARCHAR(64)  NULL COMMENT '创建人姓名快照',
  updated_by      INT          NULL COMMENT '最后更新人ID',
  updater_name    VARCHAR(64)  NULL COMMENT '最后更新人姓名快照',
  created_at      DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP COMMENT '创建时间',
  updated_at      DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP COMMENT '更新时间',
  KEY idx_announcement_status_publish (status, publish_at),
  KEY idx_announcement_activated (activated_at),
  KEY idx_announcement_expire (expire_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='通知公告正文';

CREATE TABLE IF NOT EXISTS t_announcement_recipient (
  id              INT AUTO_INCREMENT PRIMARY KEY,
  announcement_id INT          NOT NULL COMMENT '公告ID',
  user_id          INT          NOT NULL COMMENT '接收用户ID',
  viewed_at        DATETIME     NULL COMMENT '首次查看时间',
  completed_at     DATETIME     NULL COMMENT '完成时间：普通公告已读或要求回复公告首次回复',
  view_username    VARCHAR(64)  NULL COMMENT '首次查看时账号快照',
  view_real_name   VARCHAR(64)  NULL COMMENT '首次查看时人员姓名快照',
  view_dept_name   VARCHAR(128) NULL COMMENT '首次查看时部门名称快照',
  view_role_names  VARCHAR(512) NULL COMMENT '首次查看时角色名称快照（多角色用顿号连接）',
  created_at       DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP COMMENT '接收时间',
  updated_at       DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP COMMENT '更新时间',
  UNIQUE KEY uk_announcement_recipient (announcement_id, user_id),
  KEY idx_announcement_recipient_user (user_id, completed_at),
  KEY idx_announcement_recipient_announcement (announcement_id, viewed_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='通知公告按人接收及首次查看簿记（系统生成，豁免人工审计六件套）';

CREATE TABLE IF NOT EXISTS t_announcement_reply (
  id              INT AUTO_INCREMENT PRIMARY KEY,
  announcement_id INT          NOT NULL COMMENT '公告ID',
  recipient_id    INT          NOT NULL COMMENT '接收记录ID',
  user_id          INT          NOT NULL COMMENT '回复用户ID',
  username         VARCHAR(64)  NOT NULL COMMENT '回复时账号快照',
  real_name        VARCHAR(64)  NOT NULL COMMENT '回复时人员姓名快照',
  dept_name        VARCHAR(128) NULL COMMENT '回复时部门名称快照',
  role_names       VARCHAR(512) NULL COMMENT '回复时角色名称快照（多角色用顿号连接）',
  scope            VARCHAR(16)  NOT NULL DEFAULT 'public' COMMENT '回复范围：public公开 private非公开',
  content          TEXT         NOT NULL COMMENT '回复内容（提交后不可修改或删除）',
  created_at       DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP COMMENT '回复时间',
  KEY idx_announcement_reply_announcement (announcement_id, created_at),
  KEY idx_announcement_reply_user (user_id, created_at),
  KEY idx_announcement_reply_recipient (recipient_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='通知公告不可变追加回复（流水表，豁免更新审计字段）';

CREATE TABLE IF NOT EXISTS t_system_config (
  id                      INT AUTO_INCREMENT PRIMARY KEY,
  -- 公司信息
  logo_url                VARCHAR(512) NULL COMMENT 'Logo 相对路径 uploads/...',
  favicon_url             VARCHAR(512) NULL COMMENT '网站图标相对路径（支持 ico/png 等格式）',
  company_name            VARCHAR(128) NULL COMMENT '公司名称',
  system_name             VARCHAR(64)  NULL COMMENT '系统名称',
  contact_phone           VARCHAR(64)  NULL COMMENT '联系电话',
  company_address         VARCHAR(255) NULL COMMENT '公司地址',
  bank_account            VARCHAR(64)  NULL COMMENT '银行账号',
  tax_no                  VARCHAR(64)  NULL COMMENT '税号',
  copyright_info          VARCHAR(255) NULL COMMENT '版权信息',
  -- 登录页背景
  login_bg_url            VARCHAR(512) NULL COMMENT '登录页背景图相对路径',
  login_bg_set_as_default TINYINT      NOT NULL DEFAULT 0 COMMENT '是否设为默认背景：1是 0否',
  -- 业务字段开关（录入与展示开关，关掉不删除既有数据）
  color_field_enabled     TINYINT      NOT NULL DEFAULT 1 COMMENT '颜色字段启用开关：1启用 0停用（停用后全系统隐藏颜色的录入与展示，不删除既有数据）',
  customer_drawing_no_enabled TINYINT  NOT NULL DEFAULT 1 COMMENT '客户图号字段启用开关：1启用 0停用（停用后全系统隐藏客户图号的录入与展示，不删除既有数据）',
  customer_name_hidden TINYINT NOT NULL DEFAULT 0 COMMENT '不显示客户名称：0按原规则展示 1单客户栏显示客户代码',
  dull_stock_color_enabled TINYINT     NOT NULL DEFAULT 1 COMMENT '呆滞品颜色字段启用开关：1启用 0停用；**独立于 color_field_enabled**，只管呆滞品管理页的颜色列与建档弹窗',
  product_requirement_enabled TINYINT  NOT NULL DEFAULT 1 COMMENT '产品要求描述字段启用开关：1启用 0停用（停用后隐藏订单产品级「产品要求描述」的录入与展示，不删除既有数据）',
  default_date_filter_enabled TINYINT   NOT NULL DEFAULT 0 COMMENT '默认日期范围开关：1启用 0停用；停用时列表首次进入与重置均不带日期条件，启用时按页面口径加载半年范围',
  inch_to_mm              DECIMAL(6,3) NOT NULL DEFAULT 25.000 COMMENT '英寸换算系数：1 英寸 = N mm（我司口径 25，非国标 25.4）；仅影响之后的录入折算与寸视图显示，不重算已落库 mm',
  dimension_view_unit     VARCHAR(8)   NOT NULL DEFAULT 'mm' COMMENT '规格默认查看单位：mm毫米 inch寸；控制首页/订单跟踪台账/订单管理三页的初始视图与台账、总计划两个导出的规格列',
  delivery_template_default VARCHAR(32) NOT NULL DEFAULT 'generic' COMMENT '送货单默认模板编码：nsk耐斯克 jinggong精工 generic通用；客户资料未单独配置模板时用它',
  home_owed_scroll_speed TINYINT UNSIGNED NOT NULL DEFAULT 22 COMMENT '首页交期待办列表滚动速度（px/秒），允许 5~60，默认 22',
  home_outsource_scroll_speed TINYINT UNSIGNED NOT NULL DEFAULT 22 COMMENT '首页近期外发回厂列表滚动速度（px/秒），允许 5~60，默认 22',
  screen_overdue_scroll_speed TINYINT UNSIGNED NOT NULL DEFAULT 22 COMMENT '数据大屏逾期未发货列表滚动速度（px/秒），允许 5~60，默认 22',
  screen_outsource_scroll_speed TINYINT UNSIGNED NOT NULL DEFAULT 22 COMMENT '数据大屏近期外发回厂列表滚动速度（px/秒），允许 5~60，默认 22',
  changelog_scroll_speed TINYINT UNSIGNED NOT NULL DEFAULT 22 COMMENT '系统更新日志弹窗自动滚动速度（px/秒），允许 5~60，默认 22',
  order_edit_roles VARCHAR(255) NOT NULL DEFAULT 'BUS_MGR' COMMENT '订单修改主管角色：角色编码逗号分隔；订单只允许创建人与这些角色的用户修改/删除（管理员与超级管理员均不例外，主管受数据范围约束），缺省 BUS_MGR 业务经理',
  order_editor_user_id INT NULL COMMENT '指定的订单维护账号ID，NULL 表示未指定',
  outsource_edit_roles VARCHAR(255) NOT NULL DEFAULT 'PLN_MGR' COMMENT '外发回厂记录修改主管角色：角色编码逗号分隔；只允许创建人与这些角色的用户修改/删除（管理员与超级管理员均不例外，主管受数据范围约束），缺省 PLN_MGR 计划经理',
  assembly_edit_roles VARCHAR(255) NOT NULL DEFAULT 'PLN_MGR,PROD_MGR' COMMENT '装配批次修改主管角色：角色编码逗号分隔；只允许创建人与这些角色的用户修改/删除（管理员与超级管理员均不例外，主管受数据范围约束），缺省 PLN_MGR 计划经理、PROD_MGR 生产经理',
  finished_edit_roles VARCHAR(255) NOT NULL DEFAULT 'PLN_MGR' COMMENT '成品出入库单修改主管角色：角色编码逗号分隔；草稿的编辑/作废/确认只允许创建人与这些角色的用户（管理员与超级管理员均不例外，主管受数据范围约束），缺省 PLN_MGR 计划经理',
  screen_key_hash CHAR(64) NULL COMMENT '数据大屏免登录访问码的 SHA-256 摘要（十六进制）；NULL=免登录访问关闭，明文不落库',
  -- 元数据
  updated_by              INT          NULL COMMENT '最后更新人ID',
  updater_name            VARCHAR(64)  NULL COMMENT '最后更新人姓名快照',
  created_at              DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP COMMENT '创建时间',
  updated_at              DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  KEY idx_singleton (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='系统配置表(单行)';

-- ========== M3 外发件回厂记录（设计文档 §4.3）==========
-- 2026-08-10 两轮简化定型：先取消「发出」环节，再取消发坯单本身。
-- 现在只有一张流水表：货回厂时录一条，记「哪个部件组、谁做的、什么时候回、回了多少」。
-- 无单据号（不采番，同装配批次属轻量记账行 §4.7）、无状态列（记录存在即已回厂）、
-- 不登记计划回厂时间（业务不跟踪还在外面的货）。
CREATE TABLE IF NOT EXISTS t_outsource_part (
  id                  INT AUTO_INCREMENT PRIMARY KEY,
  order_id            INT           NOT NULL COMMENT '冗余订单ID（订单下游引用探测按此列）',
  order_product_id    INT           NOT NULL COMMENT '冗余订单产品行ID',
  order_part_group_id INT           NOT NULL COMMENT '锚点：订单部件组（跟踪/台账粒度）',
  side                VARCHAR(16)   NOT NULL DEFAULT '' COMMENT '边别：卡口外轨/内轨为left左/right右；中轨及非卡口为空串；存量未分边记录也为空串',
  order_no            VARCHAR(32)   NULL COMMENT '订单号快照',
  customer_name       VARCHAR(128)  NULL COMMENT '客户名称快照',
  production_no       VARCHAR(64)   NULL COMMENT '生产单号快照（自订单 t_order.production_no）',
  item_no             VARCHAR(64)   NULL COMMENT '产品代码快照（自订单产品行）',
  product_name        VARCHAR(128)  NULL COMMENT '产品名称快照（自订单产品行）',
  product_model       VARCHAR(128)  NULL COMMENT '产品型号快照（自部件组 = 货号+产品类型组合+组后缀，如 45#缓冲外中轨）',
  dimension_text      VARCHAR(64)   NULL COMMENT '规格展示快照（如 350mm）',
  cycle_code          VARCHAR(64)   NULL COMMENT '周期码快照（自部件行追溯码）',
  order_qty           INT           NOT NULL DEFAULT 0 COMMENT '订单数量快照（产品行原始录入口径，配合 unit 看）',
  unit                VARCHAR(16)   NULL COMMENT '订单单位快照：set套 piece支（1套=2支）',
  drawing_no          VARCHAR(128)  NULL COMMENT '生产图号快照（自部件组）',
  material_thickness  VARCHAR(32)   NULL COMMENT '材料厚度快照（自部件组）',
  processor_name      VARCHAR(128)  NOT NULL COMMENT '加工商（外协厂）',
  surface_type        VARCHAR(32)   NULL COMMENT '表面处理（字典 surface_type）：自订单带出，可改；保留值 none 不外发',
  color               VARCHAR(64)   NULL COMMENT '颜色：自订单带出，可改',
  back_date           DATE          NOT NULL COMMENT '实际回厂日期（必填——记录存在即代表已回厂）',
  return_weight       DECIMAL(10,2) NOT NULL DEFAULT 0 COMMENT '回厂重量（kg）',
  unit_weight         DECIMAL(10,4) NOT NULL DEFAULT 0 COMMENT '单重（kg/支）：默认自部件信息 t_material.unit_weight 带出，可改',
  return_qty          INT           NOT NULL DEFAULT 0 COMMENT '回厂数量（支）= 回厂重量 ÷ 单重 四舍五入，允许人工微调',
  remark              VARCHAR(255)  NULL COMMENT '备注',
  creator_id          INT           NULL COMMENT '创建人ID',
  creator_name        VARCHAR(64)   NULL COMMENT '创建人姓名快照',
  updated_by          INT           NULL COMMENT '最后更新人ID',
  updater_name        VARCHAR(64)   NULL COMMENT '最后更新人姓名快照',
  created_at          DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at          DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  KEY idx_order (order_id),
  KEY idx_part_group (order_part_group_id),
  KEY idx_product (order_product_id),
  KEY idx_part_group_side (order_part_group_id, side),
  KEY idx_processor (processor_name),
  KEY idx_back_date (back_date)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='外发件回厂记录（一行=一次回厂；无单据号、无状态）';

-- 装配批次（设计文档 §3.4 / §4.4）：按订单**产品行** + 边别录多批装配
-- 装配的动作是把各部件组装成整套滑轨，本就是产品级活动，故 2026-08-10 起锚产品行
-- 「实际完成时间已填」即视为该批完成，其数量参与成品入库闸门（§4.5 / §7.13~7.15）
-- 轻量记账行，不采番、无单据号（§4.7）
CREATE TABLE IF NOT EXISTS t_assembly_batch (
  id                  INT AUTO_INCREMENT PRIMARY KEY,
  order_id            INT          NOT NULL COMMENT '冗余订单ID（订单下游引用探测按此列）',
  order_product_id    INT          NOT NULL COMMENT '锚点：订单产品行（排产/台账粒度）',
  side                VARCHAR(16)  NOT NULL DEFAULT '' COMMENT '边别：含卡口组合 left左 right右，其余空串；入库闸门按 side 分别核算，左右不串量',
  workshop            VARCHAR(32)  NULL COMMENT '装配车间（字典 assembly_workshop：装一~装九）；批次录入时指定，订单环节不再预设计划车间',
  plan_start_date     DATE         NULL COMMENT '计划开始时间（计划员录入的预计开工日；纯计划属性，不参与入库闸门）',
  plan_date           DATE         NULL COMMENT '计划完成时间（计划员录入的预计完工日；与 plan_start_date 组成预计装配区间）',
  actual_date         DATE         NULL COMMENT '实际完成时间：NULL=计划中，非空=已完成（该批数量计入可入库量）',
  qty                 INT          NOT NULL DEFAULT 0 COMMENT '装配数量（支）',
  status              TINYINT      NOT NULL DEFAULT 1 COMMENT '状态：1计划中 2已完成；派生自 actual_date（共享包 deriveAssemblyStatus 唯一赋值），落库值须与 actual_date 保持一致',
  order_no            VARCHAR(32)  NULL COMMENT '订单号快照',
  customer_name       VARCHAR(128) NULL COMMENT '客户名称快照',
  production_no       VARCHAR(64)  NULL COMMENT '生产单号快照（自订单 t_order.production_no；台账「订单编号」口径）',
  product_model       VARCHAR(128) NULL COMMENT '产品型号快照（自订单产品行 = 货号+产品类型组合，如 53#普通）',
  dimension_text      VARCHAR(64)  NULL COMMENT '规格展示快照（如 350mm）',
  remark              VARCHAR(255) NULL COMMENT '备注',
  creator_id          INT          NULL COMMENT '创建人ID',
  creator_name        VARCHAR(64)  NULL COMMENT '创建人姓名快照',
  updated_by          INT          NULL COMMENT '最后更新人ID',
  updater_name        VARCHAR(64)  NULL COMMENT '最后更新人姓名快照',
  created_at          DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at          DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  KEY idx_product_side (order_product_id, side),
  KEY idx_order (order_id),
  KEY idx_product (order_product_id),
  KEY idx_status (status),
  KEY idx_plan_start_date (plan_start_date),
  KEY idx_plan_date (plan_date),
  KEY idx_actual_date (actual_date)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='装配批次（锚定订单产品行+边别，一个产品可多批；已完成批次数量参与成品入库闸门）';

-- 成品出入库（设计文档 §3.3 / §4.5）：单据头 → 明细 → 余额 三表 + 红字冲销
-- 明细/余额锚定订单部件组 + 边别；余额只由单据确认与红字冲销驱动，禁止直接改数
CREATE TABLE IF NOT EXISTS t_finished_doc (
  id             INT AUTO_INCREMENT PRIMARY KEY,
  doc_no         VARCHAR(32)  NOT NULL COMMENT '单号：FGI入库 / FGO出库（含期初） / FGR红字冲销，经 NumberGeneratorService 采番',
  biz_type       VARCHAR(32)  NOT NULL COMMENT '业务类型：inbound生产入库 opening_balance期初 sale_outbound销售出库 reversal红字冲销',
  direction      TINYINT      NOT NULL COMMENT '方向：1入库 -1出库；红字单方向与被冲原单相反，聚合时按 direction×quantity 自然抵扣',
  doc_date       DATE         NOT NULL COMMENT '单据日期',
  work_team      VARCHAR(64)  NULL COMMENT '车间（字典 assembly_workshop 值；入库单可选，供追溯。2026-08-13 前为自由文本班组名，历史值原样保留）',
  machine_no     VARCHAR(64)  NULL COMMENT '机台号（已于 2026-08-13 停用录入，列保留供历史单据追溯）',
  origin_doc_id  INT          NULL COMMENT '红字冲销单指向被冲原单ID；非红字单为 NULL',
  status         TINYINT      NOT NULL DEFAULT 1 COMMENT '状态：1草稿 2已确认 9已作废（仅草稿可作废；已确认只可红字冲销，禁改禁删）',
  remark         VARCHAR(255) NULL COMMENT '备注',
  creator_id     INT          NULL COMMENT '创建人ID',
  creator_name   VARCHAR(64)  NULL COMMENT '创建人姓名快照',
  updated_by     INT          NULL COMMENT '最后更新人ID',
  updater_name   VARCHAR(64)  NULL COMMENT '最后更新人姓名快照',
  created_at     DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at     DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uk_doc_no (doc_no),
  KEY idx_biz_type (biz_type),
  KEY idx_status (status),
  KEY idx_doc_date (doc_date),
  KEY idx_origin_doc (origin_doc_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='成品出入库单据头（含红字冲销）';

CREATE TABLE IF NOT EXISTS t_finished_item (
  id                  INT AUTO_INCREMENT PRIMARY KEY,
  doc_id              INT           NOT NULL COMMENT '所属单据',
  order_id            INT           NOT NULL DEFAULT 0 COMMENT '冗余订单ID（订单下游引用探测按此列）',
  order_product_id    INT           NOT NULL DEFAULT 0 COMMENT '锚点：订单产品行（跟踪/台账粒度）',
  order_no            VARCHAR(32)   NULL COMMENT '订单号快照',
  customer_name       VARCHAR(128)  NULL COMMENT '客户名称快照',
  production_no       VARCHAR(64)   NULL COMMENT '生产单号快照（自订单 t_order.production_no；台账「订单编号」口径）',
  item_no             VARCHAR(64)   NULL COMMENT '货号快照（如 53#）',
  product_name        VARCHAR(128)  NULL COMMENT '产品名称快照（自订单产品行）',
  product_model       VARCHAR(128)  NULL COMMENT '产品型号快照（货号+产品类型组合，如 53#普通）',
  product_type        VARCHAR(128)  NULL COMMENT '产品类型多选组合串快照（字典序逗号拼接，如 standard,self_lock）',
  group_type          VARCHAR(32)   NULL COMMENT '部件组类型（弃用，恒为 NULL：成品是整套滑轨、无组的概念；原仅「不挂订单的纯属性期初行」使用，该形态已于 2026-08-11 下线）',
  rail_section        VARCHAR(32)   NULL COMMENT '轨道节数快照：two_section二节轨 three_section三节轨',
  dimension_text      VARCHAR(64)   NULL COMMENT '规格展示快照（如 350mm）',
  dimension_mm        INT           NULL COMMENT '规格快照（mm 统一口径）',
  surface_type        VARCHAR(32)   NULL COMMENT '表面处理快照（字典 surface_type）',
  color               VARCHAR(64)   NULL COMMENT '颜色快照',
  side                VARCHAR(16)   NOT NULL DEFAULT '' COMMENT '边别：含卡口组合 left左 right右，其余空串；卡口产品按左右分行，左右不串量',
  batch_no            VARCHAR(64)   NOT NULL DEFAULT '' COMMENT '批次号（预留，默认空串）',
  quantity            INT           NOT NULL DEFAULT 0 COMMENT '数量（支），**恒为正**；出入方向由单头 direction 表达',
  origin_item_id      INT           NULL COMMENT '红字明细指向被冲原明细行ID；非红字为 NULL',
  remark              VARCHAR(255)  NULL COMMENT '备注',
  sort                INT           NOT NULL DEFAULT 0 COMMENT '行序',
  created_at          DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at          DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  KEY idx_doc (doc_id),
  KEY idx_order (order_id),
  KEY idx_product (order_product_id),
  KEY idx_origin_item (origin_item_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='成品出入库明细（锚定订单产品行+边别；数量恒正，方向看单头）';

CREATE TABLE IF NOT EXISTS t_finished_balance (
  id                  INT AUTO_INCREMENT PRIMARY KEY,
  order_id            INT           NOT NULL DEFAULT 0 COMMENT '冗余订单ID',
  order_product_id    INT           NOT NULL DEFAULT 0 COMMENT '锚点：订单产品行（跟踪/台账粒度）',
  item_no             VARCHAR(64)   NOT NULL DEFAULT '' COMMENT '货号（属性快照）',
  product_name        VARCHAR(128)  NOT NULL DEFAULT '' COMMENT '产品名称快照（自成品出入库明细）',
  product_model       VARCHAR(128)  NOT NULL DEFAULT '' COMMENT '产品型号（展示快照）',
  product_type        VARCHAR(128)  NOT NULL DEFAULT '' COMMENT '产品类型多选组合串（属性快照）',
  group_type          VARCHAR(32)   NOT NULL DEFAULT '' COMMENT '部件组类型（弃用，恒为空串：原仅纯属性期初行使用，该形态已于 2026-08-11 下线）',
  rail_section        VARCHAR(32)   NOT NULL DEFAULT '' COMMENT '轨道节数（属性快照）',
  dimension_mm        INT           NOT NULL DEFAULT 0 COMMENT '规格 mm（属性快照）',
  dimension_text      VARCHAR(64)   NOT NULL DEFAULT '' COMMENT '规格展示文本（展示快照）',
  surface_type        VARCHAR(32)   NOT NULL DEFAULT '' COMMENT '表面处理（属性快照，字典 surface_type）',
  color               VARCHAR(64)   NOT NULL DEFAULT '' COMMENT '颜色（属性快照）',
  side                VARCHAR(16)   NOT NULL DEFAULT '' COMMENT '边别：含卡口 left/right，其余空串',
  batch_no            VARCHAR(64)   NOT NULL DEFAULT '' COMMENT '批次号（预留，默认空串）',
  attr_key            VARCHAR(255)  NOT NULL DEFAULT '' COMMENT '预留：恒为空串（原用于「不挂订单的纯属性期初行」，该形态已于 2026-08-11 下线，改由呆滞品管理承载）；仍参与 uk_balance 唯一键',
  quantity            INT           NOT NULL DEFAULT 0 COMMENT '当前结存（支）；只由单据确认与红字冲销驱动，禁止直接改数',
  created_at          DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at          DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uk_balance (order_product_id, side, batch_no, attr_key),
  KEY idx_order (order_id),
  KEY idx_item_no (item_no)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='成品库存余额（订单产品行+边别+批次唯一）';

-- 部件台账（设计文档 §4.6）：属性锚定的独立参考台账 + 变动流水
-- V1 定位：仅「期初 + 手工调整留痕」，**不与外发/成品单据联动**（§2.1）
CREATE TABLE IF NOT EXISTS t_part_balance (
  id                 INT AUTO_INCREMENT PRIMARY KEY,
  part_type          VARCHAR(32)  NOT NULL DEFAULT '' COMMENT '部件：outer外轨 middle中轨 inner内轨',
  side               VARCHAR(16)  NOT NULL DEFAULT '' COMMENT '边别：left左 right右，非卡口空串',
  item_no            VARCHAR(64)  NOT NULL DEFAULT '' COMMENT '货号（如 53#）。注意：与 hb-mes 用物料代码不同，本项目按业务习惯改用货号',
  rail_section       VARCHAR(32)  NOT NULL DEFAULT '' COMMENT '轨道节数：two_section二节轨 three_section三节轨',
  product_type       VARCHAR(128) NOT NULL DEFAULT '' COMMENT '产品类型多选组合串（字典序逗号拼接，与产品行同一规范化口径）',
  material_thickness VARCHAR(32)  NOT NULL DEFAULT '' COMMENT '料厚（如 1.2×1.0×1.2 或单值 1.5）',
  dimension_mm       INT          NOT NULL DEFAULT 0 COMMENT '规格（mm 统一口径，1英寸=25mm）',
  quantity           INT          NOT NULL DEFAULT 0 COMMENT '台账余量（支）；只由期初录入与手工调整驱动，且每次变动必写 t_part_adjust 流水',
  remark             VARCHAR(255) NULL COMMENT '备注',
  creator_id         INT          NULL COMMENT '创建人ID',
  creator_name       VARCHAR(64)  NULL COMMENT '创建人姓名快照',
  updated_by         INT          NULL COMMENT '最后更新人ID',
  updater_name       VARCHAR(64)  NULL COMMENT '最后更新人姓名快照',
  created_at         DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at         DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  -- 7 维唯一键：全部 NOT NULL DEFAULT ''/0 兜底，规避 MySQL 唯一键多 NULL 不去重
  UNIQUE KEY uk_part_7dim (part_type, side, item_no, rail_section, product_type, material_thickness, dimension_mm),
  KEY idx_item_no (item_no),
  KEY idx_part_type (part_type)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='部件台账余量（7 维属性锚定；V1 为独立参考台账，不与单据联动）';

CREATE TABLE IF NOT EXISTS t_part_adjust (
  id                 INT AUTO_INCREMENT PRIMARY KEY,
  balance_id         INT          NOT NULL DEFAULT 0 COMMENT '对应余量行ID（便于按行下钻流水）',
  part_type          VARCHAR(32)  NOT NULL DEFAULT '' COMMENT '部件快照：outer外轨 middle中轨 inner内轨',
  side               VARCHAR(16)  NOT NULL DEFAULT '' COMMENT '边别快照：left左 right右，非卡口空串',
  item_no            VARCHAR(64)  NOT NULL DEFAULT '' COMMENT '货号快照',
  rail_section       VARCHAR(32)  NOT NULL DEFAULT '' COMMENT '轨道节数快照',
  product_type       VARCHAR(128) NOT NULL DEFAULT '' COMMENT '产品类型组合串快照',
  material_thickness VARCHAR(32)  NOT NULL DEFAULT '' COMMENT '料厚快照',
  dimension_mm       INT          NOT NULL DEFAULT 0 COMMENT '规格 mm 快照',
  source             VARCHAR(16)  NOT NULL DEFAULT 'manual' COMMENT '变动来源：opening期初录入 manual手工调整',
  delta              INT          NOT NULL DEFAULT 0 COMMENT '调整量（支）：正为增、负为减',
  quantity_after     INT          NOT NULL DEFAULT 0 COMMENT '本次调整后的余量（支），便于逐笔追溯不必重算',
  reason             VARCHAR(255) NOT NULL COMMENT '调整原因（必填，如盘盈盘亏/录错纠正/期初补录）',
  creator_id         INT          NULL COMMENT '操作人ID',
  creator_name       VARCHAR(64)  NULL COMMENT '操作人姓名快照',
  created_at         DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY idx_balance (balance_id),
  KEY idx_item_no (item_no),
  KEY idx_created_at (created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='部件台账变动流水（期初录入与手工调整共用；余量每次变动必留痕，禁止直接改数）';

-- 呆滞品管理（2026-08-11 由「成品期初（不挂订单）」拆分独立）：
-- 呆滞整品和部件按批次建档，跟踪期初、入库、出库和结存。
-- **独立台账**：与订单跟踪台账四数、成品库存完全不联动。
CREATE TABLE IF NOT EXISTS t_dull_stock (
  id             INT AUTO_INCREMENT PRIMARY KEY,
  item_no        VARCHAR(64)  NOT NULL DEFAULT '' COMMENT '货号（如 53#）',
  product_name   VARCHAR(128) NOT NULL DEFAULT '' COMMENT '产品名称（独立档案字段；不明确可为空）',
  customer_id    INT          NULL COMMENT '选择客户档案时记录的客户ID，历史或手填客户可为空',
  customer_name  VARCHAR(128) NOT NULL DEFAULT '' COMMENT '客户名称快照，可手填或留空，主数据改名不回写',
  product_part   VARCHAR(32)  NOT NULL DEFAULT '' COMMENT '产品部件：whole整品 inner内轨 middle中轨 outer外轨 outer_middle外中轨 outer_inner外内轨；可为空',
  production_no  VARCHAR(64)  NOT NULL DEFAULT '' COMMENT '生产单号（可选来源快照；不明确可为空；不校验订单是否存在）',
  product_model  VARCHAR(128) NOT NULL DEFAULT '' COMMENT '产品型号（未填时按 货号+产品类型组合 自动拼，共享包 formatProductModel）',
  product_type   VARCHAR(128) NOT NULL DEFAULT '' COMMENT '产品类型多选组合串（字典序逗号拼接，如 standard,self_lock）',
  rail_section   VARCHAR(32)  NOT NULL DEFAULT '' COMMENT '轨道节数：two_section二节轨 three_section三节轨',
  dimension_mm   INT          NOT NULL DEFAULT 0 COMMENT '规格（mm 统一口径，1英寸=25mm）',
  dimension_text VARCHAR(64)  NOT NULL DEFAULT '' COMMENT '规格展示文本（如 350mm）',
  material_thickness VARCHAR(32) NOT NULL DEFAULT '' COMMENT '料厚（如 2.00、1.2×1.0×1.2）',
  surface_type   VARCHAR(32)  NOT NULL DEFAULT '' COMMENT '表面处理（字典 surface_type）：none无 seal_paint封漆 electrophoresis电泳 spray喷涂 smooth_paint平滑漆…',
  color          VARCHAR(64)  NOT NULL DEFAULT '' COMMENT '颜色（字典 surface_color，允许手输新值）',
  side           VARCHAR(16)  NOT NULL DEFAULT '' COMMENT '边别：left左 right右，非卡口空串',
  unit           VARCHAR(16)  NOT NULL DEFAULT 'piece' COMMENT '数量单位：set套 piece支；本行四个数量列一律按本单位计，1套=2支；已有流水后不可改',
  filing_date    DATE         NOT NULL COMMENT '呆滞品建档日期（档案建立或纳入呆滞品台账的业务日期）',
  opening_qty    INT          NOT NULL DEFAULT 0 COMMENT '期初数：建档时的呆滞存量（单位见 unit）',
  inbound_qty    INT          NOT NULL DEFAULT 0 COMMENT '入库数：累计入库量 = Σ t_dull_stock_flow 入向流水；只由登记库存变动驱动，禁止直接改',
  outbound_qty   INT          NOT NULL DEFAULT 0 COMMENT '出库数：累计出库量 = Σ t_dull_stock_flow 出向流水；只由登记库存变动驱动，禁止直接改',
  balance_qty    INT          NOT NULL DEFAULT 0 COMMENT '结存数 = 期初数 + 入库数 − 出库数，不得为负',
  remark         VARCHAR(255) NULL COMMENT '备注',
  creator_id     INT          NULL COMMENT '创建人ID',
  creator_name   VARCHAR(64)  NULL COMMENT '创建人姓名快照',
  updated_by     INT          NULL COMMENT '最后更新人ID',
  updater_name   VARCHAR(64)  NULL COMMENT '最后更新人姓名快照',
  created_at     DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at     DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  KEY idx_item_no (item_no),
  KEY idx_customer (customer_name),
  KEY idx_production_no (production_no)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='呆滞品档案（独立台账，与订单跟踪台账/成品库存不联动；一行=一批呆滞货，刻意不设属性唯一键）';

CREATE TABLE IF NOT EXISTS t_dull_stock_flow (
  id            INT AUTO_INCREMENT PRIMARY KEY,
  dull_id       INT          NOT NULL COMMENT '所属呆滞品档案行',
  direction     TINYINT      NOT NULL COMMENT '方向：1入库 -1出库（与成品出入库 STOCK_DIRECTION 同口径）',
  flow_type     VARCHAR(32)  NOT NULL COMMENT '流水类型：customer_return客退 production_issue生产领料 production_inbound生产入库 shipment出货',
  quantity      INT          NOT NULL DEFAULT 0 COMMENT '本次数量，恒为正；方向由 flow_type 唯一推导并冗余在 direction（单位同档案行 unit）',
  flow_date     DATE         NOT NULL COMMENT '库存变动发生日期',
  reason        VARCHAR(255) NOT NULL COMMENT '可选说明；未填时取流水类型中文名',
  remark        VARCHAR(255) NULL COMMENT '备注',
  creator_id    INT          NULL COMMENT '操作人ID',
  creator_name  VARCHAR(64)  NULL COMMENT '操作人姓名快照',
  created_at    DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY idx_dull (dull_id),
  KEY idx_dull_flow_month (flow_date, flow_type)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='呆滞品库存变动流水（只增不改，录错可整条删除并同事务回滚累计数；变动后结存不落库，查询时按 id 正序累计推导）';

-- 针式打印纸型档案、发布版本与单据全局默认
CREATE TABLE IF NOT EXISTS t_print_profile (
  id                   INT AUTO_INCREMENT PRIMARY KEY,
  name                 VARCHAR(100) NOT NULL COMMENT '纸型名称',
  document_type        VARCHAR(32)  NOT NULL COMMENT '单据类型：delivery_note/inbound_note',
  status               TINYINT      NOT NULL DEFAULT 1,
  is_builtin           TINYINT      NOT NULL DEFAULT 0,
  draft_config         JSON         NOT NULL,
  published_version_id INT          NULL,
  creator_id           INT          NULL,
  creator_name         VARCHAR(64)  NULL,
  updated_by           INT          NULL,
  updater_name         VARCHAR(64)  NULL,
  created_at           DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at           DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uk_print_profile_type_name (document_type, name),
  KEY idx_print_profile_type_status (document_type, status)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='针式打印纸型档案';

CREATE TABLE IF NOT EXISTS t_print_profile_version (
  id             INT AUTO_INCREMENT PRIMARY KEY,
  profile_id     INT          NOT NULL,
  version_no     INT          NOT NULL,
  config_json    JSON         NOT NULL,
  publisher_id   INT          NULL,
  publisher_name VARCHAR(64)  NULL,
  published_at   DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uk_print_profile_version (profile_id, version_no),
  KEY idx_print_profile_version_profile (profile_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='针式打印纸型发布版本';

CREATE TABLE IF NOT EXISTS t_print_document_setting (
  id                 INT AUTO_INCREMENT PRIMARY KEY,
  document_type      VARCHAR(32) NOT NULL,
  default_profile_id INT         NOT NULL,
  updated_by         INT         NULL,
  updater_name       VARCHAR(64) NULL,
  updated_at         DATETIME    NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uk_print_document_setting_type (document_type),
  KEY idx_print_document_setting_profile (default_profile_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='单据全局默认纸型';

SET @continuous_delivery := JSON_OBJECT('schemaVersion',1,'mode','blank','paper',JSON_OBJECT('widthMm',241.3,'heightMm',140,'bodyWidthMm',218,'bodyHeightMm',140,'driverFormName','OMS 9.5x5.5','driverOrientation','portrait'),'margins',JSON_OBJECT('top',5,'right',5,'bottom',5,'left',5),'offset',JSON_OBJECT('x',0,'y',0),'style',JSON_OBJECT('fontScale',115,'borderWidthPt',0.75),'pagination',JSON_OBJECT('strategy','auto','rowsPerPage',50),'layout',JSON_OBJECT('snapMm',0.5,'elements',JSON_ARRAY()));
SET @a5_delivery := JSON_SET(@continuous_delivery, '$.paper.widthMm', 210, '$.paper.heightMm', 148, '$.paper.bodyWidthMm', 210, '$.paper.bodyHeightMm', 148, '$.paper.driverFormName', 'A5', '$.paper.driverOrientation', 'landscape', '$.style.fontScale', 100);
SET @continuous_inbound := JSON_SET(@continuous_delivery, '$.pagination.rowsPerPage', 7, '$.style.fontScale', 100);
SET @a5_inbound := JSON_SET(@continuous_inbound, '$.paper.widthMm', 210, '$.paper.heightMm', 148, '$.paper.bodyWidthMm', 210, '$.paper.bodyHeightMm', 148, '$.paper.driverFormName', 'A5', '$.paper.driverOrientation', 'landscape', '$.pagination.rowsPerPage', 8);
SET @a4_inbound := JSON_SET(@continuous_inbound, '$.paper.widthMm', 210, '$.paper.heightMm', 297, '$.paper.bodyWidthMm', 210, '$.paper.bodyHeightMm', 297, '$.paper.driverFormName', 'A4', '$.paper.driverOrientation', 'portrait', '$.pagination.rowsPerPage', 24);
-- 进纸宽 241.3mm，每侧预留 8mm 孔区及 5mm 空白，218mm 成品纸面内的左右边距各为 1.35mm。
SET @continuous_inbound := JSON_SET(@continuous_inbound, '$.offset.x', -10, '$.margins.left', 1.35, '$.margins.right', 1.35);
INSERT IGNORE INTO t_print_profile (name, document_type, status, is_builtin, draft_config, creator_name, updater_name) VALUES
('21.8×14cm 针式打印纸','delivery_note',1,1,@continuous_delivery,'系统内置','系统内置'),
('A5 打字纸（横向）','delivery_note',1,1,@a5_delivery,'系统内置','系统内置'),
('21.8×14cm 连续纸','inbound_note',1,1,@continuous_inbound,'系统内置','系统内置'),
('A5 横向','inbound_note',1,1,@a5_inbound,'系统内置','系统内置'),
('A4 打字纸（纵向）','inbound_note',1,1,@a4_inbound,'系统内置','系统内置');
INSERT IGNORE INTO t_print_profile_version (profile_id, version_no, config_json, publisher_name)
SELECT id, 1, draft_config, '系统内置' FROM t_print_profile WHERE is_builtin = 1;
UPDATE t_print_profile p JOIN t_print_profile_version v ON v.profile_id=p.id AND v.version_no=1
SET p.published_version_id=v.id WHERE p.published_version_id IS NULL AND p.is_builtin=1;
INSERT IGNORE INTO t_print_document_setting (document_type, default_profile_id, updater_name)
SELECT document_type,id,'系统内置' FROM t_print_profile
WHERE is_builtin=1 AND (
  (document_type='delivery_note' AND name='21.8×14cm 针式打印纸')
  OR (document_type='inbound_note' AND name='A4 打字纸（纵向）')
);

SET FOREIGN_KEY_CHECKS = 1;

-- =============================================================

-- =============================================================
-- 二、基础数据：客户资料 / 工艺信息
-- =============================================================

-- 客户资料（设计文档 §4.1.1）
CREATE TABLE IF NOT EXISTS t_customer (
  id               INT AUTO_INCREMENT PRIMARY KEY,
  customer_code    VARCHAR(64)  NOT NULL COMMENT '客户代码（唯一）',
  customer_name    VARCHAR(128) NOT NULL COMMENT '客户名称（可重复，一名多码）',
  contact_person   VARCHAR(64)  NULL COMMENT '联系人',
  contact_phone    VARCHAR(64)  NULL COMMENT '联系电话',
  salesman         VARCHAR(64)  NULL COMMENT '默认业务员',
  merchandiser     VARCHAR(64)  NULL COMMENT '默认跟单员',
  delivery_address VARCHAR(255) NULL COMMENT '默认交货地址',
  delivery_template VARCHAR(32) NULL COMMENT '送货单模板编码：nsk耐斯克 jinggong精工 generic通用；空=取系统配置的全局默认模板',
  status           TINYINT      NOT NULL DEFAULT 1 COMMENT '状态：1启用 0停用',
  remark           VARCHAR(255) NULL COMMENT '备注',
  creator_id       INT          NULL COMMENT '创建人ID',
  creator_name     VARCHAR(64)  NULL COMMENT '创建人姓名快照',
  updated_by       INT          NULL COMMENT '最后更新人ID',
  updater_name     VARCHAR(64)  NULL COMMENT '最后更新人姓名快照',
  created_at       DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at       DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uk_customer_code (customer_code),
  KEY idx_customer_name (customer_name)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='客户资料';

-- 供应商主数据（基础数据）：外发「加工商」等下拉的来源。
-- 业务流水只快照名称（t_outsource_part.processor_name），不存 supplier_id——
-- 遵循 §5.5 基础数据变更不回写历史单据，且下拉允许手输新值不挡录入。
CREATE TABLE IF NOT EXISTS t_supplier (
  id             INT AUTO_INCREMENT PRIMARY KEY,
  supplier_code  VARCHAR(64)  NOT NULL COMMENT '供应商编码（唯一）',
  supplier_name  VARCHAR(128) NOT NULL COMMENT '供应商名称（可重复，编码才是唯一业务键）',
  contact_person VARCHAR(64)  NULL COMMENT '联系人',
  contact_phone  VARCHAR(64)  NULL COMMENT '联系电话',
  address        VARCHAR(255) NULL COMMENT '地址',
  sort           INT          NOT NULL DEFAULT 0 COMMENT '排序（越小越靠前，控制下拉顺序）',
  status         TINYINT      NOT NULL DEFAULT 1 COMMENT '状态：1启用 0停用（停用后不进下拉，历史记录不受影响）',
  remark         VARCHAR(255) NULL COMMENT '备注',
  creator_id     INT          NULL COMMENT '创建人ID',
  creator_name   VARCHAR(64)  NULL COMMENT '创建人姓名快照',
  updated_by     INT          NULL COMMENT '最后更新人ID',
  updater_name   VARCHAR(64)  NULL COMMENT '最后更新人姓名快照',
  created_at     DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at     DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uk_supplier_code (supplier_code),
  KEY idx_supplier_name (supplier_name),
  KEY idx_status (status)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='供应商主数据（基础数据；外发加工商等下拉来源）';

-- 人事档案（HR；可读部门树；V1 暂不向业务模块对外供数）
CREATE TABLE IF NOT EXISTS t_employee (
  id                 INT AUTO_INCREMENT PRIMARY KEY,
  emp_no             VARCHAR(32)  NOT NULL COMMENT '员工编号（全库唯一，新增时由系统按编码规则自动生成：2位厂区+2位年份标识+3位部门+3位流水号，非正式人员带 S/L 前缀）',
  plant_code         VARCHAR(2)   NULL COMMENT '厂区编码（员工编号第1-2位）：01总厂 02一号分厂 03二号分厂',
  emp_name           VARCHAR(64)  NOT NULL COMMENT '姓名',
  gender             TINYINT      NOT NULL DEFAULT 0 COMMENT '性别：0未知 1男 2女',
  id_card            VARCHAR(18)  NULL COMMENT '身份证号',
  birth_date         DATE         NULL COMMENT '出生日期（可由身份证带出）',
  phone              VARCHAR(32)  NULL COMMENT '联系方式',
  address            VARCHAR(255) NULL COMMENT '住址',
  emergency_contact  VARCHAR(64)  NULL COMMENT '紧急联系人（如：张三 138xxxx）',
  native_place       VARCHAR(64)  NULL COMMENT '籍贯',
  ethnicity          VARCHAR(32)  NULL COMMENT '民族',
  marital_status     VARCHAR(32)  NULL COMMENT '婚姻状况（字典 marital_status）',
  political_status   VARCHAR(32)  NULL COMMENT '政治面貌（字典 political_status）',
  education          VARCHAR(32)  NULL COMMENT '学历（字典 education）',
  education_type     VARCHAR(16)  NULL COMMENT '学历类型：full_time全日制 part_time非全日制',
  major              VARCHAR(64)  NULL COMMENT '专业',
  graduate_school    VARCHAR(128) NULL COMMENT '最终毕业院校',
  graduate_date      DATE         NULL COMMENT '毕业时间（存当月首日，界面按月录入）',
  emp_type           VARCHAR(32)  NOT NULL COMMENT '用工属性：formal正式工 temp临时工 dispatch派遣工 apprentice学徒（字典 emp_type）',
  hire_date          DATE         NULL COMMENT '入职日期',
  probation_months   TINYINT      NULL COMMENT '试用期（月），空或0=无试用期',
  contract_end_date  DATE         NULL COMMENT '合同到期日',
  job_status         TINYINT      NOT NULL DEFAULT 1 COMMENT '在职状态：1在职 2离职',
  leave_date         DATE         NULL COMMENT '离职日期（离职时必填）',
  leave_reason       VARCHAR(255) NULL COMMENT '离职原因',
  dept_id            INT          NULL COMMENT '所属车间/组织（t_department.id，可读部门树）',
  team_group         VARCHAR(64)  NULL COMMENT '班组（自由文本）',
  position_id        INT          NULL COMMENT '岗位（t_position.id）',
  supervisor_id      INT          NULL COMMENT '直属车间主管（本表 id）',
  status             TINYINT      NOT NULL DEFAULT 1 COMMENT '档案启停：1启用 0停用（离职时自动置0）',
  remark             VARCHAR(255) NULL COMMENT '备注',
  creator_id         INT          NULL COMMENT '创建人ID',
  creator_name       VARCHAR(64)  NULL COMMENT '创建人姓名快照',
  updated_by         INT          NULL COMMENT '最后更新人ID',
  updater_name       VARCHAR(64)  NULL COMMENT '最后更新人姓名快照',
  created_at         DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at         DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uk_emp_no (emp_no),
  UNIQUE KEY uk_id_card (id_card),
  KEY idx_dept (dept_id),
  KEY idx_job_status (job_status),
  KEY idx_supervisor (supervisor_id),
  KEY idx_position (position_id),
  KEY idx_status (status)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='人事档案（HR；暂不对外供数）';

-- 岗位主数据（基础数据，2026-08-11 由字典 hr_position 升级）
-- 被员工引用后禁止删除（§5.5），下线用「停用」
CREATE TABLE IF NOT EXISTS t_position (
  id             INT AUTO_INCREMENT PRIMARY KEY,
  position_code  VARCHAR(64)  NOT NULL COMMENT '岗位编码（唯一业务键）',
  position_name  VARCHAR(64)  NOT NULL COMMENT '岗位名称（可重复，编码才是唯一业务键；不同部门可有同名岗位）',
  dept_id        INT          NULL COMMENT '所属部门（t_department.id）；空=通用岗位，不限部门',
  position_nature VARCHAR(16) NOT NULL DEFAULT 'normal' COMMENT '岗位性质：normal普通岗 manager管理岗 tech技术岗',
  job_level_id   INT          NULL COMMENT '职级（t_job_level.id）',
  headcount      INT          NULL COMMENT '编制人数；空=不限编（列表用它与在岗人数对照，超编标红）',
  sort           INT          NOT NULL DEFAULT 0 COMMENT '排序（越小越靠前，控制下拉顺序）',
  status         TINYINT      NOT NULL DEFAULT 1 COMMENT '状态：1启用 0停用（停用后不进下拉，已引用它的员工不受影响）',
  remark         VARCHAR(255) NULL COMMENT '备注',
  creator_id     INT          NULL COMMENT '创建人ID',
  creator_name   VARCHAR(64)  NULL COMMENT '创建人姓名快照',
  updated_by     INT          NULL COMMENT '最后更新人ID',
  updater_name   VARCHAR(64)  NULL COMMENT '最后更新人姓名快照',
  created_at     DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at     DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uk_position_code (position_code),
  KEY idx_dept (dept_id),
  KEY idx_job_level (job_level_id),
  KEY idx_status (status)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='岗位主数据（基础数据；被员工引用后禁止删除，下线用停用）';

-- 职级主数据（基础数据，2026-08-12 由字典 job_level 升级）
-- 职级是「**本序列内的等级**」而非岗位名称：质检员分初/中/高级，工程师分助理/工程师/高级/资深。
-- 之所以不用字典：序列归属得靠 t_dict.parent_value 手填「上级键值」，通用字典页面极易填错。
CREATE TABLE IF NOT EXISTS t_job_level (
  id              INT AUTO_INCREMENT PRIMARY KEY,
  level_name      VARCHAR(64)  NOT NULL COMMENT '职级名称（如 主管级 / 工程师 / 初级）',
  position_nature VARCHAR(16)  NOT NULL DEFAULT 'normal' COMMENT '所属序列 = 岗位性质：normal普通岗 manager管理岗 tech技术岗',
  level_rank      INT          NOT NULL DEFAULT 0 COMMENT '序列内等级高低（越大越高，供排序与日后挂薪资带宽）',
  sort            INT          NOT NULL DEFAULT 0 COMMENT '排序（越小越靠前，控制下拉顺序）',
  status          TINYINT      NOT NULL DEFAULT 1 COMMENT '状态：1启用 0停用（停用后不进下拉，已引用它的岗位不受影响）',
  remark          VARCHAR(255) NULL COMMENT '备注',
  creator_id      INT          NULL COMMENT '创建人ID',
  creator_name    VARCHAR(64)  NULL COMMENT '创建人姓名快照',
  updated_by      INT          NULL COMMENT '最后更新人ID',
  updater_name    VARCHAR(64)  NULL COMMENT '最后更新人姓名快照',
  created_at      DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at      DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uk_level_name_nature (position_nature, level_name),
  KEY idx_nature (position_nature),
  KEY idx_status (status)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='职级主数据（按岗位性质分序列，序列内分等级；被岗位引用后禁止删除）';

-- 工艺信息（设计文档 §4.1.3；订单按生产图号匹配自动带入，引用为快照不回写）
CREATE TABLE IF NOT EXISTS t_process_info (
  id                    INT AUTO_INCREMENT PRIMARY KEY,
  drawing_no            VARCHAR(128) NOT NULL COMMENT '生产图号（唯一，匹配键）',
  drawing_version       VARCHAR(32)  NULL COMMENT '版本号',
  customer_id           INT          NULL COMMENT '客户ID',
  customer_name         VARCHAR(128) NULL COMMENT '客户名称',
  product_name          VARCHAR(128) NULL COMMENT '产品名称',
  machines              VARCHAR(128) NULL COMMENT '生产机台-薄料/通用（多值逗号存储，如 362,363,364；无厚薄之分时填此列）',
  machines_thick        VARCHAR(128) NULL COMMENT '生产机台-厚料（多值逗号存储，如 82,80,81）',
  length_req_outer      VARCHAR(128) NULL COMMENT '长度要求-外轨',
  length_req_middle     VARCHAR(128) NULL COMMENT '长度要求-中轨',
  length_req_inner      VARCHAR(128) NULL COMMENT '长度要求-内轨',
  special_req_outer     VARCHAR(255) NULL COMMENT '特殊要求-外轨',
  special_req_middle    VARCHAR(255) NULL COMMENT '特殊要求-中轨',
  special_req_inner     VARCHAR(255) NULL COMMENT '特殊要求-内轨',
  billing_note_outer    VARCHAR(255) NULL COMMENT '开单注明-外轨',
  billing_note_middle   VARCHAR(255) NULL COMMENT '开单注明-中轨',
  billing_note_inner    VARCHAR(255) NULL COMMENT '开单注明-内轨',
  mold_no_outer         VARCHAR(64)  NULL COMMENT '模具编号-外轨',
  mold_no_middle        VARCHAR(64)  NULL COMMENT '模具编号-中轨',
  mold_no_inner         VARCHAR(64)  NULL COMMENT '模具编号-内轨',
  process_update_note   TEXT         NULL COMMENT '工艺更新说明',
  process_update_images VARCHAR(512) NULL COMMENT '工艺更新附图（多图URL JSON数组）',
  review_opinion        TEXT         NULL COMMENT '审核意见（产品级，文字）',
  review_images         VARCHAR(512) NULL COMMENT '审核意见截图（多图URL JSON数组，可传领导聊天记录截图）',
  reviewer              VARCHAR(64)  NULL COMMENT '审核人（产品级）',
  review_date           DATE         NULL COMMENT '审核日期（产品级）',
  remark                VARCHAR(255) NULL COMMENT '备注',
  creator_id            INT          NULL COMMENT '创建人ID',
  creator_name          VARCHAR(64)  NULL COMMENT '创建人姓名快照',
  updated_by            INT          NULL COMMENT '最后更新人ID',
  updater_name          VARCHAR(64)  NULL COMMENT '最后更新人姓名快照',
  created_at            DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at            DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uk_drawing_no (drawing_no)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='工艺信息';

-- 工艺信息修改履历（新增/修改，产品级+部件级粒度）
CREATE TABLE IF NOT EXISTS t_process_info_history (
  id              INT AUTO_INCREMENT PRIMARY KEY,
  process_info_id INT          NOT NULL COMMENT '工艺记录ID（记录删除时履历级联删除）',
  drawing_no      VARCHAR(128) NOT NULL COMMENT '生产图号快照',
  action          VARCHAR(16)  NOT NULL COMMENT '动作：create新增 update修改 import导入更新',
  changes         TEXT         NULL COMMENT '变更明细 JSON 数组：[{field,label,scope,old,new}]；scope：product产品级/outer外轨/middle中轨/inner内轨',
  operator_id     INT          NULL COMMENT '操作人ID',
  operator_name   VARCHAR(64)  NULL COMMENT '操作人姓名快照',
  created_at      DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP COMMENT '操作时间',
  KEY idx_process (process_info_id),
  KEY idx_drawing (drawing_no)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='工艺信息修改履历（新增/修改，产品级+部件级粒度）';

-- 生产 BOM（表头 + 明细；同生产图号允许多版本）
CREATE TABLE IF NOT EXISTS t_production_bom (
  id              INT AUTO_INCREMENT PRIMARY KEY,
  process_info_id INT          NULL COMMENT '关联开单信息ID（可空）',
  drawing_no      VARCHAR(128) NOT NULL COMMENT '生产图号',
  customer_id     INT          NULL COMMENT '关联客户ID（可空）',
  customer_name   VARCHAR(128) NULL COMMENT '客户名称快照',
  product_name    VARCHAR(128) NOT NULL COMMENT '产品/BOM名称',
  version         VARCHAR(32)  NOT NULL COMMENT 'BOM版本号（文本，如1.0）',
  prepared_by     VARCHAR(64)  NOT NULL COMMENT '制表人',
  prepared_date   DATE         NOT NULL COMMENT '制表日期',
  creator_id      INT          NULL COMMENT '创建人ID',
  creator_name    VARCHAR(64)  NULL COMMENT '创建人姓名快照',
  updated_by      INT          NULL COMMENT '最后更新人ID',
  updater_name    VARCHAR(64)  NULL COMMENT '最后更新人姓名快照',
  created_at      DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at      DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uk_production_bom_drawing_version (drawing_no, version),
  KEY idx_production_bom_process (process_info_id),
  KEY idx_production_bom_customer (customer_id),
  KEY idx_production_bom_updated (updated_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='生产BOM表头（同生产图号多版本）';

CREATE TABLE IF NOT EXISTS t_production_bom_item (
  id                    INT AUTO_INCREMENT PRIMARY KEY,
  bom_id                INT            NOT NULL COMMENT '生产BOM表头ID',
  material_id           INT            NULL COMMENT '关联部件ID（可空）',
  item_name             VARCHAR(128)   NOT NULL COMMENT '零件名称',
  item_code             VARCHAR(128)   NULL COMMENT '图号（编号）',
  spec                  VARCHAR(128)   NULL COMMENT '规格',
  quantity_per_set      DECIMAL(14,4)  NULL COMMENT '数量/套（整套总用量）',
  quantity_unit         VARCHAR(16)    NOT NULL DEFAULT 'PCS' COMMENT '数量单位',
  split_left_right      TINYINT        NOT NULL DEFAULT 0 COMMENT '是否分左右：0否1是',
  material_thickness    VARCHAR(32)    NULL COMMENT '材料厚度',
  unit_consumption      DECIMAL(14,6)  NULL COMMENT '单耗kg/支',
  surface_treatment     VARCHAR(64)    NULL COMMENT '表面处理（文本快照）',
  sheet_material        VARCHAR(64)    NULL COMMENT '材质',
  supplier_id           INT            NULL COMMENT '关联供应商ID（可空）',
  supplier_name         VARCHAR(128)   NULL COMMENT '供应商名称快照',
  remark                VARCHAR(255)   NULL COMMENT '备注',
  sort                  INT            NOT NULL DEFAULT 0 COMMENT '行序',
  KEY idx_production_bom_item_bom (bom_id),
  KEY idx_production_bom_item_material (material_id),
  KEY idx_production_bom_item_code (item_code),
  KEY idx_production_bom_item_supplier (supplier_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='生产BOM物料明细';

-- =============================================================
-- 四、设备管理
-- =============================================================

-- 设备信息（设备适产记录——机台适合生产的产品/部件及用料）
CREATE TABLE IF NOT EXISTS t_equipment_info (
  id               INT AUTO_INCREMENT PRIMARY KEY,
  machine_no       VARCHAR(32)  NOT NULL COMMENT '机台号（如 89、362）',
  product_model    VARCHAR(128) NULL COMMENT '产品型号（如 45#缓冲滑轨）',
  part_type        VARCHAR(32)  NULL COMMENT '部件（字典 part_type）：outer外轨 middle中轨 inner内轨',
  mechanic         VARCHAR(64)  NULL COMMENT '机修员',
  material_spec    VARCHAR(128) NULL COMMENT '用料规格（如 卷料 65×1.2）',
  drawing_no       VARCHAR(128) NULL COMMENT '图号',
  common_thickness VARCHAR(64)  NULL COMMENT '常用料厚（如 1.2 / 1.2×1.0×1.2）',
  remark           VARCHAR(255) NULL COMMENT '备注',
  creator_id       INT          NULL COMMENT '创建人ID',
  creator_name     VARCHAR(64)  NULL COMMENT '创建人姓名快照',
  updated_by       INT          NULL COMMENT '最后更新人ID',
  updater_name     VARCHAR(64)  NULL COMMENT '最后更新人姓名快照',
  created_at       DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at       DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  KEY idx_machine_no (machine_no),
  KEY idx_drawing_no (drawing_no)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='设备信息（设备适产记录）';

SET FOREIGN_KEY_CHECKS = 1;

-- 库存盘点
CREATE TABLE IF NOT EXISTS t_stocktake_settings (
  id TINYINT NOT NULL PRIMARY KEY COMMENT '配置行，固定为 1',
  movement_policy VARCHAR(16) NOT NULL DEFAULT 'freeze' COMMENT '收发方式：freeze冻结 recount变动重盘 cutoff截止对账',
  separate_recount TINYINT NOT NULL DEFAULT 0 COMMENT '复盘规则：0允许同人 1要求换人'
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='库存盘点设置';

INSERT IGNORE INTO t_stocktake_settings (id) VALUES (1);

CREATE TABLE IF NOT EXISTS t_stocktake_guard (
  ledger VARCHAR(12) NOT NULL PRIMARY KEY COMMENT '台账：finished成品 part部件 dull呆滞品 unassigned无订单成品'
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='盘点范围与普通库存写入的事务锁';

INSERT IGNORE INTO t_stocktake_guard (ledger) VALUES ('finished'), ('part'), ('dull'), ('unassigned'), ('assembly');

CREATE TABLE IF NOT EXISTS t_stocktake_shutdown (
  id INT NOT NULL AUTO_INCREMENT PRIMARY KEY COMMENT '停产盘点批次 ID',
  reason VARCHAR(255) NOT NULL COMMENT '停产盘点原因',
  started_at DATETIME(6) NOT NULL COMMENT '统一记录账面库存及冻结时间',
  started_by INT NOT NULL COMMENT '发起人 ID',
  started_by_name VARCHAR(64) NOT NULL COMMENT '发起人姓名快照',
  resumed_at DATETIME(6) NULL COMMENT '统一解冻时间',
  resumed_by INT NULL COMMENT '解冻人 ID',
  resumed_by_name VARCHAR(64) NULL COMMENT '复工经办人姓名快照',
  closed_at DATETIME(6) NULL COMMENT '停产盘点批次结案时间',
  closed_by INT NULL COMMENT '结案经办人 ID',
  closed_by_name VARCHAR(64) NULL COMMENT '结案经办人姓名快照',
  deleted_task_count TINYINT UNSIGNED NOT NULL DEFAULT 0 COMMENT '已删除的未录数取消单数量（张）',
  active_slot TINYINT GENERATED ALWAYS AS (IF(closed_at IS NULL, 1, NULL)) STORED COMMENT '未结案批次唯一占位',
  UNIQUE KEY uk_stocktake_shutdown_active (active_slot)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='停产盘点批次';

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
  shutdown_id INT NULL COMMENT '停产盘点批次 ID',
  UNIQUE KEY uk_stocktake_doc_no (doc_no),
  UNIQUE KEY uk_stocktake_shutdown_ledger (shutdown_id, ledger),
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
