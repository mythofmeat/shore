Feature: Trying a call again
  A call to a model can fail for a reason that passes, such as a broken
  connection or an overloaded provider. Shore then waits a moment and makes the
  call again with the same key, unless the user has already seen part of its
  answer. A reply in which tools are used takes several calls.

  Rule: Shore tries again only after a failure that may pass

    Scenario Outline: A failure that may pass
      When a call fails because <failure>
      Then Shore waits a moment and makes the call again

      Examples:
        | failure                                              |
        | the provider can't be reached                        |
        | the provider doesn't answer in time                  |
        | the connection breaks before the model said anything |
        | the answer ends before the model said anything       |
        | the provider has an error of its own                 |
        | the provider is overloaded                           |
        | the provider is called too often                     |

    Scenario Outline: A failure that won't pass
      When a call fails because <failure>
      Then the reply fails without another try

      Examples:
        | failure                                         |
        | the provider doesn't have the model             |
        | the provider says that the request is not valid |
        | the provider refuses the only key               |
        | a budget is used up                             |

  Rule: Each wait is twice as long as the last, up to 30 seconds

    Scenario Outline: The waits between tries grow
      Given a call keeps failing because the provider is overloaded
      When Shore has tried <tried> without an answer
      Then Shore waits <wait> seconds before it tries again

      Examples:
        | tried   | wait       |
        | once    | 2 to 2.5   |
        | twice   | 4 to 5     |
        | 3 times | 8 to 10    |
        | 4 times | 16 to 20   |
        | 5 times | 22.5 to 30 |

    Scenario Outline: The provider says how long to wait
      Given the provider asks Shore to wait <asked>
      When a call fails for the first time
      Then Shore waits <wait> seconds before it tries again

      Examples:
        | asked      | wait       |
        | 1 second   | 2 to 2.5   |
        | 20 seconds | 20 to 25   |
        | 5 minutes  | 22.5 to 30 |

    Scenario: Shore gives up after five more tries
      When a call has failed six times in a row
      Then the reply fails with what went wrong the last time

    Scenario: The user sets how often and how soon Shore tries again
      Given the config has:
        """
        [chat]
        max_retries = 2
        retry_backoff = "4s"
        """
      When a call keeps failing because the provider is overloaded
      Then Shore tries again after 4 to 5 seconds and after 8 to 10 more, and then gives up

  Rule: The user knows of each wait and can end it

    Scenario: The user is told before each new try
      When a call fails because the provider is overloaded
      Then the user is told what went wrong and in how many seconds Shore tries again

    Scenario: The user stops the reply during a wait
      Given Shore is waiting to make a call again
      When the user stops the reply
      Then the wait ends at once and the call isn't made again

  Rule: Nothing that has been said or done is repeated

    Background:
      Given the character "ada"

    Scenario Outline: The reply breaks off after it has begun
      Given the user has seen the start of <what>
      When <cause>
      Then the reply fails and isn't started over

      Examples:
        | what           | cause                                              |
        | ada's words    | the connection to the provider breaks              |
        | ada's thinking | the connection to the provider breaks              |
        | ada's words    | the answer ends without saying that it is finished |

    Scenario: A call fails after tools have run
      Given ada has run two tools in a reply, with a model that Shore calls itself
      When the next call of that reply fails before the model says anything
      Then only that call is made again, and the tools aren't run again

    Scenario: The connection breaks while the model asks for a tool
      Given the model has said nothing yet and is writing a tool call
      When the connection to the provider breaks
      Then the call is made again, and only a tool call that arrives whole is run

  Rule: A failure is told in the provider's own words where it has any

    Scenario Outline: The provider says what was wrong
      When a call fails for good because the provider answers with status <status> and <answer>
      Then the user is told "<reason>"

      Examples:
        | status | answer                                    | reason                        |
        | 529    | JSON in which "Overloaded" is the message | HTTP 529: Overloaded          |
        | 503    | the plain text "no healthy upstream"      | HTTP 503: no healthy upstream |
        | 502    | a web page                                | HTTP 502: Bad gateway         |
        | 403    | nothing                                   | HTTP 403                      |

    Scenario: OpenRouter passes on what the provider behind it said
      When a call fails for good because OpenRouter answers with status 400, and with "too long" from the provider "Lamp"
      Then the user is told "HTTP 400: [Lamp] too long"
