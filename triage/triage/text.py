"""Hebrew text as documents hold it: how to compare it, and how to find a quote in it."""

import re
import unicodedata
from datetime import date

_SAME = str.maketrans(
    {"״": '"', "“": '"', "”": '"', "„": '"', "׳": "'", "’": "'", "‘": "'", "–": "-", "—": "-", "־": "-"}
)
_LAST_FORMS = "םןץףך"

# Shorter ones are everywhere, so finding one proves nothing.
SHORTEST_QUOTE = 8


def _letters(text: str) -> tuple[str, list[int]]:
    """Only the letters and digits, and where each was.

    Text from a PDF has spaces, line breaks and punctuation in places that a model does not copy.
    """
    kept: list[str] = []
    places: list[int] = []
    for place, original in enumerate(text):
        for c in unicodedata.normalize("NFKC", original).casefold():
            if c.isalnum():
                kept.append(c)
                places.append(place)
    return "".join(kept), places


def find_quote(text: str, quote: str) -> str | None:
    """The words of the text that a model quoted, as the text itself has them. Null when they are not there."""
    wanted, _ = _letters(quote)
    if len(wanted) < SHORTEST_QUOTE:
        return None
    letters, places = _letters(text)
    start = letters.find(wanted)
    if start != -1:
        return _slice(text, places[start], places[start + len(wanted) - 1] + 1)
    # A PDF can hold "27001 ISO", which a model puts right. The same words in another order are found
    # too, and what is shown is the text of the document.
    words = [(m.start(), m.end(), _letters(m.group())[0]) for m in re.finditer(r"\w+", text)]
    copied = [_letters(w)[0] for w in re.findall(r"\w+", quote)]
    order = sorted(copied)
    for i in range(len(words) - len(order) + 1):
        if sorted(w for _, _, w in words[i : i + len(order)]) == order:
            return _slice(text, words[i][0], words[i + len(order) - 1][1])
    # A model can also add or leave out "the", which is one letter in Hebrew. Any other word has to be there,
    # because one word is enough to turn a condition around.
    plain = [_without_the(w) for w in copied]
    for i in range(len(words) - len(plain) + 1):
        if all(_without_the(w) == p for (_, _, w), p in zip(words[i : i + len(plain)], plain, strict=True)):
            return _slice(text, words[i][0], words[i + len(plain) - 1][1])
    return None


def _without_the(word: str) -> str:
    return word[1:] if len(word) > 2 and word[0] == "ה" else word


def _slice(text: str, start: int, end: int) -> str:
    """Whole words and numbers only: "5 years" out of "15 years" would be another condition."""
    while start > 0 and _goes_on(text, start):
        start -= 1
    while end < len(text) and _goes_on(text, end):
        end += 1
    while end < len(text) and text[end] in ".%)\"'":
        end += 1
    return " ".join(text[start:end].split())


def _goes_on(text: str, at: int) -> bool:
    """Whether a word or a number, such as 2,000,000, stands on both sides of this place."""
    return bool(
        re.match(r"\w\w", text[at - 1 : at + 1])
        or re.match(r"\d[.,]\d", text[at - 1 : at + 2])
        or (at > 1 and re.match(r"\d[.,]\d", text[at - 2 : at + 1]))
    )


def repair_letters(text: str) -> str:
    """Some real files give one Hebrew letter as a Latin one: "ð" for "נ", its code in the old Hebrew table.

    Only inside a word that has Hebrew letters. A whole word of such letters is a broken font, below.
    """

    def repaired(word: re.Match[str]) -> str:
        if not re.search("[א-ת]", word.group()):
            return word.group()
        return re.sub("[à-ú÷]", lambda c: c.group().encode("latin-1").decode("cp1255"), word.group())

    return re.sub("[א-תà-ú÷]+", repaired, text)


def has_broken_letters(text: str) -> bool:
    """Whether a font without a proper list of its letters gave signs in place of Hebrew."""
    letters = [c for c in text if c.isalpha() or unicodedata.category(c) in ("Co", "So")]
    broken = [c for c in letters if "\u00c0" <= c <= "\u00ff" or unicodedata.category(c) in ("Co", "So")]
    return len(broken) > 20 and len(broken) > len(letters) / 5


def is_reversed(text: str) -> bool:
    """Whether Hebrew letters come out in the order of the screen, last letter first.

    Five letters have a form that is used only at the end of a word.
    """
    starts = len(re.findall(rf"(?<![א-ת])[{_LAST_FORMS}](?=[א-ת])", text))
    ends = len(re.findall(rf"(?<=[א-ת])[{_LAST_FORMS}](?![א-ת])", text))
    return starts > 3 and starts > ends


_WORDS = {
    "אחת": 1, "אחד": 1, "שנה": 1, "שנתיים": 2, "שתי": 2, "שני": 2, "שלוש": 3, "שלושה": 3, "ארבע": 4, "ארבעה": 4,
    "חמש": 5, "חמישה": 5, "שש": 6, "שישה": 6, "שבע": 7, "שבעה": 7, "שמונה": 8, "תשע": 9, "תשעה": 9,
    "עשר": 10, "עשרה": 10,
}  # fmt: skip
_SCALES = {"אלף": 1e3, "אלפי": 1e3, "מיליון": 1e6, "מיליוני": 1e6, "מלש": 1e6, 'מלש"ח': 1e6, "מ' ש\"ח": 1e6}


