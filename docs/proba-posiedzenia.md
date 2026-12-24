# Próba posiedzenia krok po kroku

Scenariusz dla osoby, która prowadzi próbę. Trwa ok. 30 minut. Ten sam przebieg
sprawdza automat (na dole), ale tylko próba z ludźmi pokaże, jak działają Wasze
telefony, powiadomienia, wi-fi na sali i rzutnik.

## Przed próbą

Róbcie próbę w swojej Radzie, ale jako **posiedzenie próbne**. Przy tworzeniu
posiedzenia zaznaczcie „Posiedzenie próbne” i wpiszcie, ilu radnych bierze udział
(w tym scenariuszu 5, więc kworum to 3 osoby). Taka próba:

- nie tworzy uchwał i nie zajmuje numerów,
- nie liczy się do frekwencji, przypomnień ani kalendarza,
- wysyła powiadomienia o otwarciu i głosowaniu tylko do osób, które kliknęły „Będę”
  albo są na liście obecności, oraz do przewodniczących i administratorów,
- jest widoczna na liście posiedzeń dla całej Rady, z oznaczeniem „Próba”.

Zwykłego posiedzenia nie da się potem zamienić w próbne ani odwrotnie.

| Rola | Ile osób | Urządzenie |
|---|---|---|
| Przewodniczący/a | 1 | laptop podłączony do rzutnika |
| Radny/a | 5 (minimum 4) | własny telefon |
| Komisja Rewizyjna | 1 | telefon z aplikacją do kodów |
| Gość w Komisji Skrutacyjnej | 1, **bez konta** w systemie | telefon |
| Widz transmisji | 1, niezalogowany | dowolne |

Radni włączają wcześniej powiadomienia w Profilu. Na iPhonie trzeba najpierw dodać
aplikację do ekranu początkowego.

## Przebieg

### 1. Logowanie

- [ ] **KR** loguje się hasłem. Aplikacja żąda kodu, a przy pierwszym razie ustawienia 2FA.
- [ ] **Radni i przewodniczący/a** wchodzą samym hasłem.

### 2. Przygotowanie

- [ ] **Przewodniczący/a** tworzy posiedzenie w trybie „Stacjonarnie”, zaznacza „Posiedzenie próbne” i wpisuje 5 osób.
- [ ] **Radni** otwierają posiedzenie i klikają „Będę”.
- [ ] Dodaje trzy punkty: „Otwarcie obrad” (Informacja), „Budżet samorządu”
      (Uchwała, Jawne) i „Zmiana regulaminu” (Uchwała, Tajne).
- [ ] Dopisuje gościa do Komisji Skrutacyjnej, klika „Link wejścia” i mu go wysyła.
      Link działa raz, przez około godzinę.
- [ ] **Radny** otwiera posiedzenie i **nie widzi** jeszcze porządku obrad.
- [ ] **KR** akceptuje wszystkie trzy punkty. Radny odświeża stronę i widzi je.

### 3. Otwarcie i obecność

- [ ] **Przewodniczący/a** klika „Otwórz posiedzenie”. Na telefony przychodzi powiadomienie.
- [ ] Otwiera „Widok rzutnika” na dużym ekranie. Widać „Brak kworum”.
- [ ] Zaznacza jako obecnych **czterech** radnych. Piątego zostawia nieobecnego.
- [ ] Rzutnik sam pokazuje „Kworum” i „4 / 5”.
- [ ] **Gość** otwiera link, klika „Wejdź” i widzi panel komisji.

### 4. Dyskusja

- [ ] **Radny** klika „Zabierz głos”, **przewodniczący/a** „Udziel głosu”.
- [ ] Rzutnik pokazuje „Głos ma” i nazwisko. Po „Zakończ” napis znika.

### 5. Głosowanie jawne

- [ ] **Przewodniczący/a** klika „Głosuj jawnie”. Karta do głosowania sama pojawia się na telefonach.
- [ ] Radni głosują: **2 za, 1 przeciw, 1 wstrzymuje się**. Po wyborze trzeba jeszcze kliknąć „Potwierdzam”.
- [ ] **Nieobecny radny** nie ma przycisków do głosowania.
- [ ] Rzutnik pokazuje liczbę oddanych głosów, ale nie wynik.
- [ ] Po „Zakończ głosowanie” wynik widzi tylko **komisja**. Sala czeka.
- [ ] **Gość** klika „Ogłoś wyniki”. Rzutnik pokazuje „Przyjęto” i listę, kto jak głosował.

### 6. Głosowanie tajne z remisem

- [ ] **Przewodniczący/a** klika „Głosuj tajnie”. Radni głosują **2 za, 2 przeciw**.
- [ ] Komisja ogłasza „Remis”.
- [ ] **Przewodniczący/a** oddaje głos rozstrzygający. Rzutnik pokazuje „Przyjęto”.
- [ ] Nigdzie nie widać, kto jak głosował.

### 7. Transmisja

- [ ] **Przewodniczący/a** klika „Ustaw transmisję” i wkleja link do dowolnego filmu na YouTube.
- [ ] **Widz** bez logowania otwiera „Publiczny link” i film się odtwarza.

### 8. Zamknięcie

- [ ] **Przewodniczący/a** klika „Zamknij posiedzenie”. Panel gościa wygasa.
- [ ] W Uchwałach nic nie przybyło.
- [ ] Protokół zawiera obecność, głosowania i wyniki.

### 9. Trudne sytuacje (warto, 5 minut)

- [ ] Radny blokuje telefon na minutę w trakcie głosowania, odblokowuje i nadal może zagłosować.
- [ ] Radny wyłącza wi-fi, przechodzi na dane komórkowe i głosuje.
- [ ] Ktoś odświeża stronę po oddaniu głosu. Nie da się zagłosować drugi raz.

## Gdy coś nie zadziała

Zapiszcie numer kroku, rolę, model telefonu i godzinę, a do tego zróbcie zrzut ekranu.

## Po próbie

Na dole strony posiedzenia przewodniczący/a klika „Usuń próbę”. Znikają głosowania,
obecność i protokół. W dzienniku KR zostaje wpis, że próba została usunięta.

## Wersja automatyczna

`e2e/posiedzenie.spec.ts` przechodzi kroki 1–8 w Playwright (jako zwykłe posiedzenie,
więc sprawdza też numery uchwał), `e2e/awaria.spec.ts` krok 9 na 20 telefonach,
a `e2e/tryb-probny.spec.ts` posiedzenie próbne. Każda osoba ma własną
przeglądarkę, a baza powstaje od zera z migracji i znika po teście. Uruchamia się
przy każdym wypchnięciu zmian: GitHub → Actions → „Próbne posiedzenie”. Zrzuty
ekranu są w załącznikach `proba-…`.

Repozytorium jest publiczne, więc w teście mogą być tylko zmyślone osoby. Test
odmawia startu, jeśli adres bazy nie jest lokalny.
