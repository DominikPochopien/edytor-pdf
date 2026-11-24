# ADR-002: Edycja istniejącego tekstu na poziomie glifów (etap 5b)

Status: przyjęta i zrealizowana w etapie 5b (szczegóły i stan: `docs/PROGRESS-5b.md`).
Zastępuje podejście z etapu 5 („linia jako string w jednym stylu, zastąpiona obiektem Fabric.js”).

## Problem

Etap 5 zamieniał klikniętą linię na jeden `TextObject` z fontem zastępczym i usuwał oryginał
redakcją. Na arkuszu z LaTeX-a już samo kliknięcie niszczyło wzory: indeksy, kursywa, pierwiastki
i ułamki ginęły, bo linia była spłaszczana do jednego stringa (`b²−4ac` → `b2 −4ac`,
`∛54` → śmieci). Tego nie da się załatać — model danych był zły.

## Decyzja

Tekst PDF edytujemy tam, gdzie żyje: w content streamie strony, na poziomie operatorów i glifów.

1. **Własny parser content streamu** (czysty TypeScript, `src/domain/pdf-content/`): lekser,
   parser operacji i serializer. Każdy token pamięta swój zakres bajtów, więc serializacja
   niezmienionego strumienia oddaje **te same bajty** (round-trip testowany na wszystkich plikach
   testowych). Zmiana to lista łatek „zastąp bajty [od, do) nowymi”, liczona zawsze od oryginału.
