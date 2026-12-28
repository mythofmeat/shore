Feature: Moving on to another key
  When a call fails because of the key it was made with, Shore makes the same
  call with the provider's next key, so that one bad key doesn't cost the user a
  reply. This is for API keys: a login is only ever changed by hand.

  Background:
    Given the character "ada" uses a model of the provider "openrouter"
    And the provider has the keys "work" and "personal", in that order

  Rule: Every reply starts with the first key that is turned on

    Scenario: A key that failed is tried first again with the next reply
      Given the last reply moved on from "work" to "personal"
      When the user sends a message
      Then the call is made with "work" first

    Scenario: A key that is turned off is passed over
      Given the key "work" is disabled
      When the user sends a message
      Then the call is made with "personal"

    Scenario: Every key is turned off
      Given the keys "work" and "personal" are disabled
      And the daemon's environment has OPENROUTER_API_KEY
      When the user sends a message
      Then the reply fails without a call to OpenRouter
      And the user is told that the provider has no enabled keys

    Scenario: The user changes the order of the keys
      When the user runs "shore provider auth order openrouter personal"
      Then "personal" is tried first, and "work" after it

  Rule: Shore moves on only when it is the key that failed

    Scenario Outline: The key can't be used
      When a call with "work" fails because <failure>
      Then the same call is made with "personal"

      Examples:
        | failure                                                |
        | the daemon has no value for the key                    |
        | the provider says that the key isn't valid             |
        | the provider says that the key's quota is used up      |
        | the provider says that there is no credit left         |
        | the provider says that the key is over its rate limit  |
        | the key has reached the spending limit it has in Shore |

    Scenario Outline: The call fails for a reason that isn't the key
      When a call with "work" fails because <failure>
      Then it isn't made with "personal"

      Examples:
        | failure                                            |
        | the connection to the provider breaks              |
        | the provider has an outage                         |
        | the provider gets too many calls, whatever the key |
        | the provider can't make sense of the request       |
        | a budget that isn't the key's own is used up       |

  Rule: Shore doesn't move on once a reply has begun

    Scenario: The key's quota runs out in the middle of a reply
      Given ada has run a tool in a reply that is made with "work"
      When the next call of that reply is refused because the key's quota is used up
      Then the reply fails with what the provider said
      And it isn't started over with "personal"

    Scenario: The user stops the reply as the key is being refused
      When the user stops the reply before the provider has refused "work"
      Then no call is made with "personal"

  Rule: The user can keep a provider to one key

    Scenario: A provider is pinned to a key
      When the user runs "shore provider auth use openrouter personal"
      Then calls are made with "personal" only, and fail when that key does

    Scenario: The pin is taken off
      Given the provider is pinned to "personal"
      When the user runs "shore provider auth use openrouter --auto"
      Then the keys are tried in their order again

    Scenario: The pinned key is turned off
      Given the provider is pinned to "work"
      When the user runs "shore provider auth set openrouter work --disable"
      Then the provider isn't pinned any more, and calls are made with "personal"

  Rule: The user can find out that a key failed

    Scenario: Each move to another key is recorded
      When a reply moves on from "work" to "personal"
      Then "shore trace errors" lists both keys and what was wrong with "work"
      And the list is empty again after the daemon restarts

    Scenario: A key can warn when Shore leaves it for another
      Given the config has:
        """
        [[providers.openrouter.keys]]
        name = "work"
        warn_on_fallback = true

        [[providers.openrouter.keys]]
        name = "personal"
        """
      When the reply to a message moves on from "work" to "personal"
      Then the user is told what was wrong with "work", and that Shore goes on with "personal"

    Scenario: No key is left to try
      When the provider refuses "work" and then "personal"
      Then the reply fails with what the provider said of "personal"
