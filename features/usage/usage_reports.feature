Feature: Usage reports
  Shore keeps a record of every call it makes to a model: who it was for and
  why, the tokens it took and what it cost. "shore usage" adds the records up,
  and budgets go by the same records.

  Background:
    Given the character "ada"

  Rule: Every call to a model is recorded on its own

    Scenario: A reply in which the character uses tools
      When ada uses tools in two rounds and then answers the user
      Then three calls are recorded, each with its own tokens and cost

    Scenario Outline: A call is recorded with what it was for
      When <event>
      Then a call is recorded with the call type <type>

      Examples:
        | event                                              | type           |
        | the model is called for a message to ada           | message        |
        | the model is called again after ada has used tools | tool_loop      |
        | a reminder wakes ada                               | wake           |
        | the model is called again during a wake            | wake_tool_loop |
        | ada writes a handover                              | compaction     |
        | a thread or a segment is given a name              | label          |
        | a ping keeps ada's prompt cache warm               | keepalive      |

    Scenario: A wake is recorded with the reminder that caused it
      Given reminder #3 has woken ada in a new thread
      When ada uses a tool there and then writes something
      Then both calls are recorded with reminder #3
      But the call for a reply to the user in that thread is recorded without a reminder

    Scenario Outline: A call that doesn't finish is recorded too
      Given part of ada's reply has arrived
      When <event>
      Then the call is recorded as <ended>, and its output is estimated from the text that arrived

      Examples:
        | event                                 | ended     |
        | the user stops the reply              | cancelled |
        | the connection to the provider breaks | an error  |

    Scenario: A call that can't be recorded is not made
      Given Shore can't open the file that calls are recorded in
      When the user sends ada a message
      Then the model is sent nothing
      And the user is told that the call was refused, and why

  Rule: A call costs what its provider reports, or else what a price list says

    Scenario Outline: Where a cost comes from
      Given ada's model is <model>
      When ada replies
      Then the reply is recorded as costing <cost>
      And its cost source is <source>

      Examples:
        | model                                       | cost                               | source            |
        | paid for by a subscription                  | nothing                            | subscription      |
        | on a provider that reports what a call cost | what the provider reports          | provider_reported |
        | on any other provider                       | its tokens at the prices on a list | pricing_catalog   |

    Scenario Outline: Whose price list is used
      Given ada's model is on <provider>, which reports no costs
      When ada replies
      Then the reply is priced from <list>

      Examples:
        | provider           | list                               |
        | NanoGPT            | the list that NanoGPT publishes    |
        | any other provider | the list that OpenRouter publishes |

    Scenario: A provider that the user pays for by subscription
      Given the config has:
        """
        [providers.local]
        subscription = true
        """
      When ada replies with a model of the provider "local"
      Then the reply is recorded as costing nothing

    Scenario: A cache that lasts an hour costs more to write
      Given ada's model is on Anthropic's API, and its prompt cache lasts an hour
      When ada replies
      Then the tokens written to the cache cost 1.6 times their price on the list

    Scenario: A model that is not on the list
      Given ada's model is on no price list
      When ada replies
      Then the reply is recorded with its tokens and without a cost
      And it adds nothing to what the reports and budgets count as spent

    Scenario Outline: The price list can't be reached
      Given the price list can't be reached, and was last read <last read> ago
      When ada replies
      Then the reply <priced>

      Examples:
        | last read | priced                                                       |
        | 20 hours  | is priced from the list as it was then                       |
        | 2 days    | is recorded without a cost, and priced once the list is read |

  Rule: A report covers the calls of a period, all of them or only some

    Scenario: The summary of what was spent
      When the user runs "shore usage --last month"
      Then the command lists the models used, the costliest first, with the calls, tokens and cost of each
      And it ends the list with a total

    Scenario Outline: The periods that can be asked for
      Given it is 15:00 on Wednesday 10 June
      When the user runs "shore usage --last <period>"
      Then the report covers the calls since <start>

      Examples:
        | period | start                       |
        | today  | midnight                    |
        | week   | the start of Monday 8 June  |
        | month  | the start of 1 June         |
        | 4h     | 11:00                       |
        | 2w     | 15:00 on Wednesday 27 May   |
        | 1M     | 15:00 on Monday 11 May      |
        | all    | the first one ever recorded |

    Scenario Outline: No period is asked for
      Given the config has <budgets>
      When the user runs "shore usage"
      Then the report covers the calls since <start>

      Examples:
        | budgets                      | start                                         |
        | no budgets                   | midnight                                      |
        | a daily and a monthly budget | the last time one of the budgets started over |

    Scenario: A period that Shore doesn't know
      When the user runs "shore usage --last fortnight"
      Then Shore refuses because it doesn't know the period, and names the ones it takes

    Scenario: Only some of the calls are asked for
      When the user runs "shore -c ada usage --provider openrouter --api-key spare"
      Then the report covers only ada's calls through OpenRouter with the key named "spare"

    Scenario Outline: The calls to one model are asked for
      When the user runs "shore usage --model <model>"
      Then the report covers only <calls>

      Examples:
        | model              | calls                                   |
        | kimi-k3            | the calls to kimi-k3, on any provider   |
        | openrouter:kimi-k3 | the calls to kimi-k3 through OpenRouter |

    Scenario Outline: The recorded calls are grouped another way
      When the user runs "shore usage by <dimension>"
      Then the report has a line for each <group>

      Examples:
        | dimension   | group                                             |
        | model       | model                                             |
        | provider    | provider                                          |
        | call-type   | call type                                         |
        | kind        | kind of use, such as messages with tools or wakes |
        | api-key     | key, by its provider and name                     |
        | cost-source | cost source                                       |
        | reminder    | reminder that woke a character                    |

    Scenario: The wakes are grouped by reminder
      Given reminder #3 has the note "Water the beans" and has woken ada twice
      When the user runs "shore usage by reminder"
      Then the calls of both wakes are together on the line "ada #3 Water the beans"
      And wakes recorded without their reminder are together on the line "unknown"
      And the calls that were for no wake are together on the line "none"

    Scenario: The reminder is gone
      Given reminder #3 has woken ada and is no longer on her list
      When the user runs "shore usage by reminder"
      Then its line has the note that the reminder had at its last wake

    Scenario: Groups that cost the same, as they do on a subscription
      When the user groups the calls
      Then the costliest group comes first
      And of groups that cost the same, the one with the most tokens comes first

    Scenario: The recorded calls are exported
      When the user runs "shore usage export --last month > calls.csv"
      Then "calls.csv" has a line for each call of the month
      And the line has its character, model, key, kind, tokens, times, state of the cache and cost

  Rule: A provider's own account of its rate limits can be seen

    Scenario: The rate limits a provider reports
      Given a provider's last reply said how many requests and tokens are left
      When the user runs "shore usage limits"
      Then the command shows how much is left of each limit, and when the limits start over
