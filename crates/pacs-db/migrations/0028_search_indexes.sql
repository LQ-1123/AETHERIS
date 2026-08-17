-- 搜索增强 v1（设计文档 §8.2，模块 D）：病人列表组合筛选 + keyset 分页支撑索引。
-- 编号 0028 由任务台账锁定（0026/0027 属并行模块 A/B/Phase0）。

-- keyset 分页 (study_date, id) 游标 + 日期范围筛选：按机构、日期倒序扫描。
CREATE INDEX studies_institution_date_idx
    ON studies(institution_id, study_date DESC, id);

-- 模态筛选：设计原文为 ON studies(institution_id, modalities_in_study)，但实际列名为
-- modalities（迁移 0001），且 0001 已存在同名 GIN 索引 studies_modalities_idx（元素包含查询
-- `modalities @> ARRAY[...]` 即由该 GIN 索引服务）。故此处按真实列名 + 非冲突索引名补建
-- 机构前缀的 btree，支撑按机构限定后的扫描路径。
CREATE INDEX studies_institution_modalities_idx
    ON studies(institution_id, modalities);
