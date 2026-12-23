# Próba posiedzenia krok po kroku

Scenariusz dla osoby, która prowadzi próbę. Trwa ok. 30 minut. Ten sam przebieg
sprawdza automat (na dole), ale tylko próba z ludźmi pokaże, jak działają Wasze
telefony, powiadomienia, wi-fi na sali i rzutnik.

## Przed próbą

**Nie róbcie próby w prawdziwej Radzie.** Przyjęta uchwała zajmuje kolejny numer,
a powiadomienia dostaną wszyscy radni. Załóżcie osobną organizację:

1. Superadmin wchodzi w `/superadmin` i tworzy organizację, np. „Trening Rady”,
   adres `trening`, **5 miejsc w składzie** (kworum: 3 osoby).
   Nazwa powinna być alfabetycznie po „Samorząd…”, bo po zalogowaniu otwiera się
   pierwsza organizacja z listy.
2. W panelu dostępu tej organizacji dodaje osoby i nadaje role.
3. Każdy przełącza się na organizację próbną w menu.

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

- [ ] **Przewodniczący/a** tworzy posiedzenie w trybie „Stacjonarnie”.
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
- [ ] Na stronie posiedzenia są dwie uchwały z numerami 1 i 2.
- [ ] Protokół zawiera obecność, głosowania i wyniki.

### 9. Trudne sytuacje (warto, 5 minut)

- [ ] Radny blokuje telefon na minutę w trakcie głosowania, odblokowuje i nadal może zagłosować.
- [ ] Radny wyłącza wi-fi, przechodzi na dane komórkowe i głosuje.
- [ ] Ktoś odświeża stronę po oddaniu głosu. Nie da się zagłosować drugi raz.

## Gdy coś nie zadziała

Zapiszcie numer kroku, rolę, model telefonu i godzinę, a do tego zróbcie zrzut ekranu.

## Po próbie

Odbierzcie uczestnikom dostęp w panelu organizacji próbnej. Znikną z ich menu
wszystkie jej posiedzenia, a dostęp do prawdziwej Rady się nie zmieni.

## Wersja automatyczna

`e2e/posiedzenie.spec.ts` przechodzi kroki 1–8 w Playwright. Każda osoba ma własną
przeglądarkę, a baza powstaje od zera z migracji i znika po teście. Uruchamia się
przy każdym wypchnięciu zmian: GitHub → Actions → „Próbne posiedzenie”. Zrzuty
ekranu są w załączniku `proba-posiedzenia`.

Repozytorium jest publiczne, więc w teście mogą być tylko zmyślone osoby. Test
odmawia startu, jeśli adres bazy nie jest lokalny.
