-- 历史手填代码只按档案代码逐字匹配，保留原文和最后业务修改时间。
UPDATE t_order AS o
JOIN t_customer AS c
  ON c.customer_code = o.customer_name
 AND CAST(c.customer_code AS BINARY) = CAST(o.customer_name AS BINARY)
SET o.customer_id = c.id,
    o.updated_at = o.updated_at
WHERE o.customer_id IS NULL AND o.customer_name <> '';
