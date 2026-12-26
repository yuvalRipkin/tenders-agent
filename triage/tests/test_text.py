import pytest

from triage.text import (
    clocks,
    dates,
    find_quote,
    has_broken_letters,
    is_only_a_date,
    is_reversed,
    numbers,
    repair_letters,
    years,
)

PAGE = """2.3 מחזור ההכנסות של המציע עמד על 2,000,000 ש"ח לפחות בכל אחת מהשנים ,2023 2024 ו.2025-
2.6 בידי המציע תעודת הסמכה תקפה לתקן 27001 ISO לניהול אבטחת מידע."""


def test_a_quote_is_shown_as_the_page_has_it() -> None:
    assert find_quote(PAGE, "בכל אחת מהשנים 2023, 2024 ו-2025.") == "בכל אחת מהשנים ,2023 2024 ו.2025"


def test_a_quote_with_words_in_the_right_order_is_found_where_the_pdf_turned_them() -> None:
    quote = find_quote(PAGE, "תעודת הסמכה תקפה לתקן ISO 27001 לניהול אבטחת מידע")
    assert quote == "תעודת הסמכה תקפה לתקן 27001 ISO לניהול אבטחת מידע."


@pytest.mark.parametrize(
    "quote",
    [
        "מחזור ההכנסות של המציע עמד על 3,000,000 ש״ח לפחות",
        "מחזור ההכנסות של המציע עמד על ש״ח לפחות",
        "2,000,000",
        "",
    ],
)
def test_changed_missing_or_too_short_words_are_no_quote(quote: str) -> None:
    assert find_quote(PAGE, quote) is None


def test_an_added_the_does_not_lose_the_quote_and_another_word_does() -> None:
    page = "ציון סף איכותי: ציון הסף האיכותי הוא 65 נקודות (מתוך 100 נקודות אפשריות)."
    quote = "ציון הסף האיכותי: ציון הסף האיכותי הוא 65 נקודות (מתוך 100 נקודות אפשריות)."
    assert find_quote(page, quote) == page
    page = "המציע רשאי להגיש הצעה משותפת, ובעל ניסיון של שלוש שנים לפחות במתן שירותים"
    assert find_quote(page, "המציע אינו רשאי להגיש הצעה משותפת") is None
    assert find_quote(page, "ובעל ניסיון של חמש שנים לפחות במתן שירותים") is None


@pytest.mark.parametrize(
    ("page", "quote", "expected"),
    [
        ("נדרש ניסיון של 15 שנים לפחות", "5 שנים לפחות", "15 שנים לפחות"),
        ("מחזור שנתי של 2,000,000 שקלים", "מחזור שנתי של 2,000", "מחזור שנתי של 2,000,000"),
        ("בציון של 87.5 לפחות במדד", "5 לפחות במדד", "87.5 לפחות במדד"),
        ("אינו רשאי להגיש", "נו רשאי להגיש", "אינו רשאי להגיש"),
    ],
)
def test_a_quote_never_cuts_a_number_or_a_word(page: str, quote: str, expected: str) -> None:
    assert find_quote(page, quote) == expected


def test_signs_of_a_broken_font_are_noticed() -> None:
    assert has_broken_letters("úðàé ñó ìäùúúôåú áîëøæ äîöéò äåà úàâéã")
    assert not has_broken_letters("תנאי סף: המציע הוא תאגיד רשום, ISO 27001, café")


def test_a_hebrew_letter_that_a_file_stores_as_a_latin_one_is_repaired() -> None:
    assert repair_letters("תðאי סף: ðיסיון של 3 שðים") == "תנאי סף: ניסיון של 3 שנים"
    assert repair_letters("café בישראל, 5÷2, naïve") == "café בישראל, 5÷2, naïve"


def test_direction_marks_and_line_breaks_do_not_matter() -> None:
    assert find_quote("המציע \u200f5\u200e שנים\nלפחות בתחום", "המציע 5 שנים לפחות בתחום")


@pytest.mark.parametrize(
    ("text", "expected"),
    [
        ('2,000,000 ש"ח', 2e6),
        ("2.5 מיליון שקלים", 2.5e6),
        ('3 מלש"ח', 3e6),
        ("לפחות שלושה פרויקטים", 3),
        ("בשלוש השנים", 3),
        ("חמישה מיליון", 5e6),
        ("500 אלף", 5e5),
        ("שנתיים", 2),
    ],
)
def test_numbers_as_tenders_write_them(text: str, expected: float) -> None:
    assert expected in numbers(text)


def test_years_of_a_list_and_of_a_range() -> None:
    assert years("בשנים 2022, 2023 ו-2024") == {2022, 2023, 2024}
    assert years("בשנים 2023-2025") == {2023, 2024, 2025}
    assert years("סך של 120235 שקלים") == set()


def test_text_with_turned_letters_is_noticed() -> None:
    text = "המציע מעסיק מפתחים בעלי ניסיון של שלוש שנים לפחות בתחום אבטחת מידע ואינם קבלנים של אף גוף"
    assert not is_reversed(text)
    assert is_reversed(text[::-1])


def test_reads_the_dates_of_real_files() -> None:
    for text, expected in (
        ("ב 22/11/2026 בשעה 10:00", ["2026-11-22"]),
        ("כנס ב2026\\11\\18בשעה 10:00", ["2026-11-18"]),
        ("ביום .15.2.2027 וביום ,27.12.2026 בשעה .17:00", ["2027-02-15", "2026-12-27"]),
        ("ביום 28 באוקטובר 2026, עד ל17 לדצמבר 2026, 5 מרס 2027", ["2026-10-28", "2026-12-17", "2027-03-05"]),
        ("עד 5.1.27.", ["2027-01-05"]),
        (
            "No later than February 8th , 2027, on January 18th, 2027 or 3 March 2027",
            ["2027-02-08", "2027-01-18", "2027-03-03"],
        ),
        ("the 2nd of May, 2027, in May 2027 and on march 31st 2027", ["2027-05-02", "2027-03-31"]),
        # A number of an addendum and the minutes of an hour are no day.
        ("Addendum No. 2 March 2027, until 13:10 February 2027", []),
        ("ביום 15-12-2026, ביום 15. 12. 2026 או 5 / 1 / 2027", ["2026-12-15", "2026-12-15", "2027-01-05"]),
        # A number of a tender, of a paragraph and of a day that does not exist.
        ("מכרז 32/11.2026 ומכרז 03-2026, סעיף 4.3.1.1 וסעיף 2.3.24.1, 31.2.2027", []),
    ):
        assert [day.isoformat() for _, day in dates(text)] == expected
    assert clocks("בשעה 9:30, עד השעה .14:00, ביחס 25:10") == {"09:30", "14:00"}
    assert clocks("at 2:00 p.m., at 11:30 AM, at 12:15 pm and at 12:05 a.m.") == {"14:00", "11:30", "12:15", "00:05"}


@pytest.mark.parametrize(
    ("text", "expected"),
    [("11 דצמבר 2026", True), (".15.2.2027", True), ("מועד הגשה 15.2.2027", False), ("27001", False)],
)
def test_a_date_alone_says_nothing(text: str, expected: bool) -> None:
    assert is_only_a_date(text) is expected
