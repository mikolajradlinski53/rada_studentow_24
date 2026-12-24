-- RadaStudentów24 - Migration 056: the organisation's Word template for resolutions
--
-- One file per organisation: templates/<org_id>/uchwala.docx. Its admins write
-- it, everyone in the organisation reads it (the download fills it in).

INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES ('templates', 'templates', false, 4194304,
        ARRAY['application/vnd.openxmlformats-officedocument.wordprocessingml.document'])
ON CONFLICT (id) DO UPDATE SET public = false, file_size_limit = EXCLUDED.file_size_limit,
  allowed_mime_types = EXCLUDED.allowed_mime_types;

DROP POLICY IF EXISTS "templates_read" ON storage.objects;
CREATE POLICY "templates_read" ON storage.objects FOR SELECT TO authenticated
  USING (bucket_id = 'templates' AND user_has_org_access(storage_path_uuid(objects.name, 1)));
DROP POLICY IF EXISTS "templates_insert" ON storage.objects;
CREATE POLICY "templates_insert" ON storage.objects FOR INSERT TO authenticated
  WITH CHECK (bucket_id = 'templates' AND user_is_org_admin(storage_path_uuid(objects.name, 1)));
DROP POLICY IF EXISTS "templates_update" ON storage.objects;
CREATE POLICY "templates_update" ON storage.objects FOR UPDATE TO authenticated
  USING (bucket_id = 'templates' AND user_is_org_admin(storage_path_uuid(objects.name, 1)))
  WITH CHECK (bucket_id = 'templates' AND user_is_org_admin(storage_path_uuid(objects.name, 1)));
DROP POLICY IF EXISTS "templates_delete" ON storage.objects;
CREATE POLICY "templates_delete" ON storage.objects FOR DELETE TO authenticated
  USING (bucket_id = 'templates' AND user_is_org_admin(storage_path_uuid(objects.name, 1)));
