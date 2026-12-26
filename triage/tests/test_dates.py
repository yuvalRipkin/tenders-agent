from datetime import date

import pytest
from conftest import ANSWERS, BOOKLET

from triage.contract import DateKind, DateStatus, Document
from triage.dates import Claim, Deadline, FoundDate, Period, Unit, in_order, names_another_date, read_date
from triage.documents import Part, ReadDocument
from triage.reading import Place

DEADLINE = Deadline(date(2027, 1, 10), "10:00")
NOTICE = Document(id="N", name="הודעה", file="n.pdf", published_at="2026-12-13T08:00:00.000Z")


def find(
    quote: str, day: str | None, time: str | None = None, period: Period | None = None,
    kind: DateKind = DateKind.SUBMISSION, document: Document = BOOKLET, deadline: Deadline | None = DEADLINE,
) -> FoundDate:  # fmt: skip
    read = ReadDocument(document, [Part(1, quote)])
    place = Place(read.source(read.parts[0], quote), read, read.parts[0], 0)
    return read_date(kind, "סיכום", place, Claim(day, time, period), deadline.day if deadline else None)


def test_a_date_and_a_time_count_only_when_the_quote_states_them() -> None:
    quote = "מועד אחרון להגשת הצעות ב 15/12/2026 בשעה 14:00"
    assert (find(quote, "2026-12-15", "14:00").day, find(quote, "2026-12-15", "14:00").time) == (
        date(2026, 12, 15),
        "14:00",
    )
    # The hour is the one of the quote, also when the model left it out.
    assert [find(quote, "2026-12-15", t).time for t in (None, "12:00")] == ["14:00", "14:00"]
    assert find("כנס ביום 5.1.2027 בין 9:30 ל-11:00", "2027-01-05", "9:30").time == "09:30"
    # A day and a month in the wrong order, and one wrong part.
    assert find("הגשה עד 5.12.2026", "2026-05-12").day == date(2026, 12, 5)
    assert find(quote, "2025-12-15").day == date(2026, 12, 15)
    assert find("4.3.24 שאלות יוגשו עד ליום 10.12", "2026-12-10").day is None
    assert find("נדחה מיום 15.12.2026 ליום 20.12.2026", "2026-12-25").day is None
    assert find("המועד יפורסם בהמשך", "2026-12-15").day is None
    # The model left the day out: the one date of the quote counts, and one of two does not.
    assert find("את ההצעה יש להגיש לא יאוחר מיום 8.2.27 בשעה 13:00", None).day == date(2027, 2, 8)
    assert find("Bids should be submitted no later than February 8th, 2027, at 13:00", None).day == date(2027, 2, 8)
    assert find("נדחה מיום 15.12.2026 ליום 20.12.2026", None).day is None
    assert find("המועד יפורסם בהמשך", None).day is None
    assert find("Last date for submission of queries: January 18th , 2027", None).day == date(2027, 1, 18)
    assert find("המציעים רשאים לפנות לרשות בבקשה להבהרות עד 18.1.2027.", None).day == date(2027, 1, 18)
    # A number of a paragraph, a part of one more date, a count from the date and a date that was put off.
    assert find("4.3.24 שאלות יוגשו בכתב", None).day is None
    assert find("4.3.24 שאלות יוגשו עד ליום 10.12", None).day is None
    assert find("שאלות הבהרה יוגשו עד 10 ימי עבודה לפני 8.2.2027", None).day is None
    assert find("המועד שנקבע ליום 15.12.2026 נדחה, מועד חדש יפורסם", None).day is None
    assert find("Questions may be sent up to 10 days before February 8th, 2027", None).day is None
    # The hour of a booklet in English.
    assert find("Bids shall be submitted no later than February 8, 2027 at 2:00 p.m.", None).time == "14:00"
    # A period keeps having no day of its own, also when its quote names the deadline.
    assert find("ההצעה בתוקף 90 יום מיום 8.2.2027", None, kind=DateKind.OFFER_VALIDITY).day is None


VALID = "תוקף ההצעה הוא 90 יום לאחר המועד האחרון להגשת הצעות."


@pytest.mark.parametrize(
    ("quote", "count", "unit", "expected"),
    [
        (VALID, 90, Unit.DAYS, date(2027, 4, 10)),
        (VALID, 60, Unit.DAYS, None),
        (VALID, 90, Unit.MONTHS, None),
        ("ההצעה בתוקף שלושה חודשים מהמועד האחרון להגשת ההצעות", 3, Unit.MONTHS, date(2027, 4, 10)),
        ("ההצעה בתוקף 90 ימי עבודה מהמועד האחרון להגשת הצעות", 90, Unit.DAYS, None),
        # A real booklet counts it from another day.
        ("הערבות בתוקף 90 יום ממועד הגשת הערבות", 90, Unit.DAYS, None),
        ("תונפק 90 יום לפני המועד האחרון להגשת הצעות", 90, Unit.DAYS, None),
        ("יפורט בדרישת עורך המכרז להגשתה, ויהיה 90 יום ממועד יצירת הדרישה", 90, Unit.DAYS, None),
    ],
)
def test_a_period_is_counted_from_the_deadline_only_when_the_quote_says_so(
    quote: str, count: int, unit: Unit, expected: date | None
) -> None:
    found = find(quote, None, period=Period(count=count, unit=unit), kind=DateKind.OFFER_VALIDITY)
    assert (found.day, found.is_counted) == (expected, expected is not None)


def test_a_period_is_not_counted_without_the_deadline_of_the_official_page() -> None:
    period = Period(count=90, unit=Unit.DAYS)
    assert find(VALID, None, period=period, kind=DateKind.OFFER_VALIDITY, deadline=None).day is None


