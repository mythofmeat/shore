Feature: Budgets
  A budget is a sum that calls to the models may cost in a period. The user sets
  budgets in the config, and says there what is to happen once one is spent. A
  background call is one the user isn't waiting for: a wake, a ping that keeps a
  prompt cache warm, or the naming of a new thread or segment.

  Background:
    Given the characters "ada" and "bea"

  Rule: A budget is spent for a period and then starts over

    Scenario: A budget that gives only a sum is a daily one that warns
      Given the config has:
        """
        [[budgets]]
        cost_usd = 5
        """
      When ada's replies take the day's spending to $4 and later to $5
      Then the user is warned at 80% and at 100% of "budget 1"
      And ada's calls still go ahead

    Scenario: The user looks at the budgets
      When the user runs "shore usage budgets"
      Then the command says of each budget how much of it is spent, what it does at its limit and when it starts over
      And the limits of a Claude or agy plan come before the budgets

    Scenario Outline: The end of a budget's period
      Given a budget with <settings> is spent
      When <moment> comes
      Then the budget starts over from nothing

      Examples:
        | settings                                      | moment                |
        | period = "hour"                               | the next full hour    |
        | period = "day"                                | midnight              |
        | period = "day", reset_hour = 4                | 4:00                  |
        | period = "week"                               | the start of Monday   |
        | period = "week", reset_day_of_week = "friday" | the start of Friday   |
        | period = "month"                              | the start of the 1st  |
        | period = "month", reset_day_of_month = 31     | the start of 30 April |

    Scenario Outline: Periods follow the clock of the host unless UTC is asked for
      Given the host's clock is two hours ahead of UTC
      And usage.timezone is "<timezone>"
      And a daily budget is spent
      When it is <time> on the host's clock
      Then the budget starts over from nothing

      Examples:
        | timezone | time     |
        | local    | midnight |
        | utc      | 2:00     |

    Scenario Outline: A budget that can't work is refused with the config
      Given the config has a budget with <settings>
      When the config is loaded
      Then Shore refuses the config because <reason>

      Examples:
        | settings                                     | reason                                        |
        | cost_usd = 0                                 | a budget has to be more than nothing          |
        | period = "hour", reset_hour = 4              | an hourly budget has no hour to start over at |
        | period = "day", reset_day_of_week = "friday" | only a weekly budget starts over on a weekday |
        | period = "month", reset_day_of_month = 32    | the day of the month has to be from 1 to 31   |
        | period = "day", pace_period = "week"         | a pace has to be shorter than its budget      |
        | the name of another budget                   | two budgets can't have the same name          |

  Rule: A budget counts the calls it covers, whether they have finished or not

    Scenario Outline: A budget can be for some calls only
      Given a budget with <filter> and limit_action = "block"
      When the budget is spent
      Then <covered> is refused
      And <not covered> goes ahead

      Examples:
        | filter                       | covered                              | not covered                                  |
        | character = "ada"            | a message to ada                     | a message to bea                             |
        | provider = "openrouter"      | a call through OpenRouter            | a call through any other provider            |
        | api_key = "spare"            | a call with the key named "spare"    | a call with any other key                    |
        | model = "kimi-k3"            | a call to kimi-k3, on any provider   | a call to any other model                    |
        | model = "openrouter:kimi-k3" | a call to kimi-k3 through OpenRouter | a call to kimi-k3 through any other provider |
        | call_type = "compaction"     | the writing of a handover            | a message to ada                             |
        | usage_kinds = ["wake"]       | every call a wake makes              | a message to ada                             |

    Scenario: A budget for some calls is spent by those calls
      Given a budget of $5 with usage_kinds = ["message"]
      When replies have cost $3 and wakes $2
      Then $3 of the budget is spent

    Scenario: A call counts before its cost is known
      Given a budget of $5 with limit_action = "block", of which $4.90 is spent
      And ada is writing a reply with a model whose calls have lately cost $0.20 each
      When the user sends a message to bea
      Then Shore refuses because the budget is spent, ada's reply counted at $0.20

    Scenario: A call that a subscription pays for is never held to a budget
      Given a budget with limit_action = "block" is spent
      When the user sends ada a message, and a subscription pays for its model
      Then ada replies

  Rule: The limit_action decides which calls a spent budget stops

    Scenario Outline: What each action stops
      Given a budget with limit_action = "<action>"
      When the budget is spent
      Then a message to ada <message>
      And the handover for a compaction <handover>
      And a wake <wake>
      And any other background call <background>

      Examples:
        | action           | message    | handover   | wake       | background |
        | warn             | goes ahead | goes ahead | goes ahead | goes ahead |
        | block            | is refused | is refused | waits      | is refused |
        | pause_background | goes ahead | goes ahead | waits      | is refused |
        | pause_wakes      | goes ahead | goes ahead | waits      | goes ahead |

    Scenario: A refused message says which budget is spent
      Given ada has spent the budget "daily" of $5, which has limit_action = "block"
      When the user sends "Hello" in the thread "Garden"
      Then the model is sent nothing
      And the user is told that "daily" is spent, what was spent of it and when it starts over

    Scenario: A budget is spent while the character is using its tools
      Given a budget of $5 with limit_action = "block", of which $4.90 is spent
      And ada is using its tools to answer the user
      When ada's calls so far have taken the budget past $5
      Then the model is not called again for that reply
      And the reply ends as a failed one, with what ada had already written

    Scenario Outline: A blocking budget can leave room for compaction
      Given a budget with limit_action = "block" and allow_compaction = <allowed> is spent
      When the user compacts the thread "Garden"
      Then <outcome>

      Examples:
        | allowed | outcome                                         |
        | false   | the handover is refused and nothing is archived |
        | true    | ada writes the handover                         |

    Scenario: A new thread is still named while background calls are paused
      Given a budget with limit_action = "pause_background" is spent
      When ada replies to the first message in a new thread
      Then the thread is named from its first words, without asking the model

  Rule: A reminder that comes due while wakes are paused waits until they no longer are

    Background:
      Given wakes are enabled

    Scenario Outline: A reminder comes due during the pause
      Given a budget with limit_action = "<action>" is spent
      And ada has a reminder "Water the beans"
      When the reminder comes due
      Then no thread opens and the model is sent nothing
      And the reminder stays on the list, which says what budget is spent and when it starts over

      Examples:
        | action           |
        | pause_wakes      |
        | pause_background |
        | block            |

    Scenario: The pause ends
      Given a reminder of ada's has come due during the pause
      When the budget starts over, or the user raises it
      Then ada wakes for the reminder
      And the thread's opening says that the wake is late and why

    Scenario: A repeating reminder would have gone off several times during the pause
      Given ada has a reminder due at 09:00 that repeats every hour
      And wakes are paused from 08:30 to 12:30
      When the pause ends
      Then ada wakes once for the reminder
      And the reminder is next due at 13:00

    Scenario: A wake that has failed is not tried again during the pause
      Given a wake for a reminder that does not repeat has failed once
      When the reminder is due again during the pause
      Then the reminder waits, and that does not count as a failure
      And ada wakes in the thread the first wake made when the pause ends

    Scenario: A reminder's check runs although wakes are paused
      Given a budget with limit_action = "pause_wakes" is spent
      And ada has a repeating reminder with a check
      When the reminder comes due
      Then the check runs
      And the reminder waits only if the check prints something
      And the check is not run again until ada has woken with what it printed

    Scenario: A reminder is moved while it waits
      Given a reminder of ada's has come due during the pause
      When the user moves the reminder to tomorrow at 09:00
      Then ada does not wake for it before then

    Scenario: A budget for one key does not pause wakes while another key can be used
      Given the provider of ada's model has two keys
      And a budget with limit_action = "pause_wakes" for the first key is spent
      When a reminder of ada's comes due
      Then ada wakes, and the second key is used

  Rule: The user is warned once at each threshold in a period, and at every reply once the budget is spent

    Scenario: A reply passes two thresholds at once
      Given a daily budget of $10 with warn_fractions = [0.5, 0.8, 1.0]
      When a reply takes the day's spending from $4 to $9
      Then the user is told that the budget has reached 80%, and when it starts over
      And no further reply that day warns of 50% or 80%

    Scenario: Spending goes on past the limit
      Given a budget that only warns, and the user has been warned at 100% of it
      When another reply arrives in the same period
      Then the user is told again that the budget has reached 100%

    Scenario: Calls are held back before the limit
      Given a budget of $10 with warn_fractions = [0.8] and warn_action = "pause_wakes"
      When ada's calls have cost $8
      Then ada's wakes wait
      And ada still replies to the user

  Rule: A pace spreads a budget evenly over shorter periods

    Background:
      Given a weekly budget of $70 with pace_period = "day"

    Scenario Outline: What one day leaves or overspends changes what the next may cost
      Given <spent> was spent on the first day of the week
      When the second day begins
      Then the pace allows <allowed> that day

      Examples:
        | spent | allowed |
        | $10   | $10     |
        | $4    | $16     |
        | $22   | $8      |

    Scenario: The day's share is spent while the week has room
      Given the budget has pace_action = "block"
      When ada's calls have cost $10 on the first day of the week
      Then ada's next call is refused
      And the user is told that the pace is spent, and that it starts over the next day

    Scenario Outline: The user is warned of the pace as they are of the budget
      Given the budget has <settings>
      When ada's calls have cost <spent> on the first day of the week
      Then the user is told that the pace has reached <share>, and when it starts over

      Examples:
        | settings                    | spent | share |
        | no warn_fractions           | $8    | 80%   |
        | warn_fractions = [0.6]      | $6    | 60%   |
        | pace_warn_fractions = [0.5] | $5    | 50%   |

    Scenario: Calls are held back before the day's share is spent
      Given the budget has pace_warn_fractions = [0.5] and pace_warn_action = "block"
      When ada's calls have cost $5 on the first day of the week
      Then ada's next call is refused

  Rule: A character or a key can have a budget of its own

    Scenario: A character's own budgets take the place of the main ones for its calls
      Given the main config has a budget of $5 a day with limit_action = "block"
      And ada's own config has a budget of $20 a day with limit_action = "block"
      When ada's calls have cost $8 today
      Then ada's calls go ahead
      And the main budget is spent, so that a message to bea is refused

    Scenario: A character's own budget counts only what that character spends
      Given ada's own config has a budget that names no character
      When a call of bea's costs $1
      Then ada's budget counts nothing for it

    Scenario: A key with a spending limit
      Given the provider "openrouter" has a key "spare" with spend_limit_usd = 10
      When calls with the key have cost $10 this month
      Then no call is made with the key "spare" until the next month begins
