# Uprawnienia w bazie: zasady dla nowych migracji

Każde uprawnienie w systemie sprowadza się do pytania: **czy ta osoba ma aktywny
mandat w tej kadencji?** Odpowiadają na nie gotowe funkcje pomocnicze. Reguły
RLS i funkcje `SECURITY DEFINER` mają z nich korzystać, a nie sprawdzać tabelę
`mandates` ręcznie.

Trzy luki bezpieczeństwa wzięły się dokładnie z ręcznego sprawdzania mandatu bez
pełnego warunku:

| Migracja | Co było nie tak |
|---|---|
| 025 | `cast_ballot` nie sprawdzał, czy mandat jest z kadencji posiedzenia |
| 030 | samodzielna obecność, kolejka mówców i pokwitowania KR akceptowały mandat nieaktywny lub z innej kadencji (zawyżone kworum) |
| 031 | dostęp do organizacji i prawa admina z mandatu w dowolnej, także zakończonej, kadencji |

## Funkcje pomocnicze

Wszystkie uwzględniają superadmina (`is_platform_admin()`) i wymagają
`mandates.is_active` oraz kadencji, która trwa (migracja 065).

| Funkcja | Zwraca prawdę, gdy osoba… | Zakres |
|---|---|---|
| `user_has_org_access(org_id)` | ma aktywny mandat w **aktywnej** kadencji organizacji | organizacja |
| `user_is_org_admin(org_id)` | jak wyżej, z rolą `admin` | organizacja |
| `get_user_org_ids()` | lista organizacji jak w `user_has_org_access` | organizacja |
| `user_in_term(term_id)` | ma aktywny mandat w tej kadencji | kadencja |
| `user_can_manage_term(term_id)` | jak wyżej, z rolą `admin` lub `chair` | kadencja |
| `user_can_manage_org(org_id)` | `admin`/`chair` w którejś aktywnej kadencji organizacji (petycje) | organizacja |
| `user_can_manage_session(session_id)` | `admin`/`chair` w **trwającej** kadencji organu albo prowadzący (`chaired_by`) z aktywnym mandatem w tej kadencji; zaległości po poprzedniej kadencji przejmuje nowe prezydium (migracja 065) | posiedzenie |
| `user_can_write_protocol(session_id)` | może prowadzić posiedzenie, jest protokolantem (`secretary`) albo `protocol_by`, też z aktywnym mandatem | posiedzenie |
| `get_user_role(term_id)` | rola w tej kadencji (do wyświetlania, nie do decyzji o dostępie) | kadencja |
| `user_is_term_kr(term_id)` | ma aktywny mandat Komisji Rewizyjnej (`auditor`) w tej kadencji; akceptuje porządek obrad (migracja 048) | kadencja |
| `user_can_read_agenda_item(item_id)` | widzi punkt porządku obrad (zaakceptowany albo prowadzi/jest z KR); pliki materiałów mają tę samą widoczność (migracja 051) | punkt |
| `user_is_session_auditor(session_id)` | jest w Komisji Skrutacyjnej posiedzenia (`session_scrutineers`, tylko póki posiedzenie trwa), a gdy komisji nie wyznaczono: aktywny członek KR (`auditor`) | posiedzenie |

**Komisja Skrutacyjna (migracja 044)** wyznaczana jest na każde posiedzenie, po
adresie email, także spoza rady. Gość komisji nie ma mandatu, więc nie przechodzi
`user_has_org_access`: wszystko, czego potrzebuje, daje `scrutiny_state()`, a temat
realtime `session:<id>` przepuszcza go przez `user_is_session_auditor`. Nie
rozszerzaj dla niego reguł odczytu całej organizacji.

Aplikacja liczy to samo w `getOrgContext()` ([src/lib/org.ts](../src/lib/org.ts)).
Zmieniając jedną stronę, zmień drugą, inaczej UI pokaże przycisk, którego baza
nie przepuści (albo odwrotnie: baza przepuści, czego UI nie pokazuje).

## Zasady

1. **Użyj funkcji pomocniczej.** Nowa reguła RLS ma wyglądać jak
   `USING (user_in_term(term_id))` albo `user_can_manage_session(session_id)`.
2. **„Mój wiersz” to nie wszystko.** Gdy wiersz należy do mandatu
   (`mandate_id`), sprawdź naraz trzy rzeczy: mandat jest mój
   (`m.profile_id = auth.uid()`), jest aktywny (`m.is_active`) i jest z kadencji
   tego posiedzenia lub ankiety (`JOIN sessions s ON s.term_id = m.term_id`).
   Wzór: polityka `attendance_upsert` w migracji 030.
3. **Funkcja `SECURITY DEFINER` sprawdza uprawnienia sama.** Omija RLS, więc musi
   zweryfikować `auth.uid()` i mandat w kadencji, zanim cokolwiek zapisze. Zawsze
   `SET search_path = public` oraz `REVOKE … FROM PUBLIC, anon` i
   `GRANT EXECUTE … TO authenticated`.
