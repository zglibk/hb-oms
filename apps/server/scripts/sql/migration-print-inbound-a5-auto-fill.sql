-- A5 横向入库单沿用送货单的实测高度分页，纠正旧内置纸型的 8 行上限。
-- 仅为仍使用旧上限的内置空白纸自动分页档案追加发布版本，保留历史版本及人工设定的上限。

DROP TEMPORARY TABLE IF EXISTS tmp_inbound_a5_auto_fill;
CREATE TEMPORARY TABLE tmp_inbound_a5_auto_fill (
  profile_id        INT PRIMARY KEY,
  source_version_id INT NOT NULL,
  next_version_no   INT NOT NULL
);

SET @inbound_a5_legacy := JSON_OBJECT(
  'mode', 'blank',
  'paper', JSON_OBJECT('widthMm', 210, 'heightMm', 148),
  'pagination', JSON_OBJECT('strategy', 'auto', 'rowsPerPage', 8)
);

START TRANSACTION;

INSERT INTO tmp_inbound_a5_auto_fill (profile_id, source_version_id, next_version_no)
SELECT p.id, v.id,
       (SELECT MAX(x.version_no) + 1 FROM t_print_profile_version x WHERE x.profile_id = p.id)
FROM t_print_profile p
JOIN t_print_profile_version v ON v.id = p.published_version_id AND v.profile_id = p.id
WHERE p.document_type = 'inbound_note'
  AND p.is_builtin = 1
  AND p.name IN ('A5 横向', 'A5 打字纸', 'A5 打字纸（横向）')
  AND JSON_CONTAINS(v.config_json, @inbound_a5_legacy)
  AND NOT EXISTS (
    SELECT 1 FROM t_print_profile_version m
    WHERE m.profile_id = p.id AND m.publisher_name = '系统迁移·入库A5自动分页'
  );

INSERT INTO t_print_profile_version (profile_id, version_no, config_json, publisher_name)
SELECT f.profile_id, f.next_version_no,
       JSON_SET(v.config_json, '$.pagination.rowsPerPage', 50),
       '系统迁移·入库A5自动分页'
FROM tmp_inbound_a5_auto_fill f
JOIN t_print_profile_version v ON v.id = f.source_version_id;

UPDATE t_print_profile p
JOIN tmp_inbound_a5_auto_fill f ON f.profile_id = p.id AND f.source_version_id = p.published_version_id
JOIN t_print_profile_version v ON v.profile_id = f.profile_id AND v.version_no = f.next_version_no
SET p.published_version_id = v.id,
    p.draft_config = CASE WHEN JSON_CONTAINS(p.draft_config, @inbound_a5_legacy)
      THEN JSON_SET(p.draft_config, '$.pagination.rowsPerPage', 50)
      ELSE p.draft_config END,
    p.updater_name = '系统迁移';

COMMIT;

DROP TEMPORARY TABLE tmp_inbound_a5_auto_fill;
