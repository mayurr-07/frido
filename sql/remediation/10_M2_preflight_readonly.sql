-- M2_preflight_readonly.sql (Read-Only Preflight)
WITH expected(id, code, pre_l, pre_w, pre_h) AS (
  VALUES
    ('89a3293c-95ec-4553-897e-c1387ad8b109'::uuid,'FRD-INS-DG-M','27.5','9.2','1.4'),
    ('4fde51f3-432a-4171-bec7-51e5e91915ec'::uuid,'FRD-INS-DG-M-26','27.5','9.2','1.4'),
    ('a33d014f-d255-4aec-a38c-b41c01dc77d9'::uuid,'FRD-SIT-CX-BLK','45','36','8'),
    ('6650bfaf-86b4-40b5-82cd-fc96f2a3eccf'::uuid,'FRD-SIT-CX-BLK-26','45','36','8'),
    ('e4d7a97c-2b06-4a15-b852-73b96330e80a'::uuid,'FRD-SLP-CRV-STD','60','35','11.5'),
    ('1502a915-abaa-4bd5-b608-3a930d9c5bf2'::uuid,'FRD-WALK-RECOVERY-SLIDE-M','28','11','5.5')
)
SELECT e.id, e.code, mp.product_code AS actual_code,
  mp.length_mm, mp.width_mm, mp.height_mm, mp.dimension_migration_version,
  mp.dimension_unit_source, mp.row_version, mp.imported_from_batch_id,
  (mp.raw_data ? 'Length' AND mp.raw_data ? 'Width' AND mp.raw_data ? 'Height') AS has_cm_keys,
  (mp.raw_data ? 'Length (mm)' OR mp.raw_data ? 'Width (mm)' OR mp.raw_data ? 'Height (mm)') AS has_mm_keys,
  mp.manual_edited_fields, mp.updated_at, mp.last_synced_at
FROM expected e
LEFT JOIN public.master_products mp ON mp.id = e.id
ORDER BY e.code;