4. **Wyniki zapisuje tylko serwer.** Liczby głosów, wynik i frekwencję zapisują
   `cast_*` i `tally_vote*`. Wyzwalacz `guard_vote_integrity` (migracja 029)
   blokuje to dla wywołań z API, więc nowe kolumny wyników dopisz do jego listy.
5. **Tajność to brak danych, nie brak uprawnień.** W głosowaniu tajnym nie zapisuj
   nigdzie pary osoba i wybór, nawet w tabeli bez polityki odczytu (migracja 027).
   Głosowanie jawne pokazuje wybory dopiero po zamknięciu (migracja 028).
6. **Prawo głosu ma tylko radny.** `is_voting_role()` (dziś: rola `member`) decyduje,
   kto głosuje, melduje obecność i liczy się do kworum. Przewodniczący ma wyłącznie
   głos rozstrzygający przy remisie (`cast_deciding_vote`), a protokolant, KR i admin
   nie głosują. W aplikacji to samo robi `isVotingRole()` z `src/lib/roles.ts`.
7. **Rejestr zdarzeń bez treści głosu.** `log_audit` zapisuje fakt („oddano głos”),
   nigdy wybór. Nową akcję dopisz w `log_audit` razem z wymaganym uprawnieniem
   (migracja 051), inaczej wpis się nie zapisze.

8. **Drugi składnik logowania (migracja 052).** Funkcje pomocnicze zwracają fałsz,
   dopóki sesja nie potwierdzi kodu (`mfa_ok()`). Reguła, która sprawdza `mandates`
   bezpośrednio, musi dołożyć `mfa_ok()` sama. Obowiązek dla superadminów, adminów
   i KR włącza `mfa_enforced()`. Kod zapasowy (migracja 058) nie omija tej zasady:
   usuwa zgubiony telefon, a role z obowiązkiem muszą od razu podłączyć nowy.

9. **Protokół widać, gdy jest gotowy (migracja 062).** Radny czyta `protocols` dopiero
   ze statusem `approved` albo `published`; szkic i recenzję widzi tylko ten, kto
   przechodzi `user_can_write_protocol`. Notatki protokolanta leżą w `protocol_notes`, nie
   w `agenda_items`, bo wiersze porządku obrad trafiają na telefon każdego radnego.

10. **Co widać bez logowania.** Transmisję zasila wyłącznie `broadcast_state()`
   (migracja 057): bieżący punkt, mówca i wynik już ogłoszony, tylko dla posiedzeń
   z linkiem do transmisji. Tytuł, datę i link do filmu daje `public_stream()`
   (migracja 063), bez miejsca i linku do spotkania. Stronę rady zasilają `public_portal()` i
   `public_sitting()` (migracja 059), tylko w częściach włączonych przez admina
   (`organizations.portal_sections`, domyślnie nic). Petycje (migracja 061) idą
   wyłącznie przez funkcje; `contact` widzi tylko prezydium. Nowe pole dopisz tam
   świadomie, bo zobaczy je każdy.

11. **Posiedzenie zmieniają funkcje (migracja 063).** Nazwę, termin, miejsce i tryb
   zapisuje `change_session()`, odwołanie i przywrócenie `cancel_session()`. Z API
   zostaje tylko status, i to naprzód (`guard_session_update`). Powód odwołania widzi
   rada, publiczna strona nie. Powody nieobecności (`session_rsvps.note`) oddaje
   `session_rsvp_list()`: prowadzącemu wszystkie, radnemu tylko własny.

12. **Głosowanie jest zamrożone od otwarcia (migracja 063).** Otwiera się tylko w trwającym
   posiedzeniu, jedno naraz (`votes_one_open_per_session`). Pytanie, próg i kandydaci
   się nie zmieniają. Funkcja, która zapisuje głos lub wynik, najpierw blokuje wiersz
   `votes` (`FOR NO KEY UPDATE`), inaczej głos oddany w chwili zamykania zginie z wyniku.

13. **Kadencję zmienia tylko `start_term()` (migracja 065).** Jedna trwająca kadencja na organ
   (`terms_one_active_per_organ`). Mandaty zakończonej kadencji zostają `is_active`, bo z nich
   składa się lista w protokołach i frekwencja. Reguła, która sprawdza `mandates`
   bezpośrednio, musi więc sprawdzić też `terms.is_active`.

