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

## W trakcie

- [ ] **Czekam na „dalej” od użytkownika** po pokazaniu zrzutów spike'a.

## Do zrobienia (po „dalej”)

- [ ] Tablice TeX dla glifów bez ToUnicode (np. `summationdisplay`, `integraltext` są teraz
      tokenami atomowymi), wnioskowanie spacji z odstępów (pdfTeX nie zapisuje spacji jako glifów).
- [ ] Linie i akapity z przebiegów (kierunek, linia bazowa, indeksy), kopiowanie Unicode.
- [ ] Edycja przez kilka stringów/operatorów/fontów, wstawianie i usuwanie, font zastępczy tylko dla
      brakujących znaków (nowy zasób strony, podzbiór), ułamek przy zmianie szerokości (wyśrodkowanie
      licznika/mianownika i długość kreski), operatory ' i " (konwersja), Form XObjecty.
- [ ] Zapis: przyrostowy (`saveToBuffer('incremental')`, jak w spike'u) albo pełny — decyzja;
      bez zmian plik oddawany bez zapisu.
- [ ] Worker: model strony, podgląd fragmentu z kopii strony (debounce), zapis.
- [ ] UI: ramka, kursor w miejscu kliknięcia, zaznaczanie (mysz, Shift+strzałki, Ctrl+A, Home/End,
      Ctrl+←/→), niewidoczne pole (IME, AltGr, wklejanie), x² / x₂, paleta symboli, kopiowanie
      Unicode, tryb „Akapit z przelewaniem”, Cofnij/Ponów per zmiana.
- [ ] Usunięcie starego mechanizmu etapu 5 (zastępowanie Fabric, zakrywanie jako tryb normalny).
- [ ] Testowe PDF-y: LaTeX (pdflatex jest w kontenerze), obroty 0/45/90/180/270, skos, odbicie,
      WMode 1, /Rotate 90, Type1/TrueType/CID/Type3.
- [ ] Testy: brak zmian = identyczny content stream i render (0 różnic pikseli) dla każdej linii;
      regresja wizualna (Playwright); round-trip (MuPDF i pdf.js) + qpdf; Cofnij = plik identyczny.
- [ ] Raport ze zrzutami przed/po: poziomo, 90°, ukos, wzory.

## Notatki techniczne

- Arkusz: pdfTeX 1.40.25, fonty Type 1 (Latin Modern, podzbiory) z Differences i ToUnicode.
  Kreski pierwiastków i ułamków: `q 1 0 0 1 x y cm [] 0 d 0 J w 0 0 m L 0 l S Q`.
  Pozycjonowanie w matematyce przez `Td` (względem początku poprzedniej linii tekstu).
- MuPDF.js: `PDFObject.resolve()` na brakującym wpisie rzuca wyjątek, a na strumieniu gubi strumień —
  strumienie czytać przez `isStream()`/`readStream()` bez `resolve()`.
- Podzbiory Type 1 z pdfTeX mają tylko użyte glify (np. LMRoman6 w indeksie pierwiastka ma tylko
  „three”), więc wpisanie innej cyfry w indeksie będzie wymagało fontu zastępczego.
- W kontenerze są `pdflatex` i `qpdf`; listy glifów: `/usr/share/texlive/texmf-dist/fonts/map/glyphlist/`
  (`glyphlist.txt` – Apache 2.0, `texglyphlist.txt` – lcdf-typetools).
