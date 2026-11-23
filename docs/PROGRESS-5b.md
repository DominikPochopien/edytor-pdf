# Etap 5b – postęp (edycja tekstu na poziomie glifów)

Plan i decyzje: `docs/ADR-002-text-editing.md`. Ten plik pozwala wznowić pracę w nowej sesji:
co jest zrobione, co w trakcie, co zostało. Aktualizowany przy każdym commicie etapu 5b.

Uzgodniony sposób pracy (od użytkownika): ADR → spike na arkuszu (zrzuty 4 przypadków) →
**czekać na „dalej”** → pełna implementacja z testami → raport ze zrzutami (poziomo, 90°, ukos,
wzory). Commit po każdym działającym kroku.

## Zrobione

- [x] ADR-002 (`docs/ADR-002-text-editing.md`).

## W trakcie

- [ ] Spike na `public/przyklad.pdf` (arkusz z pdfTeX): 49→50 w `b²−4ac = 49 − 24 = 25`,
      5→6 w liczniku `7 ± 5`, cyfra pod `∛`, `B. 3`→`B. 4`; zrzuty przed/po; Cofnij = oryginał.

## Do zrobienia (po „dalej”)

- [ ] Lekser/parser/serializer content streamu + testy (round-trip bajt w bajt).
- [ ] Fonty: /Widths, /W, ToUnicode (CMap), Encoding + Differences, AGL + lista TeX, tablice TeX,
      Type 1 (eexec → CharStrings, wbudowane kodowanie), TrueType/CFF przez MuPDF, Type 3, CID.
- [ ] Interpreter → glify, przebiegi, linie, akapity (kierunki, WMode 1, /Rotate).
- [ ] Ścieżki: kreski ułamków i pierwiastków, wiązanie z glifami.
- [ ] Edycja: łatki minimalne, segmenty, kompensacja szerokości, kreski, font zastępczy tylko dla
      brakujących znaków (nowy zasób, podzbiór).
- [ ] Worker: model strony, podgląd fragmentu z kopii strony (debounce), zapis.
- [ ] UI: ramka, kursor w miejscu kliknięcia, zaznaczanie (mysz, Shift+strzałki, Ctrl+A, Home/End,
      Ctrl+←/→), niewidoczne pole (IME, AltGr, wklejanie), x² / x₂, paleta symboli, kopiowanie
      Unicode, tryb „Akapit z przelewaniem”, Cofnij/Ponów per zmiana.
- [ ] Usunięcie starego mechanizmu etapu 5 (zastępowanie Fabric, zakrywanie jako tryb normalny).
- [ ] Testowe PDF-y: arkusz, LaTeX (pdflatex jest w kontenerze), obroty 0/45/90/180/270, skos,
      odbicie, WMode 1, /Rotate 90, indeksy/ułamki/pierwiastki, Type1/TrueType/CID/Type3.
- [ ] Testy: brak zmian = identyczny content stream i render (0 różnic pikseli) dla każdej linii;
      regresja wizualna (Playwright); round-trip (MuPDF i pdf.js) + qpdf; 4 przypadki z arkusza + Cofnij = plik identyczny.
- [ ] Raport ze zrzutami przed/po: poziomo, 90°, ukos, wzory.

## Notatki techniczne

- Arkusz: pdfTeX 1.40.25, fonty Type 1 (Latin Modern, podzbiory) z Differences i ToUnicode.
  Kreski pierwiastków i ułamków: `q 1 0 0 1 x y cm [] 0 d 0 J w 0 0 m L 0 l S Q`.
  Pozycjonowanie w matematyce przez `Td` (względem początku poprzedniej linii tekstu).
- W kontenerze są `pdflatex` i `qpdf`; listy glifów: `/usr/share/texlive/texmf-dist/fonts/map/glyphlist/`
  (`glyphlist.txt` – Apache 2.0, `texglyphlist.txt` – lcdf-typetools).
