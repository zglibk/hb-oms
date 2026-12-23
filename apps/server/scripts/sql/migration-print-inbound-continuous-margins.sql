-- 按 241.3mm 进纸宽，每侧预留 8mm 孔区及 5mm 空白，表宽为 215.3mm。
-- 换算到 218mm 成品纸面内的左右边距各为 1.35mm，继续使用已校准的 X 偏移。
DROP TEMPORARY TABLE IF EXISTS tmp_inbound_continuous_margins;
CREATE TEMPORARY TABLE tmp_inbound_continuous_margins (
  profile_id        INT PRIMARY KEY,
  source_version_id INT NOT NULL,
  next_version_no   INT NOT NULL
);

SET @inbound_continuous_previous_margins := JSON_OBJECT(
  'mode', 'blank',
  'paper', JSON_OBJECT('heightMm', 140),
  'margins', JSON_OBJECT('left', 5, 'right', 5),
  'offset', JSON_OBJECT('x', -10)
);

START TRANSACTION;

INSERT INTO tmp_inbound_continuous_margins (profile_id, source_version_id, next_version_no)
SELECT p.id, v.id,
       (SELECT MAX(x.version_no) + 1 FROM t_print_profile_version x WHERE x.profile_id = p.id)
FROM t_print_profile p
JOIN t_print_profile_version v ON v.id = p.published_version_id AND v.profile_id = p.id
WHERE p.document_type = 'inbound_note'
  AND p.is_builtin = 1
  AND p.name IN ('9.5×5.5 连续纸', '21.8×14cm 连续纸', '21.8×14cm 针式连续纸')
  AND JSON_CONTAINS(v.config_json, @inbound_continuous_previous_margins)
  AND CAST(v.config_json->>'$.paper.widthMm' AS DECIMAL(8,3)) = 241.300
  AND COALESCE(CAST(v.config_json->>'$.paper.bodyWidthMm' AS DECIMAL(8,3)), 218) = 218
  AND NOT EXISTS (
    SELECT 1 FROM t_print_profile_version m
    WHERE m.profile_id = p.id AND m.publisher_name = '系统迁移·入库连续纸两侧留白'
  );

INSERT INTO t_print_profile_version (profile_id, version_no, config_json, publisher_name)
SELECT f.profile_id, f.next_version_no,
       JSON_SET(v.config_json, '$.margins.left', 1.35, '$.margins.right', 1.35),
       '系统迁移·入库连续纸两侧留白'
FROM tmp_inbound_continuous_margins f
JOIN t_print_profile_version v ON v.id = f.source_version_id;

UPDATE t_print_profile p
JOIN tmp_inbound_continuous_margins f ON f.profile_id = p.id AND f.source_version_id = p.published_version_id
JOIN t_print_profile_version v ON v.profile_id = f.profile_id AND v.version_no = f.next_version_no
SET p.published_version_id = v.id,
    p.draft_config = CASE WHEN JSON_CONTAINS(p.draft_config, @inbound_continuous_previous_margins)
      AND CAST(p.draft_config->>'$.paper.widthMm' AS DECIMAL(8,3)) = 241.300
      AND COALESCE(CAST(p.draft_config->>'$.paper.bodyWidthMm' AS DECIMAL(8,3)), 218) = 218
      THEN JSON_SET(p.draft_config, '$.margins.left', 1.35, '$.margins.right', 1.35)
      ELSE p.draft_config END,
    p.updater_name = '系统迁移';

COMMIT;

DROP TEMPORARY TABLE tmp_inbound_continuous_margins;
