'use client';

import { LogOut } from 'lucide-react';
import { signOutDevice } from '@/lib/push-client';

export function SignOutButton() {
  return (
    <button
      onClick={async () => { await signOutDevice(); window.location.replace('/login'); }}
      className="press inline-flex h-10 items-center gap-1.5 rounded-xl px-3 text-[14px] text-zinc-400 hover:bg-zinc-800/60 hover:text-zinc-200"
    >
      <LogOut className="h-4 w-4" /> Wyloguj
    </button>
  );
}
