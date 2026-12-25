import { createClient } from '@/lib/supabase/client';

/** Remembered on the account, so another phone doesn't ask again. Never in the way when it fails. */
export async function finishIntro() {
  await createClient().auth.updateUser({ data: { intro_done: true } }).catch(() => {});
}
