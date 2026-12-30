Feature: Providers, logins and usage in the settings
  The settings page Providers has a card for each provider, with the keys or
  the logins it is used with. The settings page Usage & limits shows how much
  of each limit is used and what has been spent. The user is signed in to the
  web client and has the settings open.

  Rule: The page Providers starts with what needs the user

    Scenario: Providers that can't make calls come first
      Given the provider "openai" has a key that was rejected
      And the provider "anthropic" has a valid key
      And the provider "gemini" is disabled
      When the user opens the settings page Providers
      Then "openai" is under Needs attention, "anthropic" under Ready and "gemini" under Disabled
      And Needs attention comes first and Disabled last

    Scenario: What is said of a key
      Given the provider "openai" has a valid key with a spending limit
      When the user opens the settings page Providers
      Then the key has its name, that it is valid and whether it is the one in use
      And it says what the key has cost in the last 30 days, and how much of its limit is spent
      And only the end of the key itself is shown

  Rule: A key is checked before it is saved, and never shown again

    Scenario: A key is added
      When the user adds a key to the provider "openai" by pasting it
      Then the key is tried with the provider and then listed under it

    Scenario: The provider turns the key away
      When the user adds a key to the provider "openai" that OpenAI rejects
      Then the user is told what the provider answered
      And the user can correct the key without starting again

    Scenario: A key from the environment
      When the user adds a key by naming the environment variable "WORK_KEY"
      Then the key is read from that variable of the daemon
      And the page lists it with the variable's name

  Rule: The user decides which of a provider's keys is used

    Scenario: What can be done with a key
      Given the provider "openai" has two keys that the user has pasted
      When the user opens the menu of the second key
      Then it offers to use only that key and to move it up, so that it is tried first
      And it offers to disable the key, limit its spending, rename it, replace it and remove it

    Scenario Outline: The page says how the key is chosen
      Given the provider "openai" has two keys, and the user has pinned <pinned>
      When the user opens the settings page Providers
      Then the card of "openai" says that <choice>

      Examples:
        | pinned     | choice                                 |
        | neither    | the first working key in order is used |
        | the second | only the second is used                |

  Rule: The card of a provider with a bash of its own says whose bash is used

    Scenario: Only providers on Claude Code and agy have the switch
      Given the user has a provider on Claude Code, one on agy and one that is used with a key
      When the user opens the settings page Providers
      Then the cards of the first two have a switch Use Shore's bash that says whether it is on
      And the card of the third has none

    Scenario: The switch is for one provider
      Given Use Shore's bash is off for the provider on Claude Code and for the one on agy
      When the user turns it on for the provider on Claude Code
      Then it is on for that provider and still off for the one on agy

  Rule: Logins are added and switched by hand

    Scenario Outline: A login is added
      Given a provider on <provider> has a login
      When the user chooses Add login for it, and then Open sign-in page
      Then <company>'s sign-in page opens in a new tab
      And the user finishes by pasting <result>

      Examples:
        | provider    | company | result                                             |
        | Claude Code | Claude  | the code that page gives                           |
        | agy         | Google  | the code that page gives or the address it ends at |

    Scenario: Signing in to a provider didn't work
      Given the user has opened the sign-in page for a new login
      When the user pastes a code that is refused
      Then the user is told why and can start over with a new sign-in page

    Scenario: Another agy login takes over when no reply is being written
      Given ada is writing a reply on agy with the login "work"
      When the user chooses Use beside the login "private"
      Then the page says that "private" takes over when the reply in progress has finished
      And until then the user can keep "work" after all

    Scenario: The daemon's own Claude login stays
      Given a provider on Claude Code uses the login of the daemon's own Claude Code
      When the user opens the menu of that login
      Then it can be signed in again, but not renamed or removed

  Rule: The page Usage & limits shows the limits first, then what was spent

    Scenario: The limits of each login
      Given a provider on Claude Code has two logins with a plan
      When the user opens the settings page Usage & limits
      Then each login has its plan, how much of each of its limits is used and when that is reset
      And for a limit that was passed it says what Shore stops because of it
      And the user can switch to the other login there

    Scenario: The user keeps the rest of a plan for their own messages
      Given ada uses a Claude subscription whose weekly limit is 82% used
      When the user sets Pause wakes at to 80% of the weekly limit on the settings page Usage & limits
      Then the page says that wakes are paused
      And ada's wakes wait until the weekly limit is reset
      And the user's messages are still sent to Claude

    Scenario Outline: The page shows what the config says about pausing wakes
      Given the config has:
        """
        [plan_limits.seven_day]
        limit_fraction = <fraction>
        limit_action = "<action>"
        """
      When the user opens the settings page Usage & limits
      Then Pause wakes at is set to <shown>
      And the user <can> change it there

      Examples:
        | fraction | action           | shown                    | can    |
        | 1.0      | pause_background | 100% of the weekly limit | can    |
        | 0.85     | pause_wakes      | 85% of the weekly limit  | can    |
        | 0.9      | warn             | Never                    | can    |
        | 0.9      | block            | 90% of the weekly limit  | cannot |

    Scenario: How much of a budget is spent
      Given the config has a budget "daily"
      When the user opens the settings page Usage & limits
      Then "daily" has how much of it is spent, out of how much, and when it is reset

    Scenario: What was spent in a period
      When the user chooses This month and By provider on the settings page Usage & limits
      Then the page has the cost and the number of calls of this month
      And it has them for each provider as well
      And the user can export each of those calls as CSV or TSV

    Scenario: What is out of the ordinary is only mentioned when there is something
      Given nothing about the last calls was out of the ordinary
      And no provider has said how many more requests it takes
      When the user opens the settings page Usage & limits
      Then the page has no Anomalies & warnings

    Scenario: The budget in the chat's top bar
      When the user sets Usage display to Only near a limit on the settings page Usage & limits
      Then the top bar of the chat shows a budget or a plan's limit only once it is nearly used up
