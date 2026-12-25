Feature: Setting reminders
  A reminder wakes a character at a chosen time and carries a note saying what
  it is for. The user sets reminders for a character, and the character sets
  them for itself with `shore self reminder`. Both work on the same list.

  Background:
    Given the character "ada"

  Rule: The time is given in everyday words and read on the daemon's clock

    Background:
      Given the daemon's clock reads Wednesday 2026-11-18 14:30

    Scenario Outline: A time means the next moment it describes
      When the user sets a reminder for "<time>"
      Then the reminder is due at <due>

      Examples: A delay counts from now
        | time         | due              |
        | in 2h        | 2026-11-18 16:30 |
        | 1h 30m       | 2026-11-18 16:00 |
        | 1 week 1 day | 2026-11-26 14:30 |

      Examples: A time of day is today while it is still ahead, and otherwise tomorrow
        | time  | due              |
        | 5pm   | 2026-11-18 17:00 |
        | 14:31 | 2026-11-18 14:31 |
        | 14:30 | 2026-11-19 14:30 |

      Examples: A day or a date means 9:00 unless it gives a time
        | time             | due              |
        | tomorrow         | 2026-11-19 09:00 |
        | fri              | 2026-11-20 09:00 |
        | saturday 7:30    | 2026-11-21 07:30 |
        | wed 2pm          | 2026-11-25 14:00 |
        | 2026-12-24       | 2026-12-24 09:00 |
        | 2026-12-24 17:45 | 2026-12-24 17:45 |

    Scenario Outline: A time Shore can't use is refused
      When the user sets a reminder for "<time>"
      Then Shore refuses because <reason>

      Examples:
        | time       | reason                      |
        | soonish    | it can't read the time      |
        | 1 month    | it can't read the time      |
        | 2026-02-30 | it can't read the time      |
        | today 9am  | the time has already passed |

  Rule: A reminder goes off once unless it is given an interval

    Scenario Outline: An interval is a number of minutes, hours, days or weeks, up to a year
      When the user sets a reminder that repeats "<interval>"
      Then the reminder repeats every <step>

      Examples:
        | interval | step       |
        | 30m      | 30 minutes |
        | 2 hours  | 2 hours    |
        | daily    | 1 day      |
        | 52w      | 52 weeks   |

    Scenario Outline: An interval Shore can't use is refused
      When the user sets a reminder that repeats "<interval>"
      Then Shore refuses because it can't read the interval

      Examples:
        | interval |
        | 0m       |
        | 1h30m    |
        | monthly  |
        | 53w      |

    Scenario: A daily reminder keeps its time of day when the clocks change
      Given the daemon's time zone is "America/New_York"
      And ada has a reminder due on 2026-10-31 at 09:00 that repeats every day
      When the reminder goes off
      Then the reminder is next due on 2026-11-01 at 09:00

    Scenario: Times missed while Shore was not running are not made up one by one
      Given ada has a reminder due at 09:00 that repeats every hour
      And Shore has not been running since 08:00
      When Shore starts at 12:30
      Then ada wakes once for the reminder
      And the reminder is next due at 13:00

  Rule: A reminder says what it is for

    Scenario Outline: A note is needed, of up to 4,000 characters
      When the user sets a reminder with a note of <length> characters
      Then Shore <answer>

      Examples:
        | length | answer                               |
        | 0      | refuses because the note is missing  |
        | 4000   | sets the reminder                    |
        | 4001   | refuses because the note is too long |

  Rule: A reminder can belong to a project

    Scenario: A reminder is put in a project by the project's name
      Given ada has a project "Garden"
      When the user sets a reminder in the project "Garden"
      Then the reminder belongs to the project "Garden"

    Scenario: A reminder can't be put in an archived project
      Given ada has an archived project "Garden"
      When the user sets a reminder in the project "Garden"
      Then Shore refuses because the project is archived

  Rule: A reminder is changed or cancelled by its number

    Background:
      Given ada has reminder 3, "Water the beans", due tomorrow at 09:00, repeating every day

    Scenario: Only what is given changes
      When the user changes the note of reminder 3 to "Water the roses"
      Then reminder 3 says "Water the roses"
      And reminder 3 is still due tomorrow at 09:00 and repeats every day
      And reminder 3 is marked as changed by the user

    Scenario: A repeating reminder is made to go off once
      When the user takes the interval off reminder 3
      Then reminder 3 goes off tomorrow at 09:00 and not again

    Scenario: A change to what the reminder already says is not a change
      When the user changes the note of reminder 3 to "Water the beans"
      Then reminder 3 is not marked as changed

    Scenario: The number of a cancelled reminder is not used again
      When the user cancels reminder 3
      And the user sets another reminder
      Then the new reminder has a number higher than 3

    Scenario: A number no reminder has is refused
      When the user cancels reminder 9
      Then Shore refuses because there is no reminder 9

  Rule: The user and the character share one list

    Scenario: The list is in the order the reminders come due
      Given ada has a reminder due on Friday
      And ada has set a reminder due on Thursday
      When the user lists ada's reminders
      Then Thursday's reminder is listed before Friday's
      And each is listed with when it is due, how often it repeats, its project and its check

    Scenario Outline: The user works on the list from the command line
      Given ada has reminder 3, "Water the beans", due tomorrow at 09:00, repeating every day
      When the user runs "<command>"
      Then <outcome>
      And the command lists the reminders that ada has now

      Examples:
        | command                                               | outcome                                                    |
        | shore reminder add 'in 2h' --every 1w Count the seeds | ada has a new reminder, due in 2 hours and then every week |
        | shore reminder set 3 --when 'fri 18:00'               | reminder 3 is next due on Friday at 18:00                  |
        | shore reminder set 3 --no-every                       | reminder 3 goes off once                                   |
        | shore reminder cancel 3                               | reminder 3 is cancelled                                    |

    Scenario: A reminder the character sets remembers the thread it was set in
      When ada runs "shore self reminder add 'in 2h' stretch" in the thread "garden"
      Then ada has a reminder "stretch" due in 2 hours
      And the reminder is marked as set by ada in the thread "garden"

    Scenario: Every open client hears of a change
      Given ada's reminders are open in two clients
      When the user cancels a reminder in one of them
      Then the other shows the list without it