def numbers(text: str) -> set[float]:
    """The numbers that a text states, such as 2,000,000 or "2 מיליון" or "שלוש"."""
    text = text.translate(_SAME)
    found: set[float] = set()
    scales = "|".join(sorted(map(re.escape, _SCALES), key=len, reverse=True))
    for digits, scale in re.findall(rf"(\d+(?:,\d{{3}})*(?:\.\d+)?)\s*({scales})?", text):
        found.add(float(digits.replace(",", "")) * _SCALES.get(scale, 1))
    for word, scale in re.findall(rf"(?<![א-ת])[בלמכהו]?({'|'.join(_WORDS)})(?![א-ת])\s*({scales})?", text):
        found.add(_WORDS[word] * _SCALES.get(scale, 1))
    return found


def years(text: str) -> set[int]:
    """The calendar years that a text names, with those inside a range such as 2023-2025."""
    text = text.translate(_SAME)
    found = {int(y) for y in re.findall(r"(?<!\d)20\d\d(?!\d)", text)}
    for a, b in re.findall(r"(?<!\d)(20\d\d)\s*(?:-|עד)\s*(20\d\d)(?!\d)", text):
        low, high = sorted((int(a), int(b)))
        found.update(range(low, high + 1))
    return found


_MONTHS = ("ינואר", "פברואר", "מרץ", "אפריל", "מאי", "יוני", "יולי", "אוגוסט", "ספטמבר", "אוקטובר", "נובמבר", "דצמבר")
# "15.2.2027", "15/2/27" and "15\2\2027". A PDF can put the full stop of a sentence before a date: ".15.2.2027".
_DAY_FIRST = re.compile(
    r"(?<!\d)(?<!\d[./\\-])(\d{1,2})(?:[./\\](\d{1,2})[./\\]([23]\d)|\s?[./\\-]\s?(\d{1,2})\s?[./\\-]\s?(20\d\d))"
    r"(?!\d|[./\\]\d)"
)
_YEAR_FIRST = re.compile(r"(?<!\d)(20\d\d)[./\\-](\d{1,2})[./\\-](\d{1,2})(?!\d|[./\\-]\d)")
_IN_WORDS = re.compile(rf"(?<!\d)(\d{{1,2}})\s*[בל]?-?\s?({'|'.join(_MONTHS)}|מרס)[\s,.]*(20\d\d)(?!\d)")
_ENGLISH = (
    "january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november",
    "december",
)  # fmt: skip
_TH = r"(?:\s?(?:st|nd|rd|th))?"
# "February 8th , 2027" and "8 February 2027", as booklets in English write them.
_MONTH_FIRST = re.compile(rf"(?<![a-z])({'|'.join(_ENGLISH)})\s+(\d{{1,2}}){_TH}[\s,]*(20\d\d)(?!\d)", re.IGNORECASE)
_DAY_THEN_MONTH = re.compile(
    rf"(?<![\d:./])(?<!no\. )(?<!no )(\d{{1,2}}){_TH}\s+(?:of\s+)?({'|'.join(_ENGLISH)})[\s,]*(20\d\d)(?!\d)",
    re.IGNORECASE,
)


def dates(text: str) -> list[tuple[int, date]]:
    """The full dates that a text states, and where each starts. "32/11.2026", a number of a tender, is none."""
    text = text.translate(_SAME)
    found = [
        (m.start(), int(m[3] or m[5]) % 100 + 2000, int(m[2] or m[4]), int(m[1])) for m in _DAY_FIRST.finditer(text)
    ]
    found += [(m.start(), int(m[1]), int(m[2]), int(m[3])) for m in _YEAR_FIRST.finditer(text)]
    for m in _IN_WORDS.finditer(text):
        month = 3 if m[2] == "מרס" else _MONTHS.index(m[2]) + 1
        found.append((m.start(), int(m[3]), month, int(m[1])))
    for pattern, month_at, day_at in ((_MONTH_FIRST, 1, 2), (_DAY_THEN_MONTH, 2, 1)):
        for m in pattern.finditer(text):
            found.append((m.start(), int(m[3]), _ENGLISH.index(m[month_at].lower()) + 1, int(m[day_at])))
    result = []
    for start, year, month, day in sorted(found):
        try:
            result.append((start, date(year, month, day)))
        except ValueError:
            continue
    return result


def is_only_a_date(text: str) -> bool:
    text = text.translate(_SAME)
    rest = text
    for pattern in (_DAY_FIRST, _YEAR_FIRST, _IN_WORDS, _MONTH_FIRST, _DAY_THEN_MONTH):
        rest = pattern.sub(" ", rest)
    return rest != text and not re.search(r"\w", rest)


def clocks(text: str) -> set[str]:
    """The times of day that a text states, as "09:30"."""
    found = re.findall(r"(?<![\d:])(\d{1,2}):([0-5]\d)(?![\d:])(?:\s?([ap])\.?m\b)?", text, re.IGNORECASE)
    # "2:00 p.m." of a booklet in English is 14:00, and "12:30 a.m." is half past midnight.
    hours = [
        (int(hour) % 12 + 12 * (half.lower() == "p") if half else int(hour), minute) for hour, minute, half in found
    ]
    return {f"{hour:02}:{minute}" for hour, minute in hours if hour < 24}