14. **Projekty i poprawki zapisują tylko funkcje (migracja 066).** Tabele `proposals`,
   `proposal_supports` i `amendments` mają dla `authenticated` samo `SELECT`. Szkic projektu widzi
   tylko autor, także prezydium go nie widzi. Zmiana tekstu kasuje poparcie. Zgłoszona poprawka
   blokuje głosowanie nad punktem (`amendments_first`), a głosowanie nad poprawką ma
   `votes.amendment_id`: nie tworzy uchwały, a po ogłoszeniu wyniku trigger sam zmienia
   `agenda_items.description`. Każde nowe miejsce, które liczy „głosowania nad punktem”,
   musi pomijać `amendment_id`. „Czyj mandat” sprawdza `my_mandate(term_id)`.

15. **Przypomnienie o odpowiedzi (migracja 067).** `claim_rsvp_nudge()` oddaje adresy
    powiadomień tylko prowadzącemu, tylko radnych bez odpowiedzi „będę / nie będę”
    i nie częściej niż co 12 godzin na posiedzenie.

16. **Dobieranie terminu to ankieta (migracja 068).** Data siedzi w `poll_options.starts_at`,
    uprawnienia są te same co w każdej ankiecie. `polls.session_id` wskazuje posiedzenie, które
    z niej powstało, i musi ono być z tej samej kadencji (`guard_poll_session`).

## Jak sprawdzić nową regułę

Stałe testy: `npm run db:test` ([access-rules.sql](../supabase/tests/access-rules.sql)).
Nową regułę dopisz tam jako kolejny przypadek. Poniżej ten sam wzór w skrócie.

Test na prawdziwej bazie w transakcji, która się wycofuje. Nic nie zostaje.

```sql
begin;
create temp table probe_out(step text, ok bool, detail text) on commit drop;
grant all on probe_out to authenticated;
-- przygotowanie danych jako właściciel (np. dezaktywacja mandatu, stara kadencja)
set local role authenticated;
do $$ begin
  perform set_config('request.jwt.claims',
    json_build_object('sub', '<profile_id>', 'role', 'authenticated')::text, true);
  begin
    insert into attendance (session_id, mandate_id, status) values ('<s>', '<m>', 'present');
    insert into probe_out values ('nieaktywny mandat nie melduje obecności', false, 'przepuszczono!');
  exception when others then
    insert into probe_out values ('nieaktywny mandat nie melduje obecności', true, sqlerrm);
  end;
end $$;
reset role;
select * from probe_out;
rollback;
```

Uruchom: `npx supabase db query --linked -f plik.sql --output-format json`.

Do testu wybieraj osoby spoza `platform_admins`: superadmin z założenia widzi
wszystko, więc z nim test zawsze „przechodzi”.

Minimum dla każdej nowej reguły:
- osoba z aktywnym mandatem we właściwej kadencji może;
- osoba z mandatem nieaktywnym nie może;
- osoba z mandatem z innej kadencji (albo innej organizacji) nie może.

**Akceptacja porządku obrad (migracja 048).** Punkt dodany lub zmieniony
(tytuł, rodzaj, jawne/tajne, pytanie, projekt uchwały) przed posiedzeniem, w
kadencji z aktywną KR, dostaje `approval_status = 'pending'`. Radni widzą tylko
punkty `approved` (reguła `agenda_read`), głosowanie nad niezaakceptowanym punktem
blokuje `guard_vote_item_approved`. Status zmienia wyłącznie
`review_agenda_item()`; trigger `agenda_approval` odrzuca zmianę kolumn
akceptacji z API. Trigger celowo nie jest `SECURITY DEFINER`: musi widzieć rolę
wywołującego w `current_user`.

**Zaplanowane głosowania obiegowe (migracja 069).** Czekają jako `pending` do `opens_at`; tworzy je
`create_circular_vote()`, odwołuje `cancel_planned_vote()` (obie tylko dla prowadzących kadencję).
Otwiera i zamyka je `close_due_circular_votes()`, wołane co minutę przez `circular_tick()` (pg_cron).
Tick prosi też aplikację o powiadomienia pod adresem z `app_settings.app_url`; bez tego wpisu
głosowanie otworzy się normalnie, ale powiadomienie nie wyjdzie. `app_settings` jest niedostępne z API.

**Głosowania z kartek (migracja 070).** Wynik wpisuje prowadzący przez `record_paper_vote()`: przy jawnym
imienne głosy obecnych radnych, przy tajnym same liczby (nie więcej niż obecnych). Potem działa
zwykła ścieżka `tally_vote()`, więc przy aktywnej KR wynik czeka na ogłoszenie. Głosowanie ma
`on_paper = true`, a w dzienniku jest wpis `vote.paper`. Istniejącego wyniku nie da się tak nadpisać.

**Sprawy (migracja 055).** `tasks` czyta cała kadencja (`user_in_term`), zapisuje
`admin`/`chair` (`user_can_manage_term`). Osoba odpowiedzialna zmienia tylko status i
notatkę, przez `set_task_status()`. Trigger `tasks_guard` pilnuje, żeby osoba i uchwała
były z tej samej kadencji.
