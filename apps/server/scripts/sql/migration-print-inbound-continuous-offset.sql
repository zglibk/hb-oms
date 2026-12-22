-- 内置连续纸入库单向左校准 10mm。已校准的发布配置和草稿沿用各自设置。
DROP TEMPORARY TABLE IF EXISTS tmp_inbound_continuous_offset;
CREATE TEMPORARY TABLE tmp_inbound_continuous_offset (
  profile_id        INT PRIMARY KEY,
  source_version_id INT NOT NULL,
  next_version_no   INT NOT NULL
);

SET @inbound_continuous_uncalibrated := JSON_OBJECT(
  'mode', 'blank',
  'paper', JSON_OBJECT('heightMm', 140),
  'margins', JSON_OBJECT('left', 5, 'right', 5),
  'offset', JSON_OBJECT('x', 0)
);

START TRANSACTION;

INSERT INTO tmp_inbound_continuous_offset (profile_id, source_version_id, next_version_no)
SELECT p.id, v.id,
       (SELECT MAX(x.version_no) + 1 FROM t_print_profile_version x WHERE x.profile_id = p.id)
FROM t_print_profile p
JOIN t_print_profile_version v ON v.id = p.published_version_id AND v.profile_id = p.id
WHERE p.document_type = 'inbound_note'
  AND p.is_builtin = 1
  AND p.name IN ('9.5×5.5 连续纸', '21.8×14cm 连续纸', '21.8×14cm 针式连续纸')
  AND JSON_CONTAINS(v.config_json, @inbound_continuous_uncalibrated)
  AND CAST(v.config_json->>'$.paper.widthMm' AS DECIMAL(8,3)) = 241.300
  AND COALESCE(CAST(v.config_json->>'$.paper.bodyWidthMm' AS DECIMAL(8,3)), 218) = 218
  AND NOT EXISTS (
    SELECT 1 FROM t_print_profile_version m
    WHERE m.profile_id = p.id AND m.publisher_name = '系统迁移·入库连续纸横向校准'
  );

INSERT INTO t_print_profile_version (profile_id, version_no, config_json, publisher_name)
SELECT f.profile_id, f.next_version_no,
       JSON_SET(v.config_json, '$.offset.x', -10),
       '系统迁移·入库连续纸横向校准'
FROM tmp_inbound_continuous_offset f
JOIN t_print_profile_version v ON v.id = f.source_version_id;

UPDATE t_print_profile p
JOIN tmp_inbound_continuous_offset f ON f.profile_id = p.id AND f.source_version_id = p.published_version_id
JOIN t_print_profile_version v ON v.profile_id = f.profile_id AND v.version_no = f.next_version_no
SET p.published_version_id = v.id,
    p.draft_config = CASE WHEN JSON_CONTAINS(p.draft_config, @inbound_continuous_uncalibrated)
      AND CAST(p.draft_config->>'$.paper.widthMm' AS DECIMAL(8,3)) = 241.300
      AND COALESCE(CAST(p.draft_config->>'$.paper.bodyWidthMm' AS DECIMAL(8,3)), 218) = 218
      THEN JSON_SET(p.draft_config, '$.offset.x', -10)
      ELSE p.draft_config END,
    p.updater_name = '系统迁移';

COMMIT;

DROP TEMPORARY TABLE tmp_inbound_continuous_offset;
