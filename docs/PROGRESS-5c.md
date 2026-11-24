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

- [x] `TextTransform` wskazuje linie przez indeksy glifów (nie zmieniają się przy przesuwaniu),
      więc kolejne przesunięcia z nieaktualnego widoku dalej trafiają w te same linie.
- [x] Domena `src/domain/text-blocks`: `TextBlock` (`source: 'user' | 'pdf'`, ramka w układzie
      ekranu, tekst, styl z `MIXED` dla wartości mieszanych, font oryginalny), identyfikatory
      `pdf:<strona>:<najniższy glif bloku>`.
- [x] Port `TextBlockAdapter` + fabryka `TextBlockAdapters` w usługach; adaptery
      `src/infrastructure/text-blocks/{pdfTextBlocks,userTextBlocks}.ts`. Przypadki użycia
      `moveSelection` (mieszane zaznaczenie jako jeden krok cofania) i `moveBlockTo` (X/Y).
      Polecenia `TextTransformCommand` (łączenie strzałek w oknie 1 s) i `CompositeCommand`.
- [x] Warstwa Fabric: bloki PDF jako przezroczyste ramki pod obiektami użytkownika; ramka przy
      najechaniu, kursor „przesuń” przy krawędzi i I-beam w środku; klik zaznacza, Shift+klik i
      ramka zaznaczenia (także z pustego papieru) zaznaczają wiele (PDF i własne obiekty razem);
      przeciąganie z liniami przyciągania (Alt – bez przyciągania), w trakcie i do pojawienia się
      nowej bitmapy ramka niesie obraz tekstu; strzałki 1 pt / Shift 10 pt; dwuklik – edycja
      znaków w miejscu (warstwa edycji tylko dla tego bloku), Esc kończy edycję, drugi Esc odznacza.
- [x] Panel „Tekst z PDF”: font, rozmiar, kolor, pogrubienie, kursywa (prawdziwy stan, „—” gdy
      mieszane), „Źródło: tekst z PDF, font oryginalny: …”, X/Y (działa), szerokość i obrót (podgląd).
      Kilka elementów: „Zaznaczone elementy: N”.
- [x] e2e `e2e/moveText.spec.ts` (przeciąganie + zapis + cofnięcie = identyczny plik, strzałki,
      pole X, Shift+klik, ramka zaznaczenia, dwuklik/Esc); zrzuty `e2e/reportMove.spec.ts`
      (REPORT_DIR) → `docs/img/5c-*.png`.

## W trakcie

- [ ] STOP po „zaznaczaniu i przesuwaniu” – czekam na „dalej” użytkownika.

## Do zrobienia

- [ ] Wspólny panel dla obu źródeł (sekcje Tekst/Symbole/Położenie/Rozmiar/Układ) – na razie
      panel bloku PDF jest osobny, a tekst użytkownika ma dotychczasowy panel.
- [ ] Wpisanie znaku przy zaznaczonym bloku rozpoczyna edycję (teraz litery to skróty narzędzi).
- [ ] Uchwyty: szerokość (przepływ tekstu tylko przy zmianie szerokości) i obrót bloku PDF.

- [ ] Pływający pasek (położenia nad/pod/przypięty, przeskok przy krawędzi, klawiatura, ARIA).
- [ ] Formatowanie (rozmiar, kolor, B/I/U/S, font, indeksy, wyrównanie, interlinia) dla PDF.
- [ ] Obrót (uchwyt, pole „Obrót (°)”) przez macierz.
- [ ] Kopiuj/Wytnij/Wklej/Duplikuj, Na wierzch/Na spód, Usuń blok z PDF.
- [ ] Testy sparametryzowane źródłem, Playwright paska.

## Ograniczenia (stan na teraz)

- Blok PDF = akapit z analizy układu; po przesunięciu linia może dołączyć do sąsiedniego akapitu,
  jeśli stanie tuż przy nim (bloki nie są jeszcze zapamiętywane).
- Linki z PDF mają pierwszeństwo: nad linkiem klik otwiera link, nie zaznacza tekstu.
- W narzędziu „Zaznacz” zaznaczanie myszą tekstu strony (warstwa tekstu przeglądarki) ustąpiło
  zaznaczaniu bloków; fragment tekstu zaznacza się w edycji bloku (dwuklik).
- Linia przesunięta w przeciąganiu bez Alt może „przykleić się” do krawędzi innych bloków.
