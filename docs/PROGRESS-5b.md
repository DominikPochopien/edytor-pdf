# Etap 5b – postęp (edycja tekstu na poziomie glifów)

Plan i decyzje: `docs/ADR-002-text-editing.md`. Ten plik pozwala wznowić pracę w nowej sesji:
co jest zrobione, co w trakcie, co zostało. Aktualizowany przy każdym commicie etapu 5b.

Uzgodniony sposób pracy (od użytkownika): ADR → spike na arkuszu (zrzuty 4 przypadków) →
**czekać na „dalej”** → pełna implementacja z testami → raport ze zrzutami (poziomo, 90°, ukos,
wzory). Commit po każdym działającym kroku.

## Zrobione

- [x] ADR-002 (`docs/ADR-002-text-editing.md`).
- [x] Lekser, parser, serializer content streamu (`src/domain/pdf-content/`): stringi z escape'ami
      i nawiasami, hex, nazwy z #xx, komentarze, słowniki, obrazy inline (dokładna długość dla danych
      bez filtra, inaczej szukanie EI). Testy jednostkowe + round-trip bajt w bajt na wszystkich
      plikach testowych (`tests/integration/contentStream.test.ts`).
- [x] Dane fontów (`src/domain/pdf-text/font.ts`, czytane przez `src/infrastructure/mupdf/fontData.ts`):
      /Widths, /W, /W2, /DW, /DW2, ToUnicode (`cmap.ts`), Encoding + Differences + kodowania
      Standard/WinAnsi/MacRoman, nazwy glifów AGL + lista TeX (`glyphNames.ts`, tablice generowane
      przez `scripts/glyphs/generate_tables.py`), program Type 1: eexec → CharStrings i wbudowane
      kodowanie (`type1.ts`), TrueType/CFF: obecność glifów przez MuPDF, Type 3: CharProcs + FontMatrix,
      Type 0 z Identity-H/V.
- [x] Interpreter (`interpreter.ts`): glify z kodem, Unicode (lub null = token atomowy), fontem,
      rozmiarem, macierzami (Tm, CTM, Trm), kolorem, Tr, Tc, Tw, Tz, TL, Ts, czworokątem i źródłem
      (operacja, element TJ, bajty, operator pozycjonujący); proste kreski (m/l/S, re/f).
- [x] Planowanie minimalnej zmiany (`edit.ts`): kody z tego samego fontu (glif musi być w programie
      fontu), przepisanie tylko edytowanego stringu, przesunięcie reszty segmentu (do przerwy ≥ 1 em)
      przez korektę Td/Tm lub liczby TJ, wydłużanie kreski pierwiastka/ułamka nad edytowanym tekstem
      i przesuwanie kresek w segmencie. Pętla: łatki → ponowna interpretacja → poprawka pierwszej
      niezgodności pozycji.
- [x] Spike na arkuszu (`tests/integration/glyphEdit.test.ts`, zrzuty: `docs/img/spike-5b-arkusz.png`,
      generowane z `SPIKE_OUT=/katalog`): 49→50, 5→6 w liczniku, ∛54→∛64, ∛54→∛540 (kreska rośnie,
      reszta linii się przesuwa), B. 3→B. 4. Zmienione piksele tylko w miejscu edycji, qpdf OK.

- [x] Użytkownik powiedział „dalej” (23.11, 22:41) — pełna implementacja.
- [x] Linie/akapity (`layout.ts`): kierunek, pasmo linii bazowej, indeksy łańcuchowo przy
      poprzednim glifie, spacje z odstępów ≥ 0,3 em, kolejność czytania, kopiowanie Unicode
      (b², x₁,₂, ∛, ℝ), tablice TeX (kodowania CM/AMS z TeX Live, nazwy rozmiarowe `…big`, kawałki
      nawiasów).
- [x] Silnik edycji (`edit.ts`, `planLineEdit`/`applyLineEdits`): edycja zakresu jednostek linii
      (wiele stringów/operatorów/fontów), wstawianie, usuwanie z odstępami, spacja w foncie TeX jako
      odstęp TJ, styl z glifu przed kursorem, wymuszony indeks górny/dolny (Tf + Ts), font z innych
      przebiegów linii (np. cyfra przy kursywie matematycznej → font prosty), font zastępczy
      (`infrastructure/mupdf/fallbackFonts.ts`, Latin Modern dla TeX, Noto) tylko dla brakujących
      znaków, ułamek (wyśrodkowanie licznika/mianownika i długość kreski), pierwiastek, usuwanie
      kresek z usuniętym tekstem, ' i " zamieniane na TJ, brak zmian = te same bajty.
      Testy: `tests/integration/glyphEditCases.test.ts`.

- [x] Worker i zapis (`infrastructure/mupdf/pageText.ts`, `MupdfEngine.getTextModel/
setPageTextEdits`): edycje nanoszone na otwarty dokument (render, warstwa tekstu, szukanie
      pokazują wynik), cache prefiksów edycji, fonty zastępcze pobierane przez worker
      (`fonts/…`), zapis: nowe strumienie tylko zmienionych stron, fonty zastępcze jako nowe
      zasoby strony, `subsetFonts` tylko na kopii roboczej; bez zmian = oryginalne bajty.
