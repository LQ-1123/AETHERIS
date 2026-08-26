-- 0040 was already applied with an imprecise DR ankle technique label.
-- Preserve the applied migration checksum and publish the wording correction
-- as a new immutable built-in template version.

UPDATE report_templates SET
    structure = jsonb_set(
      structure,
      '{sections,0,fields,0,label}',
      to_jsonb('检查体位、侧别及视图数'::text),
      false
    ),
    version = 2,
    active_version = 2,
    revision = revision + 1
WHERE name='DR-踝关节'
  AND builtin=true
  AND version=1
  AND structure #>> '{sections,0,fields,0,id}' = 'f1';

INSERT INTO report_template_versions
    (template_fk, version, name, modality, body_part, structure, source)
SELECT id, version, name, modality, body_part, structure, source
FROM report_templates t
WHERE t.name='DR-踝关节'
  AND t.builtin=true
  AND t.version=2
  AND NOT EXISTS (
    SELECT 1 FROM report_template_versions v
    WHERE v.template_fk=t.id AND v.version=t.version
  );

