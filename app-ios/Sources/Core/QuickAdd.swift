import Foundation

/// The quick add parser of `shared/quick-add.ts`: one line of text becomes a title plus a due date, repeat, priority,
/// reminders, project, and labels. The patterns are the TS source's, translated by `JSRegex`, so a rule change
/// on either side reads the same. The rules and their reasons are in `docs/decisions/quick-add.md`.
public enum QuickAdd {
    public typealias TokenKind = API.TokenKind
    public typealias Token = API.QuickAddToken
    public typealias Parsed = API.ParsedQuickAdd
    public typealias Options = API.ParseOptions


    static let weekdayNames = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"]
    static let monthNames = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"]

    static let weekday =
        #"(?:mon(?:day)?|tue(?:s(?:day)?)?|wed(?:nesday)?|thu(?:r(?:s(?:day)?)?)?|fri(?:day)?|sat(?:urday)?|sun(?:day)?)"#
    /// Two or more weekdays joined by spaces, commas, slashes, `and`, or `&`, as in `mon, wed and fri`.
    static let weekdaySeparator = #"(?:\s*[,/&]\s*(?:and\s+)?|\s+(?:and\s+)?)"#
    static let weekdayList = #"\#(weekday)\b(?:\#(weekdaySeparator)\#(weekday)\b)+"#
    static let slashedWeekdays = JSRegex(#"^\#(weekday)(?:\s*/\s*\#(weekday))+$"#, ignoreCase: true)
    static let weekdayWord = JSRegex(weekday, ignoreCase: true)
    static let month =
        #"(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)"#
    static let ordinal = #"\d{1,2}(?:st|nd|rd|th)?"#
    /// A valid numeric day-of-month ordinal (`1st` to `31st` with matching suffix), so `0th`, `32nd`, and `25st` stay text.
    static let dayOrdinal = #"(?:[23]?1st|2?2nd|2?3rd|(?:[4-9]|1\d|2[04-9]|30)th)"#
    static let ordinalWords = [
        "first", "second", "third", "fourth", "fifth", "sixth", "seventh", "eighth", "ninth", "tenth", "eleventh",
        "twelfth", "thirteenth", "fourteenth", "fifteenth", "sixteenth", "seventeenth", "eighteenth", "nineteenth",
        "twentieth",
    ]
    /// A day number as dictation sometimes writes it, from `first` to `thirty-first`.
    static let spelledOrdinal =
        #"(?:(?:twenty|thirty)(?:-|\s*)(?:\#(ordinalWords.prefix(9).joined(separator: "|")))|\#(ordinalWords.joined(separator: "|"))|thirtieth)"#
    static let spelledOrdinalWord = JSRegex(
        #"(?:(twenty|thirty)[-\s]*)?\b(\#(ordinalWords.joined(separator: "|"))|thirtieth)\b"#
    )
    /// Which weekday of the month, as in `every 3rd Monday` or `every last Friday`.
    static let nthWords = ["first", "second", "third", "fourth"]
    static let nth = #"(?:[1-4](?:st|nd|rd|th)|\#(nthWords.joined(separator: "|"))|last)"#
    /// Any day ordinal, so `5th Monday`, which most months lack, can be claimed as text rather than half read.
    static let anyOrdinal = #"(?:\d{1,2}(?:st|nd|rd|th)|\#(spelledOrdinal))"#
    /// `mo` is listed before `m` everywhere, so months never read as minutes.
    static let dayUnit = #"(?:d(?:ays?)?|w(?:ks?|eeks?)?|mo(?:s|nths?)?|y(?:rs?|ears?)?)"#
    static let clockUnit = #"(?:m(?:ins?|inutes?)?|h(?:rs?|ours?)?)"#
    static let beforeUnit = #"(?:m(?:ins?|inutes?)?|h(?:rs?|ours?)?|d(?:ays?)?|w(?:ks?|eeks?)?)"#

    /// A month and day in either order, as in `Dec. 25`, `October the 20th`, `the 1st of December`, or `the third of
    /// May`, optionally after the weekday it falls on, which the date overrides. These come before a bare weekday, since
    /// the first alternative that matches wins. A spelled-out day before the month needs `of`, so `the first May draft`
    /// stays text.
    static let monthDay =
        #"(?:\#(month)(?:\.\s*|\s+)(?:the\s+)?(?:\#(spelledOrdinal)|\#(ordinal))|(?:the\s+)?(?:(?:\d{1,2}(?:st|nd|rd|th)|\#(spelledOrdinal))\s+of|\#(ordinal))\s+\#(month))"#
    static let monthDate = #"(?:\#(weekday),?\s+)?\#(monthDay)(?:,?\s+(?:19|20)\d\d)?"#

    static let date = [
        "today|tonight|tomorrow|tmrw?|tom|eod|eow",
        #"(?:next|nxt)\s+(?:week|\#(weekday))"#,
        monthDate,
        weekday,
        #"in\s+\d+\s*\#(dayUnit)"#,
        #"\d+(?:d|wks?|w|mos?)"#,
        #"the\s+(?:\#(anyOrdinal)|last)\s+\#(weekday)\b(?:\s+of\s+(?:the\s+month|\#(month)\b))?"#,
        #"(?:(?:the\s+|(?<!\b(?:every|each)\s+))\#(dayOrdinal)|the\s+\#(spelledOrdinal))(?!\s+(?:(?:of\s+)?\#(month)|\#(weekday))\b)(?:\s+of\s+the\s+month)?"#,
        #"\d{1,2}/\d{1,2}(?:/(?:\d{4}|\d{2}))?"#,
    ].joined(separator: "|")
    /// `@` followed by a space means `at`, as in `Oct 2 @ 3pm`, while `@name` is a label.
    static let at = #"(?:at|@)\s+"#
    /// A phrase that may follow a bare hour, so `at 10 tomorrow` is a time while `at 3 options` and `at 3 on the list`
    /// stay text.
    static let afterBareHour =
        #"(?:on\s+)?(?:\#(date))(?![\w!]|[/:]\d)|in\s+\d|(?:every|each)\s+(?:\d+\s*\#(dayUnit)|other|day|week|month|year|weekday|workday|\#(weekday)|\#(month)|\#(dayOrdinal)|\#(nth))\b|(?:daily|weekdays|weekly|monthly|yearly|remind|urgent|important|p[1-4]|r\d+[mhdw])\b"#
    /// A bare four-digit 19xx or 20xx reads as a year unless `at` comes first. A bare hour, as in `at 10`, needs `at`
    /// and no ordinary word after it.
    static let time =
        #"noon|midnight|\d{1,2}(?::\d{2})?(?:\s*[ap]m|[ap])|\d{1,2}:\d{2}|(?<=(?:\bat|@)\s+)\d{4}|(?!(?:19|20)\d\d)\d{4}|(?<=(?:\bat|@)\s+)(?:1\d|2[0-3]|[1-9])(?![\d:%]|[.,]\d|\s+(?!\#(afterBareHour))[a-z])"#
    /// Minutes and hours from now. A spelled-out unit needs `in`, since `study 2 hours` is a length, not a time.
    static let moment = #"in\s+\d+(?:\s*\#(clockUnit))?|\d+\#(clockUnit)|\d+\s+(?:mins?|hrs?)"#
    /// A comma may sit between a day and its time, as in `Oct 19, 10am`, which is how dictation writes them.
    static let dateTime =
        #"(?:(?:on\s+)?(?<date1>\#(date))(?:,?\s+(?:\#(at))?(?<time1>\#(time)))?|(?:\#(at))?(?<time2>\#(time))(?:,?\s+(?:on\s+)?(?<date2>\#(date)))?|(?<moment>\#(moment)))"#

    /// `#` and `@` start a name or a handle, so `@5pm` and `@tom` stay text.
    static let before = #"(?<![\w#@!$€£]|\d[/:.])"#
    static let after = #"(?![\w!]|[/:]\d)"#

    static let nameContext = "call|text|email|ping|ask|tell|meet|see|visit|thank|invite|message|dm|cc|with|and|to|for|from"
    static let phraseWords = "at|noon|midnight|tonight|remind|every|urgent|important|\(weekday)|\(month)"
    static let address = "apt|apartment|unit|suite|ste|flat|room|rm|floor|fl|bldg|building|box"
    static let street =
        "st|street|ave|avenue|rd|road|blvd|boulevard|ln|lane|drive|ct|court|pl|place|sq|square|hwy|pkwy|terrace|way"

    static let afterMonth = #"(?<!\b\#(month)(?:\.\s*|\s+)(?:the\s+)?)"#
    static let ordinalFollow =
        #"at\s+(?:\d|noon\b|midnight\b)|(?:noon|midnight|p[1-4]|urgent|important|remind|r\d+[mhdw]|\#(month)|\#(weekday))\b|of\s+(?:(?:the|each|every)\s+month|\#(month))\b|(?:every|each)\s+(?:\d+\s*\#(dayUnit)|other|day|week|month|year|weekday|workday|\#(weekday)|\#(month)|\#(dayOrdinal)|\#(nth))\b|(?:daily|weekdays|weekly|monthly|yearly|annually)\b(?!\s+(?!(?:\#(phraseWords))\b)[a-z]+(?![\w'’]))"#

    /// Context guards for words that are also ordinary title text. Each match is masked out before the date,
    /// recurrence, and reminder rules run, so those rules never see it.
    static let guards: [JSRegex] = [
        JSRegex(#"(?<!\b(?:every|each|the)\s+)\#(afterMonth)(?<!\w)\d{1,2}(?:st|nd|rd|th)\s+\#(weekday)\b"#, ignoreCase: true),
        JSRegex(
            #"\#(afterMonth)(?<!\b(?:months?|monthly)\s+(?:on\s+)?the\s+)(?<!\w)\d{1,2}(?:st|nd|rd|th)(?:(?=[-/]\w)|(?=\s+(?!(?:\#(ordinalFollow)))[a-z]))|(?<=\w[-/])\d{1,2}(?:st|nd|rd|th)(?!\w)"#,
            ignoreCase: true
        ),
        JSRegex(#"\b(?!tom\b)[Tt][Oo][Mm]\b"#),
        JSRegex(#"(?<=\b(?:\#(nameContext))\s+)tom\b"#, ignoreCase: true),
        JSRegex(
            #"(?<!\#(weekday)\b\#(weekdaySeparator))\b(?:tom|sun|sat|wed|daily|weekdays|weekly|monthly|yearly)\b(?=\s+(?!(?:\#(phraseWords)|and\s+\#(weekday))\b|(?:on\s+)?(?:the\s+(?:\d|last\b|\#(spelledOrdinal))|\#(dayOrdinal)\b))[a-z]+(?![\w'’]))"#,
            ignoreCase: true
        ),
        JSRegex(#"(?<=\b(?:\#(address))\.?\s+)\d[\w:/]*"#, ignoreCase: true),
        JSRegex(#"(?<!\w)\d[\w:/]*(?=\s+(?:[\w.]+\s+)?(?:\#(street))\b)"#, ignoreCase: true),
        JSRegex(#"(?<!\b(?:[Ee]very|[Ee]ach|EVERY|EACH)\s+)\b(?:may|march)(?=\s+(?:the\s+)?\#(spelledOrdinal)\b)"#),
        JSRegex(
            #"(?<=\bthe\s+)\#(spelledOrdinal)(?=\s+(?!(?:at|(?:of\s+)?\#(month)|of\s+the\s+month|\#(weekday)|p[1-4]|remind)\b)[a-z])"#,
            ignoreCase: true
        ),
        JSRegex(
            #"(?<=\bthe\s+)(?<!\b(?:months?|monthly)\s+(?:on\s+)?the\s+)(?:\#(anyOrdinal)|last)\s+\#(weekday)\b(?=\s+(?!(?:\#(phraseWords)|of)\b)[a-z]+(?![\w'’]))"#,
            ignoreCase: true
        ),
    ]

    /// Extra guards for speech. A bare four-digit number is not a time without `at`, compact units such as `5m` or
    /// `2d` are typing shorthands, `Tuesday's` and `today's` name something rather than set a date, ordinals before
    /// speech-only prose like `urgent`/`important` stay text, and a weekday inside a name or before an event stays
    /// text. A 12-hour clock time without am or pm, such as `3:30`, is ambiguous in speech and stays text.
    static let spokenGuards: [JSRegex] = [
        JSRegex(
            #"(?<![\w#@!$€£:/.])(?<!\bat\s+)(?<!(?:\#(month)\.?\s+(?:\#(spelledOrdinal)|\#(ordinal))|\s\#(month)),?\s)\d{4}(?![\w:/])"#,
            ignoreCase: true
        ),
        JSRegex(
            #"\#(afterMonth)(?<!\b(?:months?|monthly)\s+(?:on\s+)?the\s+)(?<!\w)\d{1,2}(?:st|nd|rd|th)(?=\s+(?:urgent|important|r\d+[mhdw])\b)"#,
            ignoreCase: true
        ),
        JSRegex(
            #"(?<![\w#@!$€£.])r?\d+(?:mos?|m(?:ins?)?|h(?:rs?)?|d|w(?:ks?)?|y(?:rs?)?)(?![\w!])"#,
            ignoreCase: true
        ),
        JSRegex(#"(?<!\bin\s+)(?<![\w.])\d+\s+(?:mins?|hrs?)\b(?!\s+before)"#, ignoreCase: true),
        JSRegex(#"\b(?:\#(weekday)|today|tonight|tomorrow|tom)(?=['’]s\b)"#, ignoreCase: true),
        JSRegex(#"\b(?:Mon|Tues|Wednes|Thurs|Fri|Satur|Sun)day(?=\s+(?!\#(month)\b)[A-Z][a-z])"#),
        JSRegex(
            #"\b\#(weekday)(?=\s+(?:lunch|dinner|breakfast|brunch|drinks|meeting|meetings|standup|stand-up|service|game|match|party|class|shift|market|plans|practice|session|show)\b)"#,
            ignoreCase: true
        ),
        JSRegex(#"(?<![\w:/.$€£])(?:0?\d|1[0-2]):\d{2}(?![\w:]|\s*[ap]m?\b)"#, ignoreCase: true),
        JSRegex(
            #"(?<=\b(?:black|good|cyber|ash|easter|holy|casual|fat|super)\s+)(?:mon|tues|wednes|thurs|fri|satur|sun)day\b"#,
            ignoreCase: true
        ),
    ]

    /// A weekday list repeats after `every`, next to a time, or when slashed, as in `tue/thu`. Anywhere else, as in
    /// `discuss mon wed plan`, the whole list stays text, since no single day is meant.
    static let weekdayListContext = JSRegex(
        #"(?<lead>\b(?:every|each)\s+|\bevery\s+other\s+|(?<![\w:/.$€£])(?:\#(at))?(?:\#(time))\s+(?:on\s+)?)?(?<![\w#!$€£]|\d[/:.])(?<list>\#(weekdayList))(?<trail>\s+(?:\#(at))?(?:\#(time))(?![\w!]|[/:]\d))?"#,
        ignoreCase: true
    )

    static let whitespace = JSRegex(#"\s+"#)

    static func mask(_ text: String) -> String { String(repeating: "_", count: text.utf16.count) }

    static func maskProseWeekdayLists(_ text: String) -> String {
        weekdayListContext.replace(text) { found in
            let list = found["list"] ?? ""
            let keep = !(found["lead"] ?? "").isEmpty || !(found["trail"] ?? "").isEmpty || slashedWeekdays.test(list)
            return keep ? found.value : mask(found.value)
        }
    }

    static func maskGuarded(_ input: String, spoken: Bool = false) -> String {
        let patterns = spoken ? guards + spokenGuards : guards
        return patterns.reduce(maskProseWeekdayLists(input)) { text, guardPattern in
            guardPattern.replace(text) { mask($0.value) }
        }
    }


    struct Context {
        let now: Date
        let zone: TimeZone
        let today: DateKey
        let time: TimeOfDay
        let spoken: Bool
    }

    /// A due phrase. A nil date means only a time was typed.
    struct DuePhrase {
        var date: DateKey?
        var time: TimeOfDay?
    }

    /// A weekday repeat such as `every mon` anchors the first occurrence to that weekday.
    struct RecurrencePhrase {
        var recurrence: Recurrence
        var anchor: DateKey?
    }

    /// An absolute reminder may omit its date or time until the task's due date is known.
    enum ReminderDraft {
        case before(minutes: Int)
        case at(date: DateKey?, time: TimeOfDay?)
    }

    enum Match {
        case due(DuePhrase)
        case recurrence(RecurrencePhrase)
        case priority(Priority)
        case project(String)
        case section(String)
        case label(String)
        case place(String)
        case reminder(ReminderDraft)
        /// Keeps the phrase in the title but claims it, so no later rule reads part of it.
        case text
    }

    struct Rule: Sendable {
        let kind: TokenKind
        let pattern: JSRegex
        let repeatable: Bool
        let guarded: Bool
        let read: @Sendable (JSRegex.Found, Context) -> Match?
    }

    enum DurationUnit {
        case minute, hour, recurring(RecurrenceUnit)

        var minutes: Int? {
            switch self {
            case .minute: return 1
            case .hour: return 60
            case .recurring(.day): return 1440
            case .recurring(.week): return 10_080
            case .recurring(.weekday), .recurring(.month), .recurring(.year): return nil
            }
        }

        var recurrenceUnit: RecurrenceUnit? {
            if case let .recurring(unit) = self { return unit }
            return nil
        }
    }

    static func unitOf(_ text: String) -> DurationUnit? {
        let t = text.lowercased()
        if t.hasPrefix("mo") { return .recurring(.month) }
        switch t.first {
        case "m": return .minute
        case "h": return .hour
        case "d": return .recurring(.day)
        case "w": return .recurring(.week)
        case "y": return .recurring(.year)
        default: return nil
        }
    }

    static func number(_ text: String?) -> Int? { text.flatMap { Int($0) } }

    static let timeShape = JSRegex(#"^(\d{1,2}):?(\d{2})?(?:([ap])m?)?$"#)
    static let bareHour = JSRegex(#"^\d{1,2}$"#)

    static func resolveTime(_ text: String) -> TimeOfDay? {
        let t = whitespace.replace(text.lowercased()) { _ in "" }
        if t == "noon" { return Dates.toTimeOfDay(hours: 12, minutes: 0) }
        if t == "midnight" { return Dates.toTimeOfDay(hours: 0, minutes: 0) }
        guard let m = timeShape.first(in: t), var hours = number(m[1]) else { return nil }
        let minutes = number(m[2]) ?? 0
        if minutes > 59 { return nil }
        if let meridiem = m[3] {
            if hours < 1 || hours > 12 { return nil }
            hours = hours % 12 + (meridiem == "p" ? 12 : 0)
        } else if hours > 23 {
            return nil
        } else if bareHour.test(t), (1...6).contains(hours) {
            // A bare hour such as `at 3` means the afternoon up to 6, so 7 to 11 are the morning and 12 is noon.
            hours += 12
        }
        return Dates.toTimeOfDay(hours: hours, minutes: minutes)
    }

    static func prefixIndex(_ names: [String], _ text: String) -> Int {
        names.firstIndex(of: String(text.prefix(3))) ?? -1
    }

    static func weekdayIndex(_ text: String) -> Int { prefixIndex(weekdayNames, text) }
    static func monthIndex(_ text: String) -> Int { prefixIndex(monthNames, text) }

    /// The next date on that weekday, counting today.
    static func nextWeekday(_ today: DateKey, _ weekday: Weekday) -> DateKey {
        Dates.addDays(today, ((weekday - Dates.weekdayOf(today)) % 7 + 7) % 7)
    }

    static func daysToNextMonday(_ today: DateKey) -> Int {
        let days = (8 - Dates.weekdayOf(today)) % 7
        return days == 0 ? 7 : days
    }

    /// JavaScript's `new Date(year, month, day)` for a zero-based month that may overflow into later years, or nil
    /// when the day does not exist in that month.
    static func calendarDate(_ year: Int, _ month: Int, _ day: Int) -> DateKey? {
        guard month >= 0, year >= 1000 else { return nil }
        let y = year + month / 12
        let m = month % 12 + 1
        guard day >= 1, day <= Dates.daysInMonth(year: y, month: m) else { return nil }
        return Dates.key(days: Dates.days(year: y, month: m, day: day))
    }

    static func monthDay(_ today: DateKey, _ month: Int, _ day: Int, _ yearText: String?) -> DateKey? {
        if let yearText, let year = Int(yearText) {
            return calendarDate(yearText.utf16.count == 2 ? 2000 + year : year, month, day)
        }
        let year = Dates.parts(today).year
        for candidate in year...(year + 4) {
            if let key = calendarDate(candidate, month, day), key >= today { return key }
        }
        return nil
    }

    struct Day {
        var date: DateKey
        var time: TimeOfDay?
    }

    static let dayWords: [String: @Sendable (DateKey) -> Day] = [
        "today": { Day(date: $0, time: nil) },
        "tonight": { Day(date: $0, time: Dates.toTimeOfDay(hours: 20, minutes: 0)) },
        "tomorrow": { Day(date: Dates.addDays($0, 1), time: nil) },
        "tmr": { Day(date: Dates.addDays($0, 1), time: nil) },
        "tmrw": { Day(date: Dates.addDays($0, 1), time: nil) },
        "tom": { Day(date: Dates.addDays($0, 1), time: nil) },
        "eod": { Day(date: $0, time: Dates.toTimeOfDay(hours: 17, minutes: 0)) },
        "eow": { Day(date: nextWeekday($0, 5), time: Dates.toTimeOfDay(hours: 17, minutes: 0)) },
    ]

    /// The next nth weekday of a month, counting today, or of the named month. Most months lack a 5th weekday.
    static func nthWeekdayDate(_ today: DateKey, _ nthText: String, _ weekdayText: String, _ monthText: String?) -> DateKey? {
        let weekday = weekdayIndex(weekdayText)
        let week = nthText == "last" ? -1 : number(nthText) ?? 0
        guard weekday != -1, week == -1 || (1...4).contains(week) else { return nil }
        let recurrence = Recurrence(interval: 1, unit: .month, nth: NthWeekday(week: week, weekday: weekday))
        guard let monthText else { return Dates.alignToRecurrence(today, recurrence) }
        let month = monthIndex(monthText)
        guard month != -1 else { return nil }
        let year = Dates.parts(today).year
        let inYear = { (year: Int) in calendarDate(year, month, 1).flatMap { Dates.alignToRecurrence($0, recurrence) } }
        guard let date = inYear(year) else { return nil }
        return date < today ? inYear(year + 1) : date
    }

    static let dateReaders: [(JSRegex, @Sendable (JSRegex.Found, DateKey) -> DateKey?)] = [
        (JSRegex(#"^the (\d{1,2}|last)(?:st|nd|rd|th)? ([a-z]+)(?: of (?:the month|([a-z]+)))?$"#), { m, today in
            nthWeekdayDate(today, m[1]!, m[2]!, m[3])
        }),
        (JSRegex(#"^(?:next|nxt) week$"#), { _, today in Dates.addDays(today, daysToNextMonday(today)) }),
        (JSRegex(#"^(?:next|nxt) ([a-z]+)$"#), { m, today in
            Dates.addDays(today, daysToNextMonday(today) + (weekdayIndex(m[1]!) + 6) % 7)
        }),
        (JSRegex(#"^([a-z]+)$"#), { m, today in
            let day = weekdayIndex(m[1]!)
            return day == -1 ? nil : nextWeekday(today, day)
        }),
        (JSRegex(#"^(?:in )?(\d+) ?([a-z]+)$"#), { m, today in
            // Any count of days, weeks, months, or years this large is past 9999, and a larger one would trap
            // on overflow in the date arithmetic.
            guard let amount = number(m[1]), amount <= 3_660_000, let unit = unitOf(m[2]!)?.recurrenceUnit else {
                return nil
            }
            return Dates.addInterval(today, amount, unit)
        }),
        (JSRegex(#"^(?:the (\d{1,2})(?:st|nd|rd|th)?|(\d{1,2})(?:st|nd|rd|th))(?: of the month)?$"#), { m, today in
            let day = number(m[1] ?? m[2])!
            let (year, month, _) = Dates.parts(today)
            for months in 0...12 {
                if let key = calendarDate(year, month - 1 + months, day), key >= today { return key }
            }
            return nil
        }),
        (JSRegex(#"^(\d{1,2})\/(\d{1,2})(?:\/(\d{2}|\d{4}))?$"#), { m, today in
            let first = number(m[1])!
            let second = number(m[2])!
            let dayFirst = first > 12 && second <= 12
            let month = dayFirst ? second : first
            if month < 1 || month > 12 { return nil }
            return monthDay(today, month - 1, dayFirst ? first : second, m[3])
        }),
        (JSRegex(#"^(?:\#(weekday),? )?([a-z]+)(?:\. ?| )(?:the )?(\d{1,2})(?:st|nd|rd|th)?(?:,? (\d{4}))?$"#), { m, today in
            monthDay(today, monthIndex(m[1]!), number(m[2])!, m[3])
        }),
        (JSRegex(#"^(?:\#(weekday),? )?(?:the )?(\d{1,2})(?:st|nd|rd|th)?(?: of)? ([a-z]+)(?:,? (\d{4}))?$"#), { m, today in
            monthDay(today, monthIndex(m[2]!), number(m[1])!, m[3])
        }),
    ]

    static let edges = JSRegex(#"^\s+|\s+$"#)
    static let trailing = JSRegex(#"\s+$"#)

    static func trimEnd(_ text: String) -> String { trailing.replace(text) { _ in "" } }

    static func trim(_ text: String) -> String { edges.replace(text) { _ in "" } }

    static func collapse(_ text: String) -> String { trim(whitespace.replace(text) { _ in " " }) }

    /// Lowercases and writes each spelled-out day number in digits, so `the twenty-first` reads `the 21`.
    static func digitOrdinals(_ text: String) -> String {
        spelledOrdinalWord.replace(collapse(text.lowercased())) { found in
            let tens = found[1] == "twenty" ? 20 : found[1] == "thirty" ? 30 : 0
            let word = found[2] ?? ""
            return String(tens + (word == "thirtieth" ? 30 : (ordinalWords.firstIndex(of: word) ?? -1) + 1))
        }
    }

    static let leadingNumber = JSRegex(#"\d+"#)

    static func resolveDate(_ text: String, _ today: DateKey) -> Day? {
        let t = digitOrdinals(text)
        if let word = dayWords[t] { return word(today) }
        for (pattern, read) in dateReaders {
            if let m = pattern.first(in: t), let date = read(m, today) { return Day(date: date, time: nil) }
        }
        return nil
    }

    static let momentShape = JSRegex(#"^(?:in\s+)?(\d+)\s*([a-z]*)$"#, ignoreCase: true)

    static func clock(_ date: Date, in zone: TimeZone) -> TimeOfDay {
        let local = Int((date.timeIntervalSince1970 + Double(zone.secondsFromGMT(for: date))).rounded(.down))
        let minutes = ((local / 60) % 1440 + 1440) % 1440
        return Dates.toTimeOfDay(hours: minutes / 60, minutes: minutes % 60)
    }

    static func resolveMoment(_ text: String, _ ctx: Context) -> DuePhrase? {
        guard let m = momentShape.first(in: text), let amount = number(m[1]) else { return nil }
        let unitText = m[2] ?? ""
        // A bare `in 2` is a typing shorthand; spoken, it is usually prose such as `split in 2 groups`.
        if ctx.spoken && unitText.isEmpty { return nil }
        let unit = unitText.isEmpty ? .minute : unitOf(unitText)
        guard let unit, unit.recurrenceUnit == nil, let minutes = unit.minutes else { return nil }
        let at = ctx.now.addingTimeInterval(Double(amount) * Double(minutes) * 60)
        return DuePhrase(date: Dates.toDateKey(at, in: ctx.zone), time: clock(at, in: ctx.zone))
    }

    /// A date past 9999-12-31 is not a `DateKey`, and the server rejects the write that carries it, so such a phrase, as
    /// in `3929284d`, stays text.
    static func readDateTime(_ m: JSRegex.Found, _ ctx: Context) -> DuePhrase? {
        guard let phrase = readPhrase(m, ctx) else { return nil }
        if let date = phrase.date, Dates.parts(date).year > 9999 { return nil }
        return phrase
    }

    static func readPhrase(_ m: JSRegex.Found, _ ctx: Context) -> DuePhrase? {
        if let moment = m["moment"] { return resolveMoment(moment, ctx) }
        let dateText = m["date1"] ?? m["date2"]
        let timeText = m["time1"] ?? m["time2"]
        let day = dateText.flatMap { resolveDate($0, ctx.today) }
        let time = timeText.flatMap(resolveTime)
        if (dateText != nil && day == nil) || (timeText != nil && time == nil) { return nil }
        return DuePhrase(date: day?.date, time: time ?? day?.time)
    }

    static let priorityWords: [String: Priority] = ["!!!": .p1, "urgent": .p1, "!!": .p2, "important": .p2]
    static let recurrenceAdverbs: [String: RecurrenceUnit] = [
        "daily": .day,
        "weekdays": .weekday,
        "weekly": .week,
        "monthly": .month,
        "yearly": .year,
        "annually": .year,
    ]


    static let reminderRule = Rule(
        kind: .reminder,
        pattern: JSRegex(
            #"\#(before)(?:remind(?:\s+me)?\s+(?:(?<amount>\d+)\s*(?<unit>\#(beforeUnit))\s+before|\#(dateTime))|r(?<short>\d+)(?<shortUnit>[mhdw]))\#(after)"#,
            ignoreCase: true
        ),
        repeatable: true,
        guarded: true,
        read: { m, ctx in
            if let amount = number(m["amount"] ?? m["short"]), let unitText = m["unit"] ?? m["shortUnit"] {
                guard let unit = unitOf(unitText)?.minutes else { return nil }
                let (minutes, overflow) = amount.multipliedReportingOverflow(by: unit)
                return overflow ? nil : .reminder(.before(minutes: minutes))
            }
            guard let phrase = readDateTime(m, ctx) else { return nil }
            return .reminder(.at(date: phrase.date, time: phrase.time))
        }
    )

    static let recurrenceRule = Rule(
        kind: .recurrence,
        pattern: JSRegex(
            #"\#(before)(?:(?:(?:every|each)\s+(?:(?<months>\d+|other)\s+)?months?|monthly)\s+(?:on\s+)?the\s+(?:(?<monthNth>\#(nth))\s+(?<monthNthDay>\#(weekday))\b|(?<monthNoNth>\#(anyOrdinal)\s+\#(weekday))\b|(?<monthDay>\#(ordinal)|\#(spelledOrdinal)))|(?:every|each)\s+(?:(?<yearDay>\#(monthDay))|(?<nth>\#(nth))\s+(?<nthDay>\#(weekday))\b(?:\s+of\s+(?:the|each|every)\s+month)?|(?<noNth>\#(anyOrdinal)\s+\#(weekday))\b(?:\s+of\s+(?:the|each|every)\s+month)?|(?<dayOfMonth>(?:\#(dayOrdinal)|\#(spelledOrdinal))\s+of\s+(?:the|each|every)\s+month|\#(dayOrdinal)(?!\s+(?!(?:at|noon|midnight|p[1-4]|urgent|important|remind)\b)[a-z]))|(?<other>other)\s+(?:(?<otherUnit>day|week|month|year)|(?<=\bevery\s+other\s+)(?<otherDays>\#(weekdayList)|\#(weekday)))|(?<interval>\d+)\s*(?<intervalUnit>\#(dayUnit))|(?<unit>day|week|month|year)|(?<workday>weekday|workday)|(?<weekdays>\#(weekdayList)|\#(weekday)))|(?<listed>\#(weekdayList))|(?<adverb>daily|weekdays|weekly|monthly|yearly|annually))\#(after)"#,
            ignoreCase: true
        ),
        repeatable: false,
        guarded: true,
        read: { m, ctx in
            // Most months have no 5th Monday, so `every 5th Monday` stays text whole rather than leave `every 5th` behind.
            if m["noNth"] != nil || m["monthNoNth"] != nil { return .text }
            guard let phrase = readRecurrence(m, ctx) else { return nil }
            // Too long a repeat stays text, and `1000` in `every 1000 days` must not then read as a time.
            guard (1...Dates.maxRecurrenceInterval).contains(phrase.recurrence.interval) else { return .text }
            return .recurrence(phrase)
        }
    )

    /// A repeat as typed, before the recurrence rule checks its interval. A number too large for `Int` is out of range.
    static func readRecurrence(_ m: JSRegex.Found, _ ctx: Context) -> RecurrencePhrase? {
        let everyMonths = m["months"]?.lowercased() == "other" ? 2 : number(m["months"] ?? "1") ?? Int.max
        let nthText = (m["monthNth"] ?? m["nth"])?.lowercased()
        let dayText = m["monthDay"] ?? m["dayOfMonth"]
        if nthText != nil || dayText != nil {
            let recurrence: Recurrence
            if let nthText, let dayName = m["monthNthDay"] ?? m["nthDay"] {
                let week = nthText == "last" ? -1 : (nthWords.firstIndex(of: nthText).map { $0 + 1 } ?? number(String(nthText.prefix(1)))!)
                recurrence = Recurrence(
                    interval: everyMonths, unit: .month, nth: NthWeekday(week: week, weekday: weekdayIndex(dayName.lowercased()))
                )
            } else {
                guard let dayText, let day = number(leadingNumber.first(in: digitOrdinals(dayText))?.value),
                      (1...31).contains(day)
                else { return nil }
                recurrence = Recurrence(interval: everyMonths, unit: .month, day: day)
            }
            return RecurrencePhrase(recurrence: recurrence, anchor: Dates.alignToRecurrence(ctx.today, recurrence))
        }
        if let yearDay = m["yearDay"] {
            guard let day = resolveDate(yearDay, ctx.today) else { return nil }
            return RecurrencePhrase(recurrence: Recurrence(interval: 1, unit: .year), anchor: day.date)
        }
        let unitText = m["otherUnit"] ?? m["intervalUnit"] ?? m["unit"]
        let days = Dates.sortWeekdays(
            weekdayWord.matches(in: m["weekdays"] ?? m["listed"] ?? m["otherDays"] ?? "").map { weekdayIndex($0.value.lowercased()) }
        )
        let recurrence: Recurrence?
        if m["workday"] != nil {
            recurrence = Recurrence(interval: 1, unit: .weekday)
        } else if !days.isEmpty {
            recurrence = Dates.weeklyOn(m["other"] != nil ? 2 : 1, days)
        } else if let adverb = m["adverb"] {
            recurrence = recurrenceAdverbs[adverb.lowercased()].map { Recurrence(interval: 1, unit: $0) }
        } else if let unitText, let unit = unitOf(unitText)?.recurrenceUnit {
            let interval = m["other"] != nil ? 2 : number(m["interval"] ?? "1") ?? Int.max
            recurrence = Recurrence(interval: interval, unit: unit)
        } else {
            recurrence = nil
        }
        guard let recurrence else { return nil }
        let anchor: DateKey? = !days.isEmpty
            ? Dates.alignToRecurrence(ctx.today, Recurrence(interval: 1, unit: .week, days: days))
            : recurrence.unit == .weekday && !Dates.isWeekday(ctx.today) ? nextWeekday(ctx.today, 1) : nil
        return RecurrencePhrase(recurrence: recurrence, anchor: anchor)
    }

    static let priorityRule = Rule(
        kind: .priority,
        pattern: JSRegex(
            #"(?<![\w#@])p([1-4])(?!\w)|(?<!\S)(!!!?)(?!\S)|(?<![\w#@])(urgent|important)\b"#,
            ignoreCase: true
        ),
        repeatable: false,
        guarded: true,
        read: { m, ctx in
            // People say `important` in passing, so speech sets priority only by its level.
            if ctx.spoken && m[1] == nil { return nil }
            let priority = number(m[1]).flatMap(Priority.init(rawValue:))
                ?? (m[2] ?? m[3]).flatMap { priorityWords[$0.lowercased()] }
            return priority.map(Match.priority)
        }
    )

    static let dueRule = Rule(
        kind: .due,
        pattern: JSRegex(#"\#(before)\#(dateTime)\#(after)"#, ignoreCase: true),
        repeatable: false,
        guarded: true,
        read: { m, ctx in readDateTime(m, ctx).map(Match.due) }
    )

    static let special = JSRegex(#"[.*+?^${}()|[\]\\]"#)

    static func escapeRegExp(_ text: String) -> String { special.replace(text) { "\\" + $0.value } }

    /// `#Name`, `/Name`, or `@Name` for a name that exists, at the start of the text or after whitespace, so `a@b.com`
    /// and `and/or` never match. The name must end the word, so `@home.com` and `@homework` do not read as `@home`.
    static func namedRule(
        _ kind: TokenKind,
        _ sigil: String,
        _ items: [(id: String, name: String)],
        _ read: @escaping @Sendable (String) -> Match?
    ) -> Rule? {
        if items.isEmpty { return nil }
        var order: [String] = []
        var byName: [String: String] = [:]
        for item in items {
            let name = item.name.lowercased()
            if byName.updateValue(item.id, forKey: name) == nil { order.append(name) }
        }
        let names = order.enumerated()
            .sorted { a, b in
                let (la, lb) = (a.element.utf16.count, b.element.utf16.count)
                return la != lb ? la > lb : a.offset < b.offset
            }
            .map { escapeRegExp($0.element) }
        let ids = byName
        return Rule(
            kind: kind,
            pattern: JSRegex(#"(?<!\S)\#(sigil)(\#(names.joined(separator: "|")))(?![\w#@]|[./:]\w)"#, ignoreCase: true),
            repeatable: kind == .label,
            guarded: false,
            // ICU folds case more widely than JavaScript, as with `ſ` for `s`, so a match may name nothing.
            read: { m, _ in m[1].flatMap { ids[$0.lowercased()] }.flatMap(read) }
        )
    }

    /// A typed date wins, moved to the first listed weekday on or after it, even when that leaves it in the past.
    /// Otherwise a time never lands in the past. A time alone lands on the date set outside the text, or on the first
    /// future occurrence: today, or tomorrow once that time has passed. A repeat without a typed date starts on its
    /// first weekday, the date set outside the text, or today, and moves to the next occurrence when its time has passed.
    static func resolveDue(_ phrase: DuePhrase?, _ repeat: RecurrencePhrase?, _ outside: Due?, _ ctx: Context) -> Due? {
        if let date = phrase?.date {
            return Due(date: `repeat`.flatMap { Dates.alignToRecurrence(date, $0.recurrence) } ?? date, time: phrase?.time)
        }
        let time = phrase?.time ?? (`repeat` != nil && `repeat`?.anchor == nil ? outside?.time : nil)
        let passed = { (date: DateKey) in
            time.map { date < ctx.today || (date == ctx.today && $0 < ctx.time) } ?? false
        }
        if let `repeat` {
            let start = `repeat`.anchor ?? outside?.date ?? ctx.today
            let next = passed(ctx.today) ? Dates.stepRecurrence(ctx.today, `repeat`.recurrence) : nil
            let date = passed(start) ? next ?? ctx.today : start
            return Due(date: date, time: time)
        }
        return time.map { Dates.dueAtTime(outside, $0, today: ctx.today, now: ctx.time) }
    }

    static func resolveReminder(_ draft: ReminderDraft, _ due: Due?, _ ctx: Context) -> Reminder {
        switch draft {
        case let .before(minutes): return .before(minutes: minutes)
        case let .at(date, time):
            let fallback = time.map { $0 < ctx.time } == true ? Dates.addDays(ctx.today, 1) : ctx.today
            return .at(date: date ?? due?.date ?? fallback, time: time ?? Dates.toTimeOfDay(hours: 9, minutes: 0))
        }
    }


    public static func parse(_ input: String, _ options: Options, in zone: TimeZone) -> Parsed {
        let now = options.now
        let ctx = Context(
            now: now,
            zone: zone,
            today: Dates.toDateKey(now, in: zone),
            time: clock(now, in: zone),
            spoken: options.spoken
        )
        let named = [
            namedRule(.project, "#", options.projects.map { ($0.id, $0.name) }) { .project($0) },
            namedRule(.label, "@", options.labels.filter { $0.place == nil }.map { ($0.id, $0.name) }) { .label($0) },
            // A saved place is a label, so names never collide, and like a project its last `@name` wins.
            namedRule(.place, "@", options.labels.filter { $0.place != nil }.map { ($0.id, $0.name) }) { .place($0) },
        ].compactMap { $0 }
        let rules = options.literal ? [] : [reminderRule, recurrenceRule] + named + [priorityRule, dueRule]
        let source = NSString(string: input)
        // Every phrase a rule recognizes is masked out of both views, including superseded ones, so a
        // later rule never reads part of it as something else.
        let claim = { (text: String, range: NSRange) in
            NSString(string: text).replacingCharacters(in: range, with: String(repeating: "_", count: range.length))
        }
        // A link is never a phrase, so `5m`, `#top`, or `@user` inside a URL stays part of it.
        var raw = Links.linkify(input).reduce(input) { text, segment in
            segment.href == nil ? text : claim(text, NSRange(location: segment.start, length: segment.end - segment.start))
        }
        var guarded = maskGuarded(raw, spoken: options.spoken)

        var tokens: [Token] = []
        var matches: [Match] = []
        func apply(_ rule: Rule) {
            var found: [(token: Token, match: Match)] = []
            var spans: [NSRange] = []
            for m in rule.pattern.matches(in: rule.guarded ? guarded : raw) {
                guard let match = rule.read(m, ctx) else { continue }
                let range = m.result.range
                let text = source.substring(with: range)
                spans.append(range)
                if case .text = match { continue }
                found.append((Token(kind: rule.kind, start: m.start, end: m.end, text: text), match))
            }
            // Attributes usually trail the title, so a single-valued attribute takes its last phrase.
            for (token, match) in rule.repeatable ? found : Array(found.suffix(1)) {
                tokens.append(token)
                matches.append(match)
            }
            for span in spans {
                raw = claim(raw, span)
                guarded = claim(guarded, span)
            }
        }
        for rule in rules {
            apply(rule)
            // A section belongs to one project, so `/name` reads the typed `#project`'s sections, else the outside one's.
            guard rule.kind == .project else { continue }
            let typed: String? = matches.last { if case .project = $0 { true } else { false } }
                .flatMap { if case let .project(id) = $0 { id } else { nil } }
            let inProject = typed ?? options.projectId
            let sections = options.sections.filter { $0.projectId == inProject }.map { ($0.id, $0.name) }
            if let sectionRule = namedRule(.section, "/", sections, { .section($0) }) { apply(sectionRule) }
        }
        tokens = tokens.enumerated().sorted { a, b in
            a.element.start != b.element.start ? a.element.start < b.element.start : a.offset < b.offset
        }.map(\.element)

        var duePhrase: DuePhrase?
        var repeatPhrase: RecurrencePhrase?
        var priority: Priority?
        var projectId: String?
        var sectionId: String?
        var labelIds: [String] = []
        var placeId: String?
        var reminderDrafts: [ReminderDraft] = []
        for match in matches {
            switch match {
            case let .due(due): duePhrase = due
            case let .recurrence(recurrence): repeatPhrase = recurrence
            case let .priority(level): priority = level
            case let .project(id): projectId = id
            case let .section(id): sectionId = id
            case let .label(id): if !labelIds.contains(id) { labelIds.append(id) }
            case let .place(id): placeId = id
            case let .reminder(draft): reminderDrafts.append(draft)
            case .text: break
            }
        }

        // Punctuation right after a removed phrase stays on the word before it, so `Pay rent oct 20.` saves
        // `Pay rent.`, and a comma or colon left at the very start, as in `Tomorrow, call mom`, goes.
        var title = ""
        var cursor = 0
        func append(_ segment: String) {
            guard let first = segment.first, ".,;:!?".contains(first) else { return title += segment }
            if !trim(title).isEmpty {
                title = trimEnd(title) + segment
            } else {
                title = String(segment.drop(while: { ",;:".contains($0) }))
            }
        }
        for token in tokens {
            append(source.substring(with: NSRange(location: cursor, length: token.start - cursor)))
            title += " "
            cursor = token.end
        }
        append(source.substring(from: cursor))
        title = collapse(title)

        let outside = options.due
        let due = resolveDue(duePhrase, repeatPhrase, outside, ctx)
        return Parsed(
            title: title,
            due: due,
            recurrence: repeatPhrase?.recurrence,
            priority: priority,
            reminders: reminderDrafts.map { resolveReminder($0, due ?? outside, ctx) },
            projectId: projectId,
            sectionId: sectionId,
            labelIds: labelIds,
            location: options.labels.first { $0.id == placeId }.flatMap { Triggers.placeLocation($0, .arrive) },
            tokens: tokens
        )
    }

    /// A subtask line parses like quick add without `#` projects, because a subtask always shares its root's project.
    /// `literal` is that line's own plain text toggle, separate from its parent's.
    public static func parseSubtask(_ text: String, now: Date, labels: [Label], literal: Bool = false, in zone: TimeZone) -> Parsed {
        parse(text, Options(now: now, labels: labels, literal: literal), in: zone)
    }
}