- [x] UI (`TextEditLayer.tsx`, `useTextEditor.ts`, `TextEditPanel.tsx`, `pageTextStore.ts`):
      kursor przy klikniętym znaku, zaznaczanie myszą / Shift+strzałki / Ctrl+A / dwuklik,
      Home/End, Ctrl+←/→, Backspace/Delete, natywne `beforeinput` (AltGr, IME przez composition,
      wklejanie), kopiowanie Unicode, x² / x₂, paleta symboli, informacja o foncie zastępczym,
      Cofnij/Ponów per zmiana; podgląd = bitmapa strony z silnika (wersja strony, debounce
      100 ms, poprzednia bitmapa do czasu nowej). Linie OCR → stary mechanizm zakrycia.
      E2E: `e2e/editText.spec.ts` (brak zmian dla każdej linii = te same bajty i piksele,
      4 przypadki z arkusza + regresja pikseli + Cofnij = identyczny plik, kopiowanie, x², polskie
      litery, skan).

- [x] Pliki testowe: `tests/fixtures/latex/kierunki.tex/.pdf` (pdfTeX: 0°, 45°, 90°, 180°, 270°,
      skos `\pdfsetmatrix`, odbicie `\reflectbox`, strona z /Rotate 90, wzory), w `pdfFactory.ts`:
      kierunki przez macierz tekstu (CID), /Rotate 90, WMode 1 (Identity-V), Type 3, TrueType,
      standardowy Helvetica. Test `tests/integration/textDirections.test.ts`: dla każdej linii
      każdego pliku — brak zmian = identyczny plik, zmiana znaku = poprawny tekst, piksele tylko
      w obrębie linii, qpdf OK, Cofnij = identyczny plik; przesunięcie wzdłuż 45°; font zastępczy
      pionowy; odczyt przez pdf.js (`pdfjs-dist`, dev).
- [x] Ułamki w kopiowaniu: „(7±5)/4”, „(a+b)/2”; spacje i zasięg jednostek z pozycji pióra
      (pochylony tekst miał zlepione słowa).

- [x] Ramka, kursor i zaznaczenie pochylają się z tekstem (wektor `side`), kursor na wysokości
      sąsiedniego znaku (wykładnik, licznik).
- [x] Zrzuty do raportu: `docs/img/etap5b-kierunki.png`, `docs/img/etap5b-wzory.png`
      (`REPORT_DIR=… npx playwright test e2e/reportShots.spec.ts`).
- [x] Dokumentacja (ADR-002 „Realizacja”, PLAN, README), commit końcowy etapu 5b.

## W trakcie

- [ ] Nic — etap 5b zgłoszony, czekam na „dalej” (etap 6: adnotacje).

## Nie zrobione / do rozważenia

- [ ] Form XObjecty (tekst w formularzach na razie nie jest edytowalny).
- [ ] Tryb „Akapit z przelewaniem” (opcjonalny).
- [ ] Łączenie i dzielenie linii akapitu w edycji w miejscu (Enter, Backspace na początku linii).
- Zapis: pełny (`garbage=compact`), nie przyrostowy — przyrostowy zostawiałby stary tekst w pliku.
  Bez żadnych zmian zapisywane są oryginalne bajty.

## Notatki techniczne

- Arkusz: pdfTeX 1.40.25, fonty Type 1 (Latin Modern, podzbiory) z Differences i ToUnicode.
  Kreski pierwiastków i ułamków: `q 1 0 0 1 x y cm [] 0 d 0 J w 0 0 m L 0 l S Q`.
  Pozycjonowanie w matematyce przez `Td` (względem początku poprzedniej linii tekstu).
- MuPDF.js: `PDFObject.resolve()` na brakującym wpisie rzuca wyjątek, a na strumieniu gubi strumień —
  strumienie czytać przez `isStream()`/`readStream()` bez `resolve()`.
- MuPDF `subsetFonts()` nie umie podzbioru CFF Latin Modern („Reserved charstring byte”): font
  zastępczy LM osadzamy jako goły CFF w całości (~60 KB/styl); Noto (TrueType) jako podzbiór.
  `subsetFonts()` na całym dokumencie ruszałby istniejące fonty — robić tylko na kopii roboczej.
- Podzbiory Type 1 z pdfTeX mają tylko użyte glify (np. LMRoman6 w indeksie pierwiastka ma tylko
  „three”), więc wpisanie innej cyfry w indeksie będzie wymagało fontu zastępczego.
- W kontenerze są `pdflatex` i `qpdf`; listy glifów: `/usr/share/texlive/texmf-dist/fonts/map/glyphlist/`
  (`glyphlist.txt` – Apache 2.0, `texglyphlist.txt` – lcdf-typetools).
