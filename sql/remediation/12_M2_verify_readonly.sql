-- M2_verify_readonly.sql (Must return verified_m2_rows = 6)
WITH expected(id, code, post_l, post_w, post_h) AS (
  VALUES ('89a3293c-95ec-4553-897e-c1387ad8b109'::uuid,'FRD-INS-DG-M','275','92','14'),
         ('4fde51f3-432a-4171-bec7-51e5e91915ec'::uuid,'FRD-INS-DG-M-26','275','92','14'),
         ('a33d014f-d255-4aec-a38c-b41c01dc77d9'::uuid,'FRD-SIT-CX-BLK','450','360','80'),
         ('6650bfaf-86b4-40b5-82cd-fc96f2a3eccf'::uuid,'FRD-SIT-CX-BLK-26','450','360','80'),
         ('e4d7a97c-2b06-4a15-b852-73b96330e80a'::uuid,'FRD-SLP-CRV-STD','600','350','115'),
         ('1502a915-abaa-4bd5-b608-3a930d9c5bf2'::uuid,'FRD-WALK-RECOVERY-SLIDE-M','280','110','55')
)
SELECT count(*)::int AS verified_m2_rows
FROM expected e JOIN public.master_products mp ON mp.id = e.id
WHERE mp.product_code = e.code AND mp.dimension_migration_version = 1 AND mp.dimension_unit_source = 'migrated_cm_to_mm'
  AND mp.length_unit_source = 'migrated_cm_to_mm' AND mp.width_unit_source = 'migrated_cm_to_mm' AND mp.height_unit_source = 'migrated_cm_to_mm'
  AND mp.length_mm = e.post_l AND mp.width_mm = e.post_w AND mp.height_mm = e.post_h
  AND mp.row_version = (mp.dimension_pre_migration->>'migration_row_version')::integer
  AND mp.updated_at IS NOT DISTINCT FROM (mp.dimension_pre_migration->>'migration_updated_at')::timestamptz;
