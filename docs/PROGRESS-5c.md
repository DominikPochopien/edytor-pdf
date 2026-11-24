# Etap 5c – tekst z PDF jak tekst użytkownika (postęp)

Specyfikacja: wiadomość użytkownika z 24.11 („Etap 5c …”). Decyzje: `docs/ADR-002-text-editing.md`
(sekcja „Etap 5c”). Kolejność: TextBlock i panel → zaznaczanie i przesuwanie → **STOP: zrzuty
(linia arkusza i wzór przed/po przesunięciu), czekać na „dalej”** → pasek → formatowanie → obrót →
kopiuj/wklej. Raport końcowy: pasek w 3 położeniach, panel PDF vs użytkownik.

## Zrobione

- [x] ADR-002 uzupełniony o etap 5c.
- [x] Silnik: `TextTransform` (`kind: 'transform'`, linie, macierz; na razie przesunięcie) i
      `PageTextOp = LineEdit | TextTransform` w modelu, porcie, workerze i `TextEditStore`.
      `planTransform` używa wspólnego solvera (`solve` wydzielony z `planLineEdit`): zmienia Td/TD/Tm,
      zamienia T* na Td, wstawia Tm przed operacją bez własnego pozycjonowania, Td przed `'`/`"`,
      liczby TJ wzdłuż linii. Kreski (ułamek, pierwiastek, podkreślenie) należą do najbliższej linii
      (cienkie, równoległe, nie dłuższe niż linia) i przesuwają się z nią; obramowania tabel nie.
- [x] Testy `tests/integration/textMove.test.ts` (arkusz o (50,30), wzór z pierwiastkami o (50,30),
      wzór z ułamkiem, nagłówek tabeli `tablePdf`): glify linii przesunięte, pozostałe na miejscu;
      kreski z tekstem; brak nowych `re`/rysowania; piksele: stare miejsce białe (tabela: jak plik
      bez nagłówka – szare tło i linie nietknięte), nowe = przesunięty oryginał co do piksela,
      reszta strony identyczna; tekst wyodrębnialny, qpdf OK; w silniku cofnięcie = identyczny plik.

## W trakcie

- [ ] Wspólny TextBlock w UI, proxy w Fabric (klik, Shift+klik, ramka, przeciąganie, strzałki,
      X/Y w panelu, linie przyciągania), polecenie cofania przesunięcia.

## Do zrobienia

- [ ] Pływający pasek (położenia nad/pod/przypięty, przeskok przy krawędzi, klawiatura, ARIA).
- [ ] Formatowanie (rozmiar, kolor, B/I/U/S, font, indeksy, wyrównanie, interlinia) dla PDF.
- [ ] Obrót (uchwyt, pole „Obrót (°)”) przez macierz.
- [ ] Kopiuj/Wytnij/Wklej/Duplikuj, Na wierzch/Na spód, Usuń blok z PDF.
- [ ] Testy sparametryzowane źródłem, Playwright paska.