2. **Model glifów** (`src/domain/pdf-text/`): interpreter operatorów (q/Q, cm, BT/ET, Tf, Tm, Td,
   TD, T*, TL, Tc, Tw, Tz, Ts, Tr, Tj, TJ, ', ", kolory, ścieżki) daje dla każdego glifu: kod,
   glyph ID / nazwę glifu, font (zasób), rozmiar, macierz tekstu i CTM, kolor, tryb renderowania,
   odstępy (Tc, Tw, Tz, TL, Ts, korekty TJ) i odwołanie do źródłowego operatora i elementu
   stringu. Metryki i mapowania fontów czyta warstwa infrastruktury (MuPDF.js: obiekty PDF, pliki
   fontów, render) i przekazuje do domeny jako zwykłe dane.
3. **Przebiegi (runs)**: kolejne glify z tym samym fontem, rozmiarem, linią bazową i kierunkiem.
   Linia to ciąg przebiegów w jednym kierunku; akapit to ciąg linii. Indeks górny/dolny (inna linia
   bazowa, mniejszy rozmiar), kursywa, pogrubienie i symbole zostają osobnymi przebiegami.
4. **Minimalna zmiana przy zapisie**: przepisujemy tylko elementy stringów, w których zmieniły się
   znaki. Nowe kody bierzemy z tego samego fontu. Różnicę szerokości kompensujemy tylko w obrębie
   segmentu (do najbliższej przerwy ≥ 1 em lub tabulacji): korekta liczby w TJ albo argumentu
   Td/TD na granicy segmentu; reszta strumienia — bajt w bajt bez zmian. Brak zmian = plik
   oddawany bez ponownego zapisu.
5. **Fonty wpisywanych znaków**: (a) ten sam osadzony font, jeśli w programie fontu jest glif
   (Type 1: CharStrings po odszyfrowaniu eexec; TrueType/CFF: tablice fontu przez MuPDF) i kod
   w kodowaniu fontu, który do niego prowadzi; (b) w przeciwnym razie tylko brakujące znaki
   dostają font zastępczy (Latin Modern dla TeX-a, Noto dla reszty) jako nowy zasób strony
   (podzbiór), z tym samym rozmiarem, macierzą i linią bazową; istniejące zasoby nietknięte;
   (c) panel pokazuje krótką informację, które znaki poszły do fontu zastępczego.
6. **Mapowanie glif → Unicode**, po kolei: ToUnicode; kodowanie fontu z Differences i nazwy
   glifów (Adobe Glyph List + lista TeX z lcdf-typetools); wbudowane tablice fontów TeX (CMR, CMMI,
   CMSY, CMEX, CMBX, CMTI, MSAM, MSBM, LM…); na końcu **token atomowy** — glif bez znaczenia
   Unicode zostaje oryginalnym kształtem: można go zaznaczyć, przeskoczyć kursorem i usunąć, ale
   nigdy nie jest „odgadywany” jako litera.
7. **Struktury matematyczne**: kreski ułamków i pierwiastków to ścieżki (w pdfTeX:
   `0 0 m w 0 l S` po `cm`). Wykrywamy je geometrycznie (pozioma, cienka, nad/pod glifami) i wiążemy
   z glifami pod/nad. Zmiana szerokości tekstu pod kreską pierwiastka lub w liczniku/mianowniku
   ułamka zmienia długość kreski; bez zmiany szerokości kreska jest nietknięta. Edycja cyfry
   w indeksie zostaje w indeksie (ten sam przebieg, ten sam rozmiar i Ts/macierz).
8. **Kierunki**: kierunek linii to wektor przesunięcia glifu w przestrzeni strony
   (Trm × CTM, z /Rotate), więc działa 0°, 90°, 180°, 270°, ukosy, pochylenie i odbicie;
   WMode 1 przesuwa w pionie. Glify o różnych kierunkach nigdy nie trafiają do jednej linii.
   Ramka, kursor i zaznaczenie to czworokąty glifów w tym samym układzie.
9. **Podgląd = wynik**: w trakcie edycji worker nanosi łatki na tymczasową kopię strony i MuPDF
   renderuje zmieniony fragment (debounce ok. 100 ms); do czasu nowego renderu widać poprzedni.
   Kursor i zaznaczenie rysuje UI z czworokątów glifów; wpisywanie przez niewidoczne pole tekstowe
   (polskie znaki, AltGr, wklejanie, IME). Fabric.js nie zasłania oryginału.
10. **Edytor**: domyślnie edycja w miejscu (bez przelewania); opcjonalnie „Akapit z przelewaniem”
    z zachowaniem stylów przebiegów. Cofnij/Ponów działa na pojedynczych zmianach znaków; łatki
    liczone są od oryginału, więc cofnięcie wszystkiego daje oryginalne bajty.

## Co usuwamy z etapu 5

- Zasadę „LaTeX zawsze dostaje font zastępczy”.
- Zastępowanie linii/akapitu jednym obiektem Fabric.js z jednym stylem.
- Zakrywanie prostokątem jako tryb normalny. Zostaje tylko dla liter będących obrazem (skan
  z niewidoczną warstwą OCR) — z obecnym ostrzeżeniem.

## Konsekwencje i ryzyka

- Parser content streamu to nowy, krytyczny kod: testy round-trip na wszystkich plikach testowych,
  testy jednostkowe leksera (stringi z nawiasami i escape'ami, hex, komentarze, obrazy inline).
- Tekst w Form XObjectach (np. nagłówki z innych programów) wymaga zmiany strumienia formularza,
  który może być współdzielony między stronami — wtedy kopiujemy formularz dla edytowanej strony.
- Fonty Type 3 (glify to procedury rysujące): edycja tylko glifami, które font już ma.
- Kerning i ligatury: wstawione znaki dostają szerokości z /Widths bez kerningu (jak w PDF bez
  kerningu); istniejące korekty TJ zostają.
- Fonty bez /Widths (standardowe 14) — szerokości z metryk MuPDF.

## Realizacja — różnice wobec planu

- Podgląd: zamiast renderu samego fragmentu z tymczasowej kopii strony edycje są nanoszone na
  otwarty w workerze dokument (który nigdy nie jest zapisywany — zapis zawsze startuje od
  oryginalnych bajtów). MuPDF renderuje więc całą stronę z naniesionymi zmianami; nowa bitmapa
  pojawia się 100 ms po ostatniej zmianie, a do tego czasu widać poprzednią. Dzięki temu warstwa
  tekstu, wyszukiwanie i miniatury też pokazują wynik.
- Każda zmiana (znak, usunięcie, wklejenie) to osobny krok Cofnij/Ponów; edycje strony są
  stosowane po kolei od oryginału (z pamięcią pośrednich stanów), więc cofnięcie wszystkiego
  daje oryginalne bajty, a plik bez zmian jest zapisywany bez ponownego zapisu.
- Font zastępczy: Noto (TrueType) jest osadzany jako podzbiór; Latin Modern (CFF) w całości
  (~60 KB na styl), bo podzbiór CFF w MuPDF zawodzi na tych fontach. Przed fontem zastępczym
  próbowane są inne fonty tej samej linii (np. cyfra przy kursywie matematycznej trafia do fontu
  prostego, jak w TeX-u).
- Spacje: pdfTeX nie zapisuje spacji jako znaków — odstęp ≥ 0,3 em czytamy jako spację, a wpisana
  spacja w foncie bez glifu spacji to odstęp TJ 1/3 em.
- Nie zrobione: tekst w Form XObjectach nie jest edytowalny; opcjonalny tryb „Akapit
  z przelewaniem”; łączenie linii akapitu (Enter/Backspace na granicy linii nic nie robią).
