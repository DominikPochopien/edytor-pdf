# Etap 5c – tekst z PDF jak tekst użytkownika (postęp)

Specyfikacja: wiadomość użytkownika z 24.11 („Etap 5c …”). Decyzje: `docs/ADR-002-text-editing.md`
(sekcja „Etap 5c”). Kolejność: TextBlock i panel → zaznaczanie i przesuwanie → **STOP: zrzuty
(linia arkusza i wzór przed/po przesunięciu), czekać na „dalej”** → pasek → formatowanie → obrót →
kopiuj/wklej. Raport końcowy: pasek w 3 położeniach, panel PDF vs użytkownik.

## Zrobione

- [x] ADR-002 uzupełniony o etap 5c.

## W trakcie

- [ ] Wspólny TextBlock, operacja `transform` w silniku, proxy w Fabric, przesuwanie.

## Do zrobienia

- [ ] Pływający pasek (położenia nad/pod/przypięty, przeskok przy krawędzi, klawiatura, ARIA).
- [ ] Formatowanie (rozmiar, kolor, B/I/U/S, font, indeksy, wyrównanie, interlinia) dla PDF.
- [ ] Obrót (uchwyt, pole „Obrót (°)”) przez macierz.
- [ ] Kopiuj/Wytnij/Wklej/Duplikuj, Na wierzch/Na spód, Usuń blok z PDF.
- [ ] Testy sparametryzowane źródłem, Playwright paska.
