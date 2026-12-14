-- RadaStudentów24 — Migration 047: agenda materials could never be uploaded
--
-- materials_insert (migration 017) checks the org segment of the path inside a
-- subquery that joins organs - and organs has a `name` column too. The bare
-- `name` resolved to organs.name instead of storage.objects.name, so the check
-- compared the organ's NAME as a path, was always false, and every upload got
-- "new row violates row-level security policy" (0 attachments in production).
-- Same rule, with the object's path qualified.

DROP POLICY IF EXISTS "materials_insert" ON storage.objects;
CREATE POLICY "materials_insert" ON storage.objects FOR INSERT TO authenticated
  WITH CHECK (
    bucket_id = 'materials'
    AND user_can_manage_session(storage_path_uuid(objects.name, 2))
    -- the org segment must be the session's own org (no planting files elsewhere)
    AND EXISTS (
      SELECT 1 FROM public.sessions s JOIN public.organs o ON o.id = s.organ_id
      WHERE s.id = storage_path_uuid(objects.name, 2) AND o.org_id = storage_path_uuid(objects.name, 1)
    )
  );