def test_the_official_page_decides_which_deadline_stands_and_not_the_latest_document() -> None:
    """As in a real tender: the answers, published last, still give the date that a notice had put off."""
    booklet = find("מועד אחרון להגשת הצעות 15/12/2026", "2026-12-15")
    notice = find("הארכת המועד להגשת הצעות עד ליום 10.1.2027", "2027-01-10", document=NOTICE)
    answers = find("המועד נדחה לתאריך 20.12.2026 בשעה 10:00", "2026-12-20", "10:00", document=ANSWERS)
    found = in_order([booklet, notice, answers], DEADLINE)
    assert [(d.day, d.status) for d in found] == [
        (date(2026, 12, 15), DateStatus.REPLACED),
        (date(2026, 12, 20), DateStatus.REPLACED),
        (date(2027, 1, 10), DateStatus.STANDS),
    ]


def test_a_deadline_that_the_official_page_does_not_have_is_unclear() -> None:
    typo = find("מועד אחרון להגשת הצעות 10/01/2026", "2026-01-10")
    assert [d.status for d in in_order([typo], DEADLINE)] == [DateStatus.UNCLEAR]
    other_hour = find("מועד אחרון להגשת הצעות 10/01/2027 בשעה 14:00", "2027-01-10", "14:00")
    assert [d.status for d in in_order([other_hour], DEADLINE)] == [DateStatus.UNCLEAR]


def test_a_later_document_replaces_another_date_and_one_document_with_two_is_unclear() -> None:
    kind = DateKind.ANSWERS
    first = find("מענה ב 03/12/2026", "2026-12-03", kind=kind)
    later = find("תשובות יפורסמו עד 17.12.2026", "2026-12-17", kind=kind, document=NOTICE)
    assert [d.status for d in in_order([first, later], DEADLINE)] == [DateStatus.REPLACED, DateStatus.STANDS]
    again = find("מענה ב 17/12/2026", "2026-12-17", kind=kind)
    assert {d.status for d in in_order([first, again], DEADLINE)} == {DateStatus.UNCLEAR}
    undated = find(
        "מענה ב 17/12/2026", "2026-12-17", kind=kind, document=NOTICE.model_copy(update={"published_at": None})
    )
    assert {d.status for d in in_order([first, undated], DEADLINE)} == {DateStatus.UNCLEAR}


def test_the_same_date_is_listed_once_with_its_hour_and_its_places() -> None:
    with_hour = find("הגשה עד 10/01/2027 בשעה 10:00", "2027-01-10", "10:00")
    without = find("הארכה עד ליום 10.1.2027", "2027-01-10", document=NOTICE)
    third = find("ההגשה עד 10.1.2027", "2027-01-10")
    [found] = in_order([with_hour, without, third], DEADLINE)
    assert (found.time, found.place.source.document_id) == ("10:00", "A1")
    assert [p.source.document_id for p in found.also_at] == ["N", "A1"]


def test_a_date_is_as_new_as_the_latest_document_that_gives_it() -> None:
    kind = DateKind.QUESTIONS
    old = find("שאלות עד 10.12.2026", "2026-12-10", kind=kind)
    with_hour = find("שאלות עד 17.12.2026 בשעה 14:00", "2026-12-17", kind=kind)
    notice = find("שאלות עד 17.12.2026", "2026-12-17", kind=kind, document=NOTICE)
    found = in_order([old, with_hour, notice], DEADLINE)
    assert [(d.time, d.status) for d in found] == [(None, DateStatus.REPLACED), ("14:00", DateStatus.STANDS)]


def test_a_later_document_extends_a_guarantee_and_a_moved_conference_is_unclear() -> None:
    def two(kind: DateKind) -> list[DateStatus]:
        first = find("עד יום 15.4.2027", "2027-04-15", kind=kind)
        return [
            d.status
            for d in in_order([first, find("עד יום 15.5.2027", "2027-05-15", kind=kind, document=NOTICE)], None)
        ]

    assert two(DateKind.GUARANTEE_VALIDITY) == [DateStatus.REPLACED, DateStatus.STANDS]
    assert two(DateKind.CONFERENCE) == [DateStatus.UNCLEAR, DateStatus.UNCLEAR]


def test_a_meeting_and_a_tour_on_one_day_stay_two() -> None:
    meeting = find("כנס מציעים ביום 5.1.2027 בשעה 10:00", "2027-01-05", kind=DateKind.CONFERENCE)
    tour = find("סיור חובה באתר ביום 5.1.2027", "2027-01-05", kind=DateKind.CONFERENCE)
    assert [d.status for d in in_order([meeting, tour], DEADLINE)] == [DateStatus.STANDS, DateStatus.STANDS]


def test_two_other_events_on_one_day_stay_two_and_those_without_a_date_come_last() -> None:
    events = [
        find("הדגמה תתואם בהמשך", None, kind=DateKind.OTHER),
        find("ראיונות ביום 1.2.2027", "2027-02-01", kind=DateKind.OTHER),
        find("הדגמות ביום 1.2.2027", "2027-02-01", kind=DateKind.OTHER),
    ]
    assert [d.day for d in in_order(events, DEADLINE)] == [date(2027, 2, 1), date(2027, 2, 1), None]


def test_a_page_with_a_date_of_the_tender_that_is_not_in_the_list_is_noticed() -> None:
    known = find("מועד אחרון להגשת הצעות ב 15/12/2026", "2026-12-15")
    for text, is_missing in (
        ("מועד אחרון להגשת הצעות ב 15/12/2026", False),
        ("מועד אחרון להגשת שאלות הבהרה ב 22/11/2026", True),
        ("ניסיון תעסוקתי מיום 01.01.2022 ועד למועד האחרון להגשת ההצעות", False),
    ):
        assert names_another_date(Part(2, text), [known]) is is_missing
