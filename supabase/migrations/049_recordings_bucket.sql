-- RadaStudentów24 — Migration 049: recordings for the protocol transcription
--
-- Vercel caps a request body at ~4.5 MB (a few minutes of audio). The protocol
-- writer now uploads the recording straight to this private bucket (25 MB, the
-- transcription API's limit); /api/transcribe reads it from here, transcribes
-- it and deletes it. Path: <org_id>/<session_id>/<file>. Only people who may
-- write the sitting's protocol can put, read or remove files.
-- (The path column is qualified as objects.name - see 047 for why.)

INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES ('recordings', 'recordings', false, 26214400,
        ARRAY['audio/mpeg', 'audio/mp3', 'audio/mp4', 'audio/m4a', 'audio/x-m4a', 'audio/aac', 'audio/wav', 'audio/x-wav',
              'audio/webm', 'audio/ogg', 'audio/flac', 'audio/x-flac', 'video/mp4', 'video/webm'])
ON CONFLICT (id) DO UPDATE SET public = false, file_size_limit = EXCLUDED.file_size_limit,
  allowed_mime_types = EXCLUDED.allowed_mime_types;

DROP POLICY IF EXISTS "recordings_insert" ON storage.objects;
CREATE POLICY "recordings_insert" ON storage.objects FOR INSERT TO authenticated
  WITH CHECK (
    bucket_id = 'recordings'
    AND user_can_write_protocol(storage_path_uuid(objects.name, 2))
    AND EXISTS (
      SELECT 1 FROM public.sessions s JOIN public.organs o ON o.id = s.organ_id
      WHERE s.id = storage_path_uuid(objects.name, 2) AND o.org_id = storage_path_uuid(objects.name, 1)
    )
  );

DROP POLICY IF EXISTS "recordings_read" ON storage.objects;
CREATE POLICY "recordings_read" ON storage.objects FOR SELECT TO authenticated
  USING (bucket_id = 'recordings' AND user_can_write_protocol(storage_path_uuid(objects.name, 2)));

DROP POLICY IF EXISTS "recordings_delete" ON storage.objects;
CREATE POLICY "recordings_delete" ON storage.objects FOR DELETE TO authenticated
  USING (bucket_id = 'recordings' AND user_can_write_protocol(storage_path_uuid(objects.name, 2)));
